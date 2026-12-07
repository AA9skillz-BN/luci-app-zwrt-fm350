//! 短信来信 Webhook 自动转发（支持飞书 / 企业微信 / Telegram / Bark / 自定义 JSON）。
//!
//! - 通过本地已转发指纹集 `/etc/fm350-sms-forwarded.json` 去重，重启绝不重复推送旧短信；
//! - 首次启用时先基线记录当前已有短信指纹，只转发「此后新到达的收信」；
//! - 发送调用系统 `curl`（带超时），零新增 Rust TLS 依赖，体积保持最小。

use std::collections::BTreeSet;
use std::process::Command;

use crate::at::AtHandle;
use crate::config::Config;
use crate::sms::Sms;

const SEEN_PATH: &str = "/etc/fm350-sms-forwarded.json";
const MAX_SEEN: usize = 300;

/// 从短信正文提取常见 4–8 位数字验证码（辅助高亮与推送标题）。
pub fn extract_otp(text: &str) -> Option<String> {
    let has_hint = ["验证码", "校验码", "动态码", "动态密码", "code", "Code", "CODE", "OTP", "otp"]
        .iter()
        .any(|k| text.contains(k));
    if !has_hint {
        return None;
    }
    let mut run = String::new();
    for ch in text.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            run.push(ch);
        } else {
            if (4..=8).contains(&run.len()) {
                return Some(run);
            }
            run.clear();
        }
    }
    None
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
        "feishu" => serde_json::json!({
            "msg_type": "text",
            "content": { "text": body }
        }),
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

fn post_webhook(cfg: &Config, sender: &str, timestamp: &str, text: &str) -> Result<String, String> {
    if cfg.webhook_url.trim().is_empty() {
        return Err("Webhook URL 为空，请先配置目标地址".to_string());
    }
    let payload = build_payload(&cfg.webhook_type, &cfg.webhook_secret, sender, timestamp, text);
    let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let mut cmd = Command::new("curl");
    cmd.args([
        "-fsS",
        "--connect-timeout",
        "5",
        "--max-time",
        "12",
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
    ]);
    if cfg.webhook_type == "custom" && !cfg.webhook_secret.trim().is_empty() {
        cmd.args([
            "-H",
            &format!("Authorization: Bearer {}", cfg.webhook_secret.trim()),
        ]);
    }
    cmd.args(["-d", &body, cfg.webhook_url.trim()]);

    let out = cmd.output().map_err(|e| format!("调用 curl 失败: {}", e))?;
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

fn load_seen() -> Option<BTreeSet<String>> {
    let txt = std::fs::read_to_string(SEEN_PATH).ok()?;
    let list: Vec<String> = serde_json::from_str(&txt).ok()?;
    Some(list.into_iter().collect())
}

fn save_seen(set: &BTreeSet<String>) {
    let mut v: Vec<&String> = set.iter().collect();
    if v.len() > MAX_SEEN {
        v = v.split_off(v.len() - MAX_SEEN);
    }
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

/// 巡检一次收件箱并转发新到达的短信（首次初始化仅建立基线，不轰炸历史短信）。
pub fn poll_and_forward(at: &AtHandle, cfg: &Config) {
    if !cfg.enabled || !cfg.webhook_enable || cfg.webhook_url.trim().is_empty() {
        return;
    }
    let Ok(msgs) = crate::sms::list(at, cfg) else {
        return;
    };
    let received: Vec<&Sms> = msgs.iter().filter(|m| m.status < 2).collect();

    let (mut seen, first_init) = match load_seen() {
        Some(s) => (s, false),
        None => (BTreeSet::new(), true),
    };

    if first_init {
        for m in &received {
            seen.insert(sms_fp(m));
        }
        save_seen(&seen);
        return;
    }

    let mut changed = false;
    for m in received {
        let fp = sms_fp(m);
        if seen.contains(&fp) {
            continue;
        }
        match post_webhook(cfg, &m.sender, &m.timestamp, &m.text) {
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
                seen.insert(fp);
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
}
