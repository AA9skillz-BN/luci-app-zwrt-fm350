//! 安全锁频 / 锁小区保护器（60 秒自动回滚护栏）。
//!
//! 防止用户手滑锁到无信号频段或错误 PCI 后彻底失联：
//!   1. 下发锁定前先读取当前 `AT+GTACT?` 保存回滚基线；
//!   2. 下发成功后在后台挂载倒计时（默认 `cfg.safe_lock_secs = 60` 秒）；
//!   3. 若用户在倒计时内调用 `confirm()`，取消回滚并永久生效；
//!   4. 若倒计时结束仍未确认，自动恢复到全频自动（`AT+GTACT=10`）或解除锁小区（`AT+EMMCHLCK=0`）。

use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::at::AtHandle;
use crate::config::Config;

#[derive(Debug, Clone, serde::Serialize)]
pub struct SafeLockStatus {
    pub pending: bool,
    pub kind: String,
    pub target: String,
    pub previous: String,
    pub remaining_secs: u64,
    pub last_action: String,
}

struct PendingLock {
    id: u64,
    kind: String,
    target: String,
    previous: String,
    deadline: Instant,
}

struct SafeLockState {
    seq: u64,
    pending: Option<PendingLock>,
    last_action: String,
}

impl Default for SafeLockState {
    fn default() -> Self {
        Self {
            seq: 0,
            pending: None,
            last_action: String::new(),
        }
    }
}

fn state() -> &'static Mutex<SafeLockState> {
    static S: OnceLock<Mutex<SafeLockState>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(SafeLockState::default()))
}

pub fn status() -> SafeLockStatus {
    let g = state().lock().unwrap_or_else(|p| p.into_inner());
    match &g.pending {
        Some(p) => {
            let now = Instant::now();
            let rem = if p.deadline > now {
                p.deadline.duration_since(now).as_secs()
            } else {
                0
            };
            SafeLockStatus {
                pending: true,
                kind: p.kind.clone(),
                target: p.target.clone(),
                previous: p.previous.clone(),
                remaining_secs: rem,
                last_action: g.last_action.clone(),
            }
        }
        None => SafeLockStatus {
            pending: false,
            kind: String::new(),
            target: String::new(),
            previous: String::new(),
            remaining_secs: 0,
            last_action: g.last_action.clone(),
        },
    }
}

/// 持久化或清除 `fm350.main.band_lock`（尽力而为，不阻断主流程）。
fn persist_band_lock(val: &str) {
    let patch = serde_json::json!({ "band_lock": val });
    if let Err(e) = crate::config::save(&patch) {
        crate::warnf!(format_args!("持久化 band_lock 失败: {}", e));
    }
}

/// 锁频/锁小区下发后后台快速触发重拨，将断网恢复时间从巡检周期压至 ~5 秒。
fn spawn_fast_redial(at: &AtHandle, cfg: &Config) {
    if !cfg.auto_dial {
        return;
    }
    let at_bg = at.clone();
    let cfg_bg = cfg.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let st = crate::modem::pdp(&at_bg, crate::at::queue::AtPriority::Normal, &cfg_bg);
        if !st.active || (st.ipv4.is_empty() && st.ipv6.is_empty()) {
            let _ = crate::daemon::redial(&at_bg, &cfg_bg);
        }
    });
}

/// 确认当前锁定生效，取消自动回滚并持久化锁频配置。
pub fn confirm() -> SafeLockStatus {
    let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
    let confirmed_band = if let Some(p) = g.pending.take() {
        let msg = format!("已确认 {} 锁定生效（{}）", p.kind, p.target);
        g.last_action = msg.clone();
        crate::daemon::telemetry::push_event("lock", "安全锁频已确认", &msg);
        if p.kind == "band" {
            Some(p.target)
        } else {
            None
        }
    } else {
        None
    };
    drop(g);
    if let Some(target) = confirmed_band {
        persist_band_lock(&target);
    }
    status()
}

/// 立即执行回滚（解除小区锁或恢复全频自动）。
pub fn rollback_now(at: &AtHandle, cfg: &Config) -> Result<SafeLockStatus, String> {
    let prev = {
        let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
        g.pending.take()
    };
    let kind = prev.as_ref().map(|p| p.kind.clone()).unwrap_or_else(|| "band".into());
    apply_revert(at, cfg, &kind)?;
    if kind == "band" {
        persist_band_lock("");
    }
    spawn_fast_redial(at, cfg);
    {
        let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
        g.last_action = format!("已手动回滚 {} 锁定至默认自动模式", kind);
    }
    crate::daemon::telemetry::push_event(
        "lock",
        "手动回滚锁频/锁小区",
        &format!("已恢复 {} 至默认自动模式", kind),
    );
    Ok(status())
}

fn apply_revert(at: &AtHandle, cfg: &Config, kind: &str) -> Result<(), String> {
    if kind == "cell" {
        crate::modem::lock_cell(at, cfg, &["0".to_string()]).map(|_| ())
    } else {
        crate::modem::lock_band(at, cfg, &["10".to_string()]).map(|_| ())
    }
}

/// 带安全回滚护栏的锁频 / 锁小区入口。
pub fn apply_safe(
    at: &AtHandle,
    cfg: &Config,
    kind: &str,
    args: &[String],
    rollback_secs: u64,
) -> Result<Vec<(String, String)>, String> {
    let previous = crate::modem::lock_status(at, cfg)
        .into_iter()
        .map(|(k, v)| format!("{} => {}", k, v.replace('\n', " ")))
        .collect::<Vec<_>>()
        .join(" | ");

    let res = if kind == "cell" {
        crate::modem::lock_cell(at, cfg, args)?
    } else {
        crate::modem::lock_band(at, cfg, args)?
    };

    let target = if kind == "band" {
        crate::modem::lock::normalize_gtact_args(args).join(",")
    } else {
        args.join(",")
    };
    // 取消锁定本身不需要再挂载自动回滚
    let is_unlock = (kind == "cell" && args.first().map(|s| s.trim()) == Some("0"))
        || (kind != "cell" && args.len() == 1 && matches!(args[0].trim(), "10" | "20"));

    // 切频后异步触发快速重拨，缩短恢复联网耗时
    spawn_fast_redial(at, cfg);

    if rollback_secs == 0 || is_unlock {
        if kind == "band" {
            persist_band_lock(if is_unlock { "" } else { &target });
        }
        let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
        g.pending = None;
        g.last_action = format!("已应用 {} 设置（{}）", kind, target);
        crate::daemon::telemetry::push_event("lock", "更新频段/小区锁定", &g.last_action);
        return Ok(res);
    }

    let lock_id = {
        let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
        g.seq = g.seq.saturating_add(1);
        let id = g.seq;
        g.pending = Some(PendingLock {
            id,
            kind: kind.to_string(),
            target: target.clone(),
            previous,
            deadline: Instant::now() + Duration::from_secs(rollback_secs),
        });
        g.last_action = format!(
            "已下发 {} 锁定（{}），{} 秒内未确认将自动回滚",
            kind, target, rollback_secs
        );
        id
    };

    crate::daemon::telemetry::push_event(
        "lock",
        "安全锁频倒计时已启动",
        &format!("目标={}，{} 秒内需确认否则自动回退", target, rollback_secs),
    );

    // 独立定时线程看护（不依赖当前是否运行在 Tokio 阻塞池）
    let at_bg = Arc::new(at.clone());
    let cfg_bg = cfg.clone();
    let kind_bg = kind.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(rollback_secs));
        let should_revert = {
            let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
            if g.pending.as_ref().map(|p| p.id) == Some(lock_id) {
                g.pending = None;
                true
            } else {
                false
            }
        };
        if should_revert {
            crate::warnf!(format_args!(
                "安全锁频超时未确认（{}s），自动回滚 {} 锁定",
                rollback_secs, kind_bg
            ));
            let ok = apply_revert(&at_bg, &cfg_bg, &kind_bg).is_ok();
            if ok && kind_bg == "band" {
                persist_band_lock("");
            }
            spawn_fast_redial(&at_bg, &cfg_bg);
            let msg = if ok {
                format!("超时 {}s 未确认，已自动回滚 {} 锁定至默认自动模式", rollback_secs, kind_bg)
            } else {
                format!("超时 {}s 未确认，自动回滚 {} 失败，请手动检查", rollback_secs, kind_bg)
            };
            {
                let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
                g.last_action = msg.clone();
            }
            crate::daemon::telemetry::push_event("lock", "安全锁频自动回滚", &msg);
        }
    });

    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirm_clears_pending_state() {
        {
            let mut g = state().lock().unwrap_or_else(|p| p.into_inner());
            g.seq += 1;
            g.pending = Some(PendingLock {
                id: g.seq,
                kind: "band".into(),
                target: "20,6,3,5078".into(),
                previous: "10".into(),
                deadline: Instant::now() + Duration::from_secs(60),
            });
        }
        assert!(status().pending);
        let after = confirm();
        assert!(!after.pending);
    }
}
