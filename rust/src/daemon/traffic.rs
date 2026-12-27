//! 蜂窝流量账单统计（按日/按月结日持久化，防重启清零 + 实时速率估算）。
//!
//! 数据源为内核 sysfs `/sys/class/net/<dev>/statistics/{rx_bytes,tx_bytes}`，
//! 零 fork、零 AT 开销。为了保护路由器闪存寿命，只在跨日/账期翻转、距离上次落盘超过 15 分钟、
//! 或累计新增流量达到 512 MiB 且距上次落盘 ≥60 秒时才原子写回 `/etc/fm350-traffic.json`。

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use crate::config::Config;

const STATE_PATH: &str = "/etc/fm350-traffic.json";
const FLUSH_INTERVAL_SECS: u64 = 900;
const FLUSH_MIN_INTERVAL_SECS: u64 = 60;
const FLUSH_DELTA_BYTES: u64 = 512 * 1024 * 1024;
const SAMPLE_DEDUP_MS: u128 = 500;

pub(crate) fn should_flush(rollover: bool, dirty_bytes: u64, secs_since_flush: Option<u64>) -> bool {
    if rollover {
        return true;
    }
    if dirty_bytes == 0 {
        return false;
    }
    match secs_since_flush {
        None => true,
        Some(elapsed) => {
            elapsed >= FLUSH_INTERVAL_SECS
                || (dirty_bytes >= FLUSH_DELTA_BYTES && elapsed >= FLUSH_MIN_INTERVAL_SECS)
        }
    }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct PersistedTraffic {
    day_key: String,
    cycle_key: String,
    today_rx: u64,
    today_tx: u64,
    month_rx: u64,
    month_tx: u64,
    total_rx: u64,
    total_tx: u64,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct TrafficSnapshot {
    pub dev: String,
    pub day_key: String,
    pub cycle_key: String,
    pub billing_day: u32,
    pub quota_gb: u32,
    pub quota_pct: f64,
    pub quota_warn: bool,
    pub today_rx: u64,
    pub today_tx: u64,
    pub today_bytes: u64,
    pub month_rx: u64,
    pub month_tx: u64,
    pub month_bytes: u64,
    pub total_bytes: u64,
    pub rx_bps: u64,
    pub tx_bps: u64,
}

struct TrafficState {
    persisted: PersistedTraffic,
    loaded: bool,
    last_dev: String,
    last_raw_rx: Option<u64>,
    last_raw_tx: Option<u64>,
    last_sample_at: Option<Instant>,
    rx_bps: u64,
    tx_bps: u64,
    dirty_bytes: u64,
    last_flush_at: Option<Instant>,
}

impl Default for TrafficState {
    fn default() -> Self {
        Self {
            persisted: PersistedTraffic::default(),
            loaded: false,
            last_dev: String::new(),
            last_raw_rx: None,
            last_raw_tx: None,
            last_sample_at: None,
            rx_bps: 0,
            tx_bps: 0,
            dirty_bytes: 0,
            last_flush_at: None,
        }
    }
}

fn state() -> &'static Mutex<TrafficState> {
    static S: OnceLock<Mutex<TrafficState>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(TrafficState::default()))
}

/// 纯函数：根据当前本地年月日与月结日（1..=31）计算账单周期标识。
pub fn cycle_key_for(year: i32, month: u32, day: u32, billing_day: u32) -> String {
    let bday = billing_day.clamp(1, 31);
    let (cy, cm) = if day >= bday {
        (year, month)
    } else if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    };
    format!("{:04}-{:02}-d{:02}", cy, cm, bday)
}

#[cfg(unix)]
fn local_ymd() -> (i32, u32, u32) {
    unsafe {
        let mut t: libc::time_t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if !libc::localtime_r(&mut t, &mut tm).is_null() {
            return (
                tm.tm_year + 1900,
                (tm.tm_mon + 1).max(1) as u32,
                tm.tm_mday.max(1) as u32,
            );
        }
    }
    (2026, 1, 1)
}

#[cfg(not(unix))]
fn local_ymd() -> (i32, u32, u32) {
    (2026, 1, 1)
}

fn read_sysfs_u64(dev: &str, metric: &str) -> Option<u64> {
    let p = format!("/sys/class/net/{}/statistics/{}", dev, metric);
    std::fs::read_to_string(p).ok()?.trim().parse::<u64>().ok()
}

fn save_persisted(p: &PersistedTraffic) {
    if let Ok(text) = serde_json::to_string_pretty(p) {
        let tmp = format!("{}.tmp", STATE_PATH);
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, STATE_PATH);
        }
    }
}

fn ensure_loaded(g: &mut TrafficState) {
    if g.loaded {
        return;
    }
    g.loaded = true;
    if let Ok(txt) = std::fs::read_to_string(STATE_PATH) {
        if let Ok(p) = serde_json::from_str::<PersistedTraffic>(&txt) {
            g.persisted = p;
        }
    }
}

/// 采样一次数据网卡字节计数，更新日/月累计与实时速率，并返回快照。
pub fn sample(cfg: &Config) -> TrafficSnapshot {
    let dev = crate::net::detect_dev(cfg).unwrap_or_default();
    let (y, m, d) = local_ymd();
    let day_key = format!("{:04}-{:02}-{:02}", y, m, d);
    let cycle_key = cycle_key_for(y, m, d, cfg.billing_day);

    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    ensure_loaded(&mut g);

    let mut rollover = false;
    if g.persisted.day_key != day_key {
        g.persisted.day_key = day_key.clone();
        g.persisted.today_rx = 0;
        g.persisted.today_tx = 0;
        rollover = true;
    }
    if g.persisted.cycle_key != cycle_key {
        g.persisted.cycle_key = cycle_key.clone();
        g.persisted.month_rx = 0;
        g.persisted.month_tx = 0;
        rollover = true;
    }

    if !dev.is_empty() {
        let same_dev = g.last_dev == dev;
        let too_soon = same_dev
            && !rollover
            && g.last_sample_at
                .map(|t| t.elapsed().as_millis() < SAMPLE_DEDUP_MS)
                .unwrap_or(false);
        if !too_soon {
            if !same_dev {
                g.last_dev = dev.clone();
                g.last_raw_rx = None;
                g.last_raw_tx = None;
                g.last_sample_at = None;
            }
            if let (Some(rx), Some(tx)) = (read_sysfs_u64(&dev, "rx_bytes"), read_sysfs_u64(&dev, "tx_bytes")) {
                let now = Instant::now();
                if let (Some(prev_rx), Some(prev_tx), Some(prev_t)) =
                    (g.last_raw_rx, g.last_raw_tx, g.last_sample_at)
                {
                    let drx = if rx >= prev_rx { rx - prev_rx } else { rx };
                    let dtx = if tx >= prev_tx { tx - prev_tx } else { tx };
                    let secs = now.duration_since(prev_t).as_secs_f64();
                    if secs >= 0.25 {
                        g.rx_bps = ((drx as f64) / secs) as u64;
                        g.tx_bps = ((dtx as f64) / secs) as u64;
                    }
                    g.persisted.today_rx = g.persisted.today_rx.saturating_add(drx);
                    g.persisted.today_tx = g.persisted.today_tx.saturating_add(dtx);
                    g.persisted.month_rx = g.persisted.month_rx.saturating_add(drx);
                    g.persisted.month_tx = g.persisted.month_tx.saturating_add(dtx);
                    g.persisted.total_rx = g.persisted.total_rx.saturating_add(drx);
                    g.persisted.total_tx = g.persisted.total_tx.saturating_add(dtx);
                    g.dirty_bytes = g.dirty_bytes.saturating_add(drx).saturating_add(dtx);
                }
                g.last_raw_rx = Some(rx);
                g.last_raw_tx = Some(tx);
                g.last_sample_at = Some(now);
            }
        }
    }

    let secs_since_flush = g.last_flush_at.map(|t| t.elapsed().as_secs());
    let due_flush = should_flush(rollover, g.dirty_bytes, secs_since_flush);
    if due_flush {
        save_persisted(&g.persisted);
        g.dirty_bytes = 0;
        g.last_flush_at = Some(Instant::now());
    }

    build_snapshot(&g, cfg, dev)
}

/// 清零当前周期与当日统计。
pub fn reset(cfg: &Config) -> TrafficSnapshot {
    let dev = crate::net::detect_dev(cfg).unwrap_or_default();
    let (y, m, d) = local_ymd();
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    ensure_loaded(&mut g);
    g.persisted.day_key = format!("{:04}-{:02}-{:02}", y, m, d);
    g.persisted.cycle_key = cycle_key_for(y, m, d, cfg.billing_day);
    g.persisted.today_rx = 0;
    g.persisted.today_tx = 0;
    g.persisted.month_rx = 0;
    g.persisted.month_tx = 0;
    save_persisted(&g.persisted);
    g.dirty_bytes = 0;
    g.last_flush_at = Some(Instant::now());
    crate::daemon::telemetry::push_event("info", "流量统计已重置", "当日与本账期蜂窝流量计数已清零");
    build_snapshot(&g, cfg, dev)
}

fn build_snapshot(g: &TrafficState, cfg: &Config, dev: String) -> TrafficSnapshot {
    let today_bytes = g.persisted.today_rx.saturating_add(g.persisted.today_tx);
    let month_bytes = g.persisted.month_rx.saturating_add(g.persisted.month_tx);
    let total_bytes = g.persisted.total_rx.saturating_add(g.persisted.total_tx);
    let quota_bytes = (cfg.quota_gb as u64).saturating_mul(1024 * 1024 * 1024);
    let quota_pct = if quota_bytes > 0 {
        ((month_bytes as f64 / quota_bytes as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };
    TrafficSnapshot {
        dev,
        day_key: g.persisted.day_key.clone(),
        cycle_key: g.persisted.cycle_key.clone(),
        billing_day: cfg.billing_day,
        quota_gb: cfg.quota_gb,
        quota_pct,
        quota_warn: quota_bytes > 0 && quota_pct >= 85.0,
        today_rx: g.persisted.today_rx,
        today_tx: g.persisted.today_tx,
        today_bytes,
        month_rx: g.persisted.month_rx,
        month_tx: g.persisted.month_tx,
        month_bytes,
        total_bytes,
        rx_bps: g.rx_bps,
        tx_bps: g.tx_bps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn billing_cycle_key_handles_month_and_year_rollover() {
        assert_eq!(cycle_key_for(2026, 12, 8, 1), "2026-12-d01");
        assert_eq!(cycle_key_for(2026, 12, 8, 15), "2026-11-d15");
        assert_eq!(cycle_key_for(2026, 1, 5, 10), "2025-12-d10");
        assert_eq!(cycle_key_for(2026, 1, 10, 10), "2026-01-d10");
        assert!(FLUSH_DELTA_BYTES >= 512 * 1024 * 1024, "5G traffic flush threshold must be >=512 MiB to prevent flash wear");
        // Final-review Imp #5: delta-triggered flush must still respect minimum 60s flash-wear cooldown
        assert!(!should_flush(false, FLUSH_DELTA_BYTES, Some(10)));
        assert!(should_flush(false, FLUSH_DELTA_BYTES, Some(60)));
        assert!(!should_flush(false, 1024, Some(300)));
        assert!(should_flush(false, 1024, Some(FLUSH_INTERVAL_SECS)));
        assert!(should_flush(true, 0, Some(5)));
    }
}
