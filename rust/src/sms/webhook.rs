//! 短信来信 Webhook 自动转发（支持飞书 / 企业微信 / Telegram / Bark / 自定义 JSON）。
//!
//! - 通过本地已转发指纹集 `/etc/fm350-sms-forwarded.json` 去重，重启绝不重复推送旧短信；
//! - 首次启用时先基线记录当前已有短信指纹，只转发「此后新到达的收信」；
//! - 发送调用系统 `curl`（带超时），零新增 Rust TLS 依赖，体积保持最小。

use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use crate::at::AtHandle;
use crate::config::Config;
use crate::sms::Sms;

const SEEN_PATH: &str = "/etc/fm350-sms-forwarded.json";
const MAX_SEEN: usize = 300;
const MULTIPART_FLUSH_SECS: u64 = 60;

// ---- 纯 Rust 零依赖 SHA-256 / HMAC-SHA256 / Base64（用于飞书 Webhook 加签） ----

fn sha256(msg: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (msg.len() as u64).wrapping_mul(8);
    let mut padded = msg.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(delta);
        }
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub(crate) fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let kh = sha256(key);
        k_block[..32].copy_from_slice(&kh);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let ih = sha256(&inner);
    let mut outer = Vec::with_capacity(96);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&ih);
    sha256(&outer)
}

pub(crate) fn b64_encode(data: &[u8]) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TBL[((n >> 18) & 0x3f) as usize] as char);
        out.push(TBL[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TBL[((n >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TBL[(n & 0x3f) as usize] as char } else { '=' });
    }
    out
}

pub(crate) fn feishu_sign(ts: u64, secret: &str) -> String {
    let string_to_sign = format!("{}\n{}", ts, secret);
    b64_encode(&hmac_sha256(string_to_sign.as_bytes(), b""))
}

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 从短信正文提取常见 4–8 位数字验证码（优先匹配关键字邻近数字，避免误抓 10086/年份）。
pub fn extract_otp(text: &str) -> Option<String> {
    let keywords = ["验证码", "校验码", "动态码", "动态密码", "code", "otp"];
    let lower = text.to_ascii_lowercase();
    let mut kw_positions: Vec<usize> = Vec::new();
    for kw in &keywords {
        let mut from = 0usize;
        while let Some(pos) = lower[from..].find(kw) {
            kw_positions.push(from + pos + kw.len());
            from += pos + kw.len();
        }
    }
    if kw_positions.is_empty() {
        return None;
    }

    let mut cands: Vec<(usize, String)> = Vec::new();
    let mut start: Option<usize> = None;
    let mut run = String::new();
    for (idx, ch) in text.char_indices() {
        if ch.is_ascii_digit() {
            if start.is_none() {
                start = Some(idx);
            }
            run.push(ch);
        } else if let Some(st) = start.take() {
            if (4..=8).contains(&run.len()) {
                cands.push((st, std::mem::take(&mut run)));
            } else {
                run.clear();
            }
        }
    }
    if let Some(st) = start {
        if (4..=8).contains(&run.len()) {
            cands.push((st, run));
        }
    }
    if cands.is_empty() {
        return None;
    }

    let mut best_after: Option<(usize, &str)> = None;
    let mut best_any: Option<(usize, &str)> = None;
    for (pos, code) in &cands {
        for &kw_end in &kw_positions {
            if *pos >= kw_end {
                let d = *pos - kw_end;
                if best_after.map(|(bd, _)| d < bd).unwrap_or(true) {
                    best_after = Some((d, code.as_str()));
                }
            }
            let dist = pos.abs_diff(kw_end);
            if best_any.map(|(bd, _)| dist < bd).unwrap_or(true) {
                best_any = Some((dist, code.as_str()));
            }
        }
    }
    best_after.or(best_any).map(|(_, s)| s.to_string())
}

/// 构造不同推送通道的 JSON 请求体。
pub fn build_payload(
    kind: &str,
    secret: &str,
    sender: &str,
    timestamp: &str,
    text: &str,
) -> serde_json::Value {
    let otp = extract_otp(text).unwrap_or_default();
    let headline = if !otp.is_empty() {
        format!("【ZWRT 5G 短信 · 验证码 {}】", otp)
    } else {
        "【ZWRT 5G 模组新短信】".to_string()
    };
    let body = format!(
        "{}\n发件人: {}\n时间: {}\n内容: {}",
        headline,
        sender,
        if timestamp.is_empty() { "刚刚" } else { timestamp },
        text
    );
    match kind {
        "feishu" => {
            let mut v = serde_json::json!({
                "msg_type": "text",
                "content": { "text": body }
            });
            if !secret.trim().is_empty() {
                let ts = now_unix_secs();
                v["timestamp"] = serde_json::json!(ts.to_string());
                v["sign"] = serde_json::json!(feishu_sign(ts, secret.trim()));
            }
            v
        }
        "wecom" => serde_json::json!({
            "msgtype": "text",
            "text": { "content": body }
        }),
        "telegram" => serde_json::json!({
            "chat_id": secret,
            "text": body
        }),
        "bark" => serde_json::json!({
            "title": headline,
            "body": format!("来自 {}: {}", sender, text),
            "group": "ZWRT-FM350"
        }),
        _ => serde_json::json!({
            "event": "sms_received",
            "device": "FM350-GL",
            "sender": sender,
            "timestamp": timestamp,
            "otp": otp,
            "text": text
        }),
    }
}

fn curl_k_escape(s: &str) -> String {
    s.chars()
        .filter(|&c| c != '\r' && c != '\n')
        .flat_map(|c| match c {
            '\\' => vec!['\\', '\\'],
            '"' => vec!['\\', '"'],
            _ => vec![c],
        })
        .collect()
}

fn post_json_webhook(cfg: &Config, payload: &serde_json::Value) -> Result<String, String> {
    let url = cfg.webhook_url.trim();
    if url.is_empty() {
        return Err("Webhook URL 为空，请先配置目标地址".to_string());
    }
    let body = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let secret = cfg.webhook_secret.trim();

    let mut cfg_txt = format!(
        "url = \"{}\"\nheader = \"Content-Type: application/json\"\n",
        curl_k_escape(url)
    );
    if matches!(cfg.webhook_type.as_str(), "custom" | "wecom" | "bark") && !secret.is_empty() {
        cfg_txt.push_str(&format!(
            "header = \"Authorization: Bearer {}\"\n",
            curl_k_escape(secret)
        ));
    }
    cfg_txt.push_str(&format!("data = \"{}\"\n", curl_k_escape(&body)));

    let mut child = Command::new("curl")
        .args(["-fsS", "--connect-timeout", "5", "--max-time", "12", "-X", "POST", "-K", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("调用 curl 失败: {}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(cfg_txt.as_bytes());
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("等待 curl 失败: {}", e))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(format!(
            "Webhook 推送失败（exit={:?}）: {} {}",
            out.status.code(),
            stderr,
            stdout
        ))
    }
}

fn post_webhook(cfg: &Config, sender: &str, timestamp: &str, text: &str) -> Result<String, String> {
    let payload = build_payload(&cfg.webhook_type, &cfg.webhook_secret, sender, timestamp, text);
    post_json_webhook(cfg, &payload)
}

/// 构造 5G 运维告警推送体（复用同一 Webhook 通道，支持全部 5 种平台）。
pub fn build_alert_payload(
    kind: &str,
    secret: &str,
    event_code: &str,
    title: &str,
    detail: &str,
) -> serde_json::Value {
    let body = format!("{}\n{}", title, detail);
    match kind {
        "feishu" => {
            let mut v = serde_json::json!({
                "msg_type": "text",
                "content": { "text": body }
            });
            if !secret.trim().is_empty() {
                let ts = now_unix_secs();
                v["timestamp"] = serde_json::json!(ts.to_string());
                v["sign"] = serde_json::json!(feishu_sign(ts, secret.trim()));
            }
            v
        }
        "wecom" => serde_json::json!({
            "msgtype": "text",
            "text": { "content": body }
        }),
        "telegram" => serde_json::json!({
            "chat_id": secret,
            "text": body
        }),
        "bark" => serde_json::json!({
            "title": title,
            "body": detail,
            "group": "ZWRT-FM350"
        }),
        _ => serde_json::json!({
            "event": event_code,
            "device": "FM350-GL",
            "title": title,
            "detail": detail
        }),
    }
}

/// 5G 运维事件状态跟踪器（冷却防抖，绝不刷屏）。
#[derive(Debug, Default)]
pub struct AlertTracker {
    prev_pdp_active: Option<bool>,
    prev_is_5g: Option<bool>,
    last_net_alert: u64,
    last_rat_alert: u64,
    last_temp_alert: u64,
    last_quota_tier: u8,
}

impl AlertTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn evaluate(
        &mut self,
        cfg: &Config,
        pdp_active: bool,
        rat: &str,
        band: &str,
        modem_temp_c: Option<f64>,
        month_bytes: u64,
        now_sec: u64,
    ) -> Vec<(&'static str, String, String)> {
        let mut alerts = Vec::new();
        let rat_u = rat.to_ascii_uppercase();
        let is_5g = rat_u.contains("NR") || rat_u.contains("5G");
        let is_4g = !is_5g && (rat_u.contains("LTE") || rat_u.contains("4G"));

        if cfg.webhook_alert_net {
            if self.prev_pdp_active == Some(true)
                && !pdp_active
                && now_sec.saturating_sub(self.last_net_alert) >= 600
            {
                self.last_net_alert = now_sec;
                alerts.push((
                    "pdp_down",
                    "【ZWRT 5G 掉线告警】".to_string(),
                    "5G 蜂窝 PDP 会话已断开，守护进程正在尝试自动重拨恢复。".to_string(),
                ));
            }
            if self.prev_is_5g == Some(true)
                && pdp_active
                && is_4g
                && now_sec.saturating_sub(self.last_rat_alert) >= 900
            {
                self.last_rat_alert = now_sec;
                alerts.push((
                    "rat_fallback",
                    "【ZWRT 5G 回落 4G 提醒】".to_string(),
                    format!(
                        "当前网络已由 5G NR 回落至 {}（频段 {}），请留意信号或锁频策略。",
                        if rat.is_empty() { "4G LTE" } else { rat },
                        if band.is_empty() { "未知" } else { band }
                    ),
                ));
            }
        }
        self.prev_pdp_active = Some(pdp_active);
        if is_5g || is_4g {
            self.prev_is_5g = Some(is_5g);
        }

        if cfg.webhook_alert_quota && cfg.quota_gb > 0 {
            let quota_bytes = (cfg.quota_gb as f64) * 1024.0 * 1024.0 * 1024.0;
            let pct = (month_bytes as f64) * 100.0 / quota_bytes;
            if pct < 70.0 {
                self.last_quota_tier = 0;
            } else if pct >= 100.0 && self.last_quota_tier < 100 {
                self.last_quota_tier = 100;
                alerts.push((
                    "quota_100",
                    "【ZWRT 5G 月流量已达 100%】".to_string(),
                    format!(
                        "本账期累计流量已达 {:.2} GB（配额 {} GB，{:.0}%），请注意套餐限速或超额。",
                        (month_bytes as f64) / (1024.0 * 1024.0 * 1024.0),
                        cfg.quota_gb,
                        pct
                    ),
                ));
            } else if pct >= 80.0 && self.last_quota_tier < 80 {
                self.last_quota_tier = 80;
                alerts.push((
                    "quota_80",
                    "【ZWRT 5G 月流量达到 80% 预警】".to_string(),
                    format!(
                        "本账期累计流量已达 {:.2} GB / {} GB（{:.0}%）。",
                        (month_bytes as f64) / (1024.0 * 1024.0 * 1024.0),
                        cfg.quota_gb,
                        pct
                    ),
                ));
            }
        }

        if cfg.webhook_alert_temp {
            if let Some(t) = modem_temp_c {
                if t >= 80.0 && now_sec.saturating_sub(self.last_temp_alert) >= 1800 {
                    self.last_temp_alert = now_sec;
                    alerts.push((
                        "modem_overtemp",
                        "【ZWRT 5G 模组高温告警】".to_string(),
                        format!("FM350 模组温度已达 {:.1}°C（≥ 80°C），请检查风扇与散热风道。", t),
                    ));
                }
            }
        }

        alerts
    }

    pub fn observe_and_notify(
        &mut self,
        cfg: &Config,
        st: &crate::modem::Status,
        month_bytes: u64,
    ) {
        if !cfg.enabled || !cfg.webhook_enable || cfg.webhook_url.trim().is_empty() {
            return;
        }
        if !(cfg.webhook_alert_net || cfg.webhook_alert_quota || cfg.webhook_alert_temp) {
            return;
        }
        let now_sec = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let temp_c = st.temperature.as_ref().and_then(|t| t.peak.or(t.modem));
        let events = self.evaluate(
            cfg,
            st.pdp.active,
            &st.signal.rat,
            &st.signal.band,
            temp_c,
            month_bytes,
            now_sec,
        );
        for (code, title, detail) in events {
            let payload = build_alert_payload(&cfg.webhook_type, &cfg.webhook_secret, code, &title, &detail);
            match post_json_webhook(cfg, &payload) {
                Ok(_) => {
                    crate::infof!(format_args!("已通过 {} Webhook 推送 5G 告警 [{}]", cfg.webhook_type, code));
                    crate::daemon::telemetry::push_event("webhook", &title, &detail);
                }
                Err(e) => {
                    crate::warnf!(format_args!("5G 告警 Webhook 推送失败 [{}]: {}", code, e));
                }
            }
        }
    }
}

/// 从界面手动发一条测试推送，验证 URL 与模板可用。
pub fn send_test(cfg: &Config) -> Result<String, String> {
    let r = post_webhook(
        cfg,
        "ZWRT-FM350",
        "测试消息",
        "这是一条来自 ZWRT 5G 模组管理插件的 Webhook 测试推送，验证码 886420。",
    )?;
    crate::daemon::telemetry::push_event(
        "sms",
        "Webhook 测试推送成功",
        &format!("通道={}，远端响应正常", cfg.webhook_type),
    );
    Ok(r)
}

fn load_seen() -> Option<VecDeque<String>> {
    let txt = std::fs::read_to_string(SEEN_PATH).ok()?;
    let list: Vec<String> = serde_json::from_str(&txt).ok()?;
    Some(list.into_iter().collect())
}

fn push_seen_fifo(queue: &mut VecDeque<String>, fp: String) {
    if queue.iter().any(|x| x == &fp) {
        return;
    }
    queue.push_back(fp);
    while queue.len() > MAX_SEEN {
        queue.pop_front();
    }
}

fn save_seen(queue: &VecDeque<String>) {
    let v: Vec<&String> = queue.iter().collect();
    if let Ok(txt) = serde_json::to_string(&v) {
        let tmp = format!("{}.tmp", SEEN_PATH);
        if std::fs::write(&tmp, txt).is_ok() {
            let _ = std::fs::rename(&tmp, SEEN_PATH);
        }
    }
}

fn sms_fp(m: &Sms) -> String {
    crate::sms::archive::fingerprint(
        "received",
        &m.sender,
        if m.timestamp.is_empty() { None } else { Some(m.timestamp.as_str()) },
        &m.text,
    )
}

pub(crate) fn baseline_fps(m: &Sms) -> Vec<String> {
    let mut out = vec![sms_fp(m)];
    if let Some(c) = m.concat {
        let got = m.parts.len().max(1);
        if c.total > 1 && got < c.total as usize {
            let flushed_text = format!("[部分分片缺失 {}/{}] {}", got, c.total, m.text);
            out.push(crate::sms::archive::fingerprint(
                "received",
                &m.sender,
                if m.timestamp.is_empty() { None } else { Some(m.timestamp.as_str()) },
                &flushed_text,
            ));
        }
    }
    out
}

fn partial_wait_map() -> &'static Mutex<HashMap<(String, u16, u8), Instant>> {
    static S: OnceLock<Mutex<HashMap<(String, u16, u8), Instant>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn resolve_forward_text(
    m: &Sms,
    wait_map: &mut HashMap<(String, u16, u8), Instant>,
    now: Instant,
) -> Option<String> {
    if let Some(c) = m.concat {
        let got = m.parts.len().max(1);
        if c.total > 1 && got < c.total as usize {
            let key = (m.sender.clone(), c.ref_id, c.total);
            let first = *wait_map.entry(key.clone()).or_insert(now);
            if now.duration_since(first).as_secs() < MULTIPART_FLUSH_SECS {
                return None;
            }
            wait_map.remove(&key);
            return Some(format!("[部分分片缺失 {}/{}] {}", got, c.total, m.text));
        }
        wait_map.remove(&(m.sender.clone(), c.ref_id, c.total));
    }
    Some(m.text.clone())
}

/// 巡检一次收件箱并转发新到达的短信（首次初始化仅建立基线；支持缺片 60s 冲刷与可选 SIM ≥90% 自动清理）。
pub fn poll_and_forward(at: &AtHandle, cfg: &Config) {
    if !cfg.enabled {
        return;
    }
    let webhook_on = cfg.webhook_enable && !cfg.webhook_url.trim().is_empty();
    if !webhook_on && !cfg.sms_auto_prune {
        return;
    }
    let Ok(msgs) = crate::sms::list(at, cfg) else {
        return;
    };
    let received: Vec<&Sms> = msgs.iter().filter(|m| m.status < 2).collect();

    if webhook_on {
        let (mut seen, first_init) = match load_seen() {
            Some(s) => (s, false),
            None => (VecDeque::new(), true),
        };

        if first_init {
            for m in &received {
                for fp in baseline_fps(m) {
                    push_seen_fifo(&mut seen, fp);
                }
            }
            save_seen(&seen);
        } else {
            let mut changed = false;
            let now = Instant::now();
            let mut wm = partial_wait_map().lock().unwrap_or_else(|p| p.into_inner());
            for m in &received {
                let Some(fwd_text) = resolve_forward_text(m, &mut wm, now) else {
                    continue;
                };
                let fp = crate::sms::archive::fingerprint(
                    "received",
                    &m.sender,
                    if m.timestamp.is_empty() { None } else { Some(m.timestamp.as_str()) },
                    &fwd_text,
                );
                if seen.iter().any(|x| x == &fp) {
                    continue;
                }
                match post_webhook(cfg, &m.sender, &m.timestamp, &fwd_text) {
                    Ok(_) => {
                        crate::infof!(format_args!(
                            "已通过 {} Webhook 转发来自 {} 的新短信",
                            cfg.webhook_type, m.sender
                        ));
                        crate::daemon::telemetry::push_event(
                            "sms",
                            "来信已自动转发",
                            &format!("通道={} 发件人={}", cfg.webhook_type, m.sender),
                        );
                        push_seen_fifo(&mut seen, fp);
                        changed = true;
                    }
                    Err(e) => {
                        crate::warnf!(format_args!("短信 Webhook 转发失败: {}", e));
                    }
                }
            }
            if changed {
                save_seen(&seen);
            }
        }
    }

    if cfg.sms_auto_prune {
        if let Ok(st) = crate::sms::storage(at, cfg) {
            if st.total > 0 && st.used * 100 / st.total >= 90 {
                let target_used = (st.total * 80) / 100;
                let mut cur_used = st.used;
                let mut read_msgs: Vec<&Sms> = received.iter().copied().filter(|m| m.status == 1).collect();
                read_msgs.sort_by_key(|m| m.index);
                for m in read_msgs {
                    if cur_used <= target_used {
                        break;
                    }
                    let idxs: Vec<i64> = if m.parts.is_empty() { vec![m.index] } else { m.parts.clone() };
                    for ix in idxs {
                        if crate::sms::delete(at, cfg, ix).is_ok() {
                            cur_used = cur_used.saturating_sub(1);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn otp_extraction_finds_chinese_and_english_codes() {
        assert_eq!(
            extract_otp("【中国电信】您的登录验证码是 482910，5分钟内有效。"),
            Some("482910".into())
        );
        assert_eq!(
            extract_otp("【10086】2026年提醒：您的登录验证码是 482910，请勿泄露。"),
            Some("482910".into())
        );
        assert_eq!(
            extract_otp("Your verification code is 7391."),
            Some("7391".into())
        );
        assert_eq!(extract_otp("本月剩余流量 12800 MB，请及时查看。"), None);
    }

    #[test]
    fn webhook_payloads_match_provider_schemas() {
        let f = build_payload("feishu", "", "10001", "2026-12-08", "验证码 123456");
        assert_eq!(f["msg_type"], "text");
        assert!(f["content"]["text"].as_str().unwrap().contains("123456"));

        let w = build_payload("wecom", "", "10001", "2026-12-08", "hello");
        assert_eq!(w["msgtype"], "text");

        let t = build_payload("telegram", "999888", "10001", "2026-12-08", "hello");
        assert_eq!(t["chat_id"], "999888");

        let b = build_payload("bark", "", "10001", "2026-12-08", "hello");
        assert_eq!(b["group"], "ZWRT-FM350");

        let c = build_payload("custom", "", "10001", "2026-12-08", "验证码 654321");
        assert_eq!(c["otp"], "654321");
    }

    #[test]
    fn ops_alert_tracker_deduplicates_and_triggers_net_quota_and_temp() {
        let mut cfg = Config::default();
        cfg.webhook_alert_net = true;
        cfg.webhook_alert_quota = true;
        cfg.webhook_alert_temp = true;
        cfg.quota_gb = 100;

        let mut tr = AlertTracker::new();
        // Initial healthy 5G baseline -> no alerts
        let ev0 = tr.evaluate(&cfg, true, "5G NR SA", "N78", Some(52.0), 10 * 1024 * 1024 * 1024, 10_000);
        assert!(ev0.is_empty());

        // Fallback 5G -> 4G + 85% quota + 82°C overheat -> 3 alerts
        let ev1 = tr.evaluate(&cfg, true, "LTE", "B3", Some(82.5), 85 * 1024 * 1024 * 1024, 10_060);
        let codes1: Vec<&str> = ev1.iter().map(|e| e.0).collect();
        assert_eq!(codes1, vec!["rat_fallback", "quota_80", "modem_overtemp"]);

        // Immediate next tick within cooldown -> zero spam!
        let ev2 = tr.evaluate(&cfg, true, "LTE", "B3", Some(83.0), 86 * 1024 * 1024 * 1024, 10_120);
        assert!(ev2.is_empty());

        // PDP drops -> pdp_down alert + 100% quota alert
        let ev3 = tr.evaluate(&cfg, false, "LTE", "B3", Some(60.0), 101 * 1024 * 1024 * 1024, 10_200);
        let codes3: Vec<&str> = ev3.iter().map(|e| e.0).collect();
        assert_eq!(codes3, vec!["pdp_down", "quota_100"]);

        // Alert payload schema check
        let p = build_alert_payload("bark", "", "modem_overtemp", "高温", "82.5°C");
        assert_eq!(p["group"], "ZWRT-FM350");
        assert_eq!(p["title"], "高温");
    }

    #[test]
    fn feishu_hmac_rfc4231_and_incomplete_multipart_flush_after_60s() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        let hex: String = mac.iter().map(|b| format!("{:02x}", b)).collect();
        assert_eq!(
            hex,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        let fp = build_payload("feishu", "my-secret", "10086", "2026-12-27", "hi");
        assert!(fp["timestamp"].as_str().is_some());
        assert!(fp["sign"].as_str().map(|s| !s.is_empty()).unwrap_or(false));

        let partial = Sms {
            index: 1,
            status: 0,
            sender: "10086".into(),
            timestamp: "2026-12-27 12:00:00".into(),
            text: "前半段".into(),
            encoding: "UCS2".into(),
            raw_pdu: String::new(),
            concat: Some(crate::sms::ConcatInfo { ref_id: 7, total: 2, seq: 1 }),
            parts: vec![1],
        };
        let mut wm = HashMap::new();
        let t0 = Instant::now();
        assert!(resolve_forward_text(&partial, &mut wm, t0).is_none());
        let flushed = resolve_forward_text(&partial, &mut wm, t0 + std::time::Duration::from_secs(61)).unwrap();
        assert!(flushed.contains("[部分分片缺失 1/2]"));
        assert!(flushed.contains("前半段"));

        // Final-review Imp #1: first_init baseline must include the flushed partial fingerprint
        let fps = baseline_fps(&partial);
        let flushed_fp = crate::sms::archive::fingerprint("received", &partial.sender, Some(partial.timestamp.as_str()), &flushed);
        assert!(fps.iter().any(|x| x == &flushed_fp), "first_init baseline must suppress pre-existing incomplete multipart SMS");
    }
}
