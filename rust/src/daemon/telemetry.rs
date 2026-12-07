//! 实时遥测缓存：5 分钟射频示波器环形缓冲、自愈事件时间线与轻量摘要快照。
//!
//! 所有状态均常驻内存（轻量 Mutex + VecDeque），供 `/api/summary`、
//! `/api/rf_history`、`/api/timeline` 亚毫秒零 AT 开销读取。

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RF_SAMPLES: usize = 150;
const MAX_EVENTS: usize = 80;

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RfSample {
    pub ts: u64,
    pub rsrp: Option<i32>,
    pub rsrq: Option<f32>,
    pub sinr: Option<f32>,
    pub overall: Option<f64>,
    pub temp_modem: Option<f64>,
    pub temp_peak: Option<f64>,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub rat: String,
    pub band: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct EventEntry {
    pub seq: u64,
    pub ts: u64,
    /// `heal` / `port` / `dial` / `lock` / `sms` / `info`
    pub kind: String,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct SummarySnapshot {
    pub updated_at: u64,
    pub online: bool,
    pub at_ready: bool,
    pub at_port: String,
    pub model: String,
    pub firmware: String,
    pub operator: String,
    pub operator_name: String,
    pub rat: String,
    pub band: String,
    pub bandwidth: String,
    pub pci: String,
    pub arfcn: String,
    pub rsrp: Option<i32>,
    pub rsrq: Option<f32>,
    pub sinr: Option<f32>,
    pub overall: Option<f64>,
    pub overall_level: u32,
    pub overall_grade: String,
    pub temp_modem: Option<f64>,
    pub temp_peak: Option<f64>,
    pub ipv4: String,
    pub ipv6: String,
    pub data_dev: String,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub month_bytes: u64,
    pub today_bytes: u64,
}

struct TelemetryStore {
    samples: VecDeque<RfSample>,
    events: VecDeque<EventEntry>,
    event_seq: u64,
    summary: SummarySnapshot,
}

impl Default for TelemetryStore {
    fn default() -> Self {
        Self {
            samples: VecDeque::with_capacity(MAX_RF_SAMPLES),
            events: VecDeque::with_capacity(MAX_EVENTS),
            event_seq: 0,
            summary: SummarySnapshot::default(),
        }
    }
}

fn store() -> &'static Mutex<TelemetryStore> {
    static S: OnceLock<Mutex<TelemetryStore>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(TelemetryStore::default()))
}

pub fn push_event(kind: &str, title: &str, detail: &str) {
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    g.event_seq = g.event_seq.saturating_add(1);
    let seq = g.event_seq;
    if g.events.len() >= MAX_EVENTS {
        g.events.pop_front();
    }
    g.events.push_back(EventEntry {
        seq,
        ts: now_unix(),
        kind: kind.to_string(),
        title: title.to_string(),
        detail: detail.to_string(),
    });
}

pub fn events_snapshot() -> Vec<EventEntry> {
    let g = store().lock().unwrap_or_else(|p| p.into_inner());
    g.events.iter().rev().cloned().collect()
}

pub fn record_rf_sample(sample: RfSample) {
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    // 防止同秒重复堆积
    if let Some(last) = g.samples.back_mut() {
        if last.ts == sample.ts {
            *last = sample;
            return;
        }
    }
    if g.samples.len() >= MAX_RF_SAMPLES {
        g.samples.pop_front();
    }
    g.samples.push_back(sample);
}

pub fn rf_history_snapshot() -> Vec<RfSample> {
    let g = store().lock().unwrap_or_else(|p| p.into_inner());
    g.samples.iter().cloned().collect()
}

pub fn update_summary(snap: SummarySnapshot) {
    let mut g = store().lock().unwrap_or_else(|p| p.into_inner());
    g.summary = snap;
}

pub fn summary_snapshot() -> SummarySnapshot {
    let g = store().lock().unwrap_or_else(|p| p.into_inner());
    g.summary.clone()
}

/// 辅助：从完整 Status + 流量快照同步更新摘要与示波器采样。
pub fn ingest_status(
    st: &crate::modem::Status,
    rx_bps: u64,
    tx_bps: u64,
    today_bytes: u64,
    month_bytes: u64,
    data_dev: &str,
) {
    let ts = now_unix();
    let temp_modem = st.temperature.as_ref().and_then(|t| t.modem);
    let temp_peak = st.temperature.as_ref().and_then(|t| t.peak);
    if let Some(t) = &st.temperature {
        crate::modem::temp::export_thermal_hint(t);
    }

    record_rf_sample(RfSample {
        ts,
        rsrp: st.signal.rsrp,
        rsrq: st.signal.rsrq,
        sinr: st.signal.sinr,
        overall: st.signal.overall,
        temp_modem,
        temp_peak,
        rx_bps,
        tx_bps,
        rat: st.signal.rat.clone(),
        band: st.signal.band.clone(),
    });

    update_summary(SummarySnapshot {
        updated_at: ts,
        online: st.pdp.usable_for_data(),
        at_ready: st.at_ready,
        at_port: st.at_port.clone(),
        model: st.info.model.clone(),
        firmware: st.info.firmware.clone(),
        operator: st.signal.operator.clone(),
        operator_name: st.signal.operator_name.clone(),
        rat: st.signal.rat.clone(),
        band: st.signal.band.clone(),
        bandwidth: st.signal.bandwidth.clone(),
        pci: st.signal.pci.clone(),
        arfcn: st.signal.arfcn.clone(),
        rsrp: st.signal.rsrp,
        rsrq: st.signal.rsrq,
        sinr: st.signal.sinr,
        overall: st.signal.overall,
        overall_level: st.signal.overall_level,
        overall_grade: st.signal.overall_grade.clone(),
        temp_modem,
        temp_peak,
        ipv4: st.pdp.ipv4.clone(),
        ipv6: st.pdp.ipv6.clone(),
        data_dev: data_dev.to_string(),
        rx_bps,
        tx_bps,
        month_bytes,
        today_bytes,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_and_events_stay_bounded() {
        for i in 0..160u64 {
            record_rf_sample(RfSample {
                ts: 1_700_000_000 + i,
                rsrp: Some(-88),
                rsrq: Some(-11.0),
                sinr: Some(20.0),
                overall: Some(72.0),
                temp_modem: Some(41.5),
                temp_peak: Some(43.0),
                rx_bps: 1000,
                tx_bps: 500,
                rat: "5G NR".into(),
                band: "n1".into(),
            });
        }
        let h = rf_history_snapshot();
        assert!(h.len() <= MAX_RF_SAMPLES);
        assert_eq!(h.last().unwrap().rsrp, Some(-88));

        push_event("heal", "测试事件", "明细");
        let ev = events_snapshot();
        assert!(!ev.is_empty());
        assert_eq!(ev[0].title, "测试事件");
    }
}
