//! 可选出口 TTL / IPv6 Hop Limit 改写（防物联卡 / 热点套餐限速）。
//!
//! ## 设计要点
//!
//! 1. **默认关闭（`ttl_fix = 0`）**：关闭且无残留规则文件时零 `nft` 子进程开销，
//!    不触碰 `firewall4` 或 TurboACC 流分载。
//! 2. **独立表 + `fw4 ruleset-post` 持久化**：
//!    - 规则落在独立表 `inet zwrt_fm350_ttl`（`postrouting` 固定出口 IPv4 TTL 与
//!      IPv6 Hop Limit；`prerouting` 仅将入站 `TTL=1 / HL=1` 抬升至目标值，抵御
//!      运营商下发 `TTL=1` 封锁路由转发的手法，不破坏正常多跳 traceroute）；
//!    - 同时落盘 `/usr/share/nftables.d/ruleset-post/91-zwrt-fm350-ttl.nft`，
//!      保证 `fw4 reload` / 防火墙重启后自动保留。
//! 3. **与 TurboACC Flow Offloading 协同**：
//!    - 仅当 `ttl_fix > 0` 且存在 `inet fw4 forward` 链时，在 `flow offload @ft`
//!      之前为该蜂窝数据网卡的 `established,related` 流插入旁路规则，避免软分载
//!      绕过 `postrouting` 导致数据包泄漏 `TTL=63`；
//!    - 仅匹配 `ct state established,related`，绝不影响 `new` 连接的防火墙安全策略。

use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use super::probe::detect_dev;
use super::shell::real;
use crate::config::Config;

static TTL_CLEAN_VERIFIED: AtomicBool = AtomicBool::new(false);

pub const TTL_TABLE: &str = "zwrt_fm350_ttl";
pub const TTL_NFT_DIR: &str = "/usr/share/nftables.d/ruleset-post";
pub const TTL_NFT_PATH: &str = "/usr/share/nftables.d/ruleset-post/91-zwrt-fm350-ttl.nft";
pub const TTL_BYPASS_COMMENT: &str = "!zwrt-fm350: ttl-bypass-offload";

/// 合法 TTL 取值范围：0 = 关闭，16..=255 = 启用（拒绝 1..=15 防误配自断网）。
pub const TTL_MIN_ACTIVE: u8 = 16;

#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TtlStatus {
    pub configured: u8,
    pub active: bool,
    pub live_ttl: Option<u8>,
    pub dev: String,
    pub bypass_offload: bool,
}

/// 校验接口名仅含安全字符，防止注入 nftables 规则文本。
fn is_safe_nft_dev(dev: &str) -> bool {
    !dev.is_empty()
        && dev.len() <= 15
        && !dev.starts_with('-')
        && dev
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// 生成供 `fw4 ruleset-post` 与 `nft -f -` 共用的声明式规则文本。
pub fn render_ruleset(dev: &str, ttl: u8, include_fw4_bypass: bool) -> Result<String, String> {
    if ttl < TTL_MIN_ACTIVE {
        return Err(format!("TTL 值 {} 过小（需为 0 或 16-255）", ttl));
    }
    if !is_safe_nft_dev(dev) {
        return Err(format!("数据网卡名『{}』不合法", dev));
    }

    let mut out = format!(
        "# Managed by luci-app-zwrt-fm350 — optional egress TTL / IPv6 Hop Limit fix\n\
         table inet {table} {{\n\
         \tchain postrouting {{\n\
         \t\ttype filter hook postrouting priority mangle; policy accept;\n\
         \t\toifname \"{dev}\" ip ttl set {ttl} comment \"!zwrt-fm350: ttl-fix\"\n\
         \t\toifname \"{dev}\" ip6 hoplimit set {ttl} comment \"!zwrt-fm350: hl-fix\"\n\
         \t}}\n\
         \tchain prerouting {{\n\
         \t\ttype filter hook prerouting priority mangle; policy accept;\n\
         \t\tiifname \"{dev}\" ip ttl 1 ip ttl set {ttl} comment \"!zwrt-fm350: ttl-in-fix\"\n\
         \t\tiifname \"{dev}\" ip6 hoplimit 1 ip6 hoplimit set {ttl} comment \"!zwrt-fm350: hl-in-fix\"\n\
         \t}}\n\
         }}\n",
        table = TTL_TABLE,
        dev = dev,
        ttl = ttl
    );

    if include_fw4_bypass {
        out.push_str(&format!(
            "insert rule inet fw4 forward ct state established,related oifname \"{dev}\" accept comment \"{c}\"\n\
             insert rule inet fw4 forward ct state established,related iifname \"{dev}\" accept comment \"{c}\"\n",
            dev = dev,
            c = TTL_BYPASS_COMMENT
        ));
    }

    Ok(out)
}

/// 从 `nft list table inet zwrt_fm350_ttl` 输出中解析当前生效的 TTL 值。
pub fn parse_live_ttl(output: &str) -> Option<u8> {
    for line in output.lines() {
        if !line.contains("!zwrt-fm350: ttl-fix") {
            continue;
        }
        let toks: Vec<&str> = line.split_whitespace().collect();
        for w in toks.windows(3) {
            if w[0] == "ttl" && w[1] == "set" {
                if let Ok(v) = w[2].parse::<u8>() {
                    if v >= TTL_MIN_ACTIVE {
                        return Some(v);
                    }
                }
            }
        }
    }
    None
}

/// 检查 `inet fw4 forward` 中是否已为指定网卡挂载出/入双向流分载旁路规则。
pub fn has_bypass_rules(forward_output: &str, dev: &str) -> bool {
    let oif_pat = format!("oifname \"{}\"", dev);
    let iif_pat = format!("iifname \"{}\"", dev);
    forward_output
        .lines()
        .any(|l| l.contains(TTL_BYPASS_COMMENT) && l.contains(&oif_pat))
        && forward_output
            .lines()
            .any(|l| l.contains(TTL_BYPASS_COMMENT) && l.contains(&iif_pat))
}

/// 从 `nft -a list chain inet fw4 forward` 中提取本插件插入的 bypass 规则 handle 列表。
pub fn parse_bypass_handles(forward_output: &str) -> Vec<u64> {
    let mut handles = Vec::new();
    for line in forward_output.lines() {
        if !line.contains(TTL_BYPASS_COMMENT) {
            continue;
        }
        let toks: Vec<&str> = line.split_whitespace().collect();
        for w in toks.windows(2) {
            if w[0] == "handle" {
                if let Ok(h) = w[1].parse::<u64>() {
                    handles.push(h);
                }
            }
        }
    }
    handles
}

fn find_nft() -> Option<&'static str> {
    for p in ["/usr/sbin/nft", "/sbin/nft", "/usr/bin/nft"] {
        if Path::new(p).is_file() {
            return Some(p);
        }
    }
    None
}

fn run_nft_stdin(nft: &str, script: &str) -> Result<(), String> {
    let mut child = Command::new(nft)
        .args(["-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动 nft: {}", e))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(script.as_bytes())
            .map_err(|e| format!("写入 nft 规则失败: {}", e))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("等待 nft 执行失败: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("nft 执行失败（exit {:?}）", output.status.code())
        } else {
            format!("nft 执行失败: {}", stderr)
        });
    }
    Ok(())
}

fn cleanup_fw4_bypass_rules(nft: &str) -> bool {
    let (ok, out) = real(&format!("{} -a list chain inet fw4 forward 2>/dev/null", nft));
    if !ok {
        return false;
    }
    let handles = parse_bypass_handles(&out);
    if handles.is_empty() {
        return false;
    }
    let mut script = String::new();
    for h in handles {
        script.push_str(&format!("delete rule inet fw4 forward handle {}\n", h));
    }
    run_nft_stdin(nft, &script).is_ok()
}

fn write_include_atomic(content: &str) -> Result<(), String> {
    let dir = Path::new(TTL_NFT_DIR);
    if !dir.is_dir() {
        fs::create_dir_all(dir).map_err(|e| format!("创建 {} 失败: {}", TTL_NFT_DIR, e))?;
    }
    let tmp = format!("{}.tmp", TTL_NFT_PATH);
    fs::write(&tmp, content).map_err(|e| format!("写入 {} 失败: {}", tmp, e))?;
    fs::rename(&tmp, TTL_NFT_PATH).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换 {} 失败: {}", TTL_NFT_PATH, e)
    })
}

/// 读取当前 TTL/HL 改写状态（关闭且无规则文件时零子进程开销）。
pub fn status(cfg: &Config) -> TtlStatus {
    let dev = detect_dev(cfg).unwrap_or_default();
    let has_file = Path::new(TTL_NFT_PATH).is_file();
    if cfg.ttl_fix == 0 && !has_file {
        return TtlStatus {
            configured: 0,
            active: false,
            live_ttl: None,
            dev,
            bypass_offload: false,
        };
    }

    let Some(nft) = find_nft() else {
        return TtlStatus {
            configured: cfg.ttl_fix,
            active: false,
            live_ttl: None,
            dev,
            bypass_offload: false,
        };
    };

    let (ok_tbl, tbl_out) = real(&format!("{} list table inet {} 2>/dev/null", nft, TTL_TABLE));
    let live_ttl = if ok_tbl { parse_live_ttl(&tbl_out) } else { None };
    let (ok_fwd, fwd_out) = real(&format!("{} list chain inet fw4 forward 2>/dev/null", nft));
    let bypass_offload = ok_fwd && fwd_out.contains(TTL_BYPASS_COMMENT);

    TtlStatus {
        configured: cfg.ttl_fix,
        active: live_ttl.is_some(),
        live_ttl,
        dev,
        bypass_offload,
    }
}

/// 幂等同步内核 nftables 规则与 `fw4 ruleset-post` 持久化文件。
///
/// 返回 `Ok(true)` 表示本次确实变更了规则或文件，`Ok(false)` 表示状态已对齐无需操作。
pub fn sync(cfg: &Config) -> Result<bool, String> {
    let file_exists = Path::new(TTL_NFT_PATH).is_file();

    // ---- 关闭分支：移除持久化文件与内核规则
    if cfg.ttl_fix == 0 {
        if !file_exists && TTL_CLEAN_VERIFIED.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let mut changed = false;
        if file_exists {
            let _ = fs::remove_file(TTL_NFT_PATH);
            changed = true;
        }
        if let Some(nft) = find_nft() {
            let (ok_tbl, _) = real(&format!("{} list table inet {} 2>/dev/null", nft, TTL_TABLE));
            if ok_tbl {
                let del_script = format!("add table inet {0}\ndelete table inet {0}\n", TTL_TABLE);
                if run_nft_stdin(nft, &del_script).is_ok() {
                    changed = true;
                }
            }
            if cleanup_fw4_bypass_rules(nft) {
                changed = true;
            }
        }
        TTL_CLEAN_VERIFIED.store(true, Ordering::Relaxed);
        return Ok(changed);
    }

    // ---- 启用分支
    TTL_CLEAN_VERIFIED.store(false, Ordering::Relaxed);
    if cfg.ttl_fix < TTL_MIN_ACTIVE {
        return Err(format!("TTL 值 {} 非法（需为 0 或 16-255）", cfg.ttl_fix));
    }
    let Some(dev) = detect_dev(cfg) else {
        // 数据网卡尚未枚举，等拨号或下一轮巡检再补挂
        return Ok(false);
    };
    let Some(nft) = find_nft() else {
        return Err("系统缺少 nft 命令，无法启用 TTL/HL 改写".to_string());
    };

    let (fw4_ok, fwd_out) = real(&format!("{} list chain inet fw4 forward 2>/dev/null", nft));
    let ruleset = render_ruleset(&dev, cfg.ttl_fix, fw4_ok)?;

    // 幂等快路径：磁盘文件 + 内核表 + bypass 规则均已一致时直接返回
    let file_matches = fs::read_to_string(TTL_NFT_PATH)
        .map(|cur| cur == ruleset)
        .unwrap_or(false);
    let (ok_tbl, tbl_out) = real(&format!("{} list table inet {} 2>/dev/null", nft, TTL_TABLE));
    let live_matches = ok_tbl
        && parse_live_ttl(&tbl_out) == Some(cfg.ttl_fix)
        && tbl_out.contains(&format!("\"{}\"", dev));
    let bypass_matches = !fw4_ok || has_bypass_rules(&fwd_out, &dev);

    if file_matches && live_matches && bypass_matches {
        return Ok(false);
    }

    if Path::new("/usr/share/nftables.d").is_dir() {
        write_include_atomic(&ruleset)?;
    }

    if fw4_ok {
        let _ = cleanup_fw4_bypass_rules(nft);
    }
    let atomic_script = format!(
        "add table inet {0}\ndelete table inet {0}\n{1}",
        TTL_TABLE, ruleset
    );
    run_nft_stdin(nft, &atomic_script)?;
    crate::infof!(format_args!(
        "已应用出口 TTL/HL 改写：dev={} ttl={}{}",
        dev,
        cfg.ttl_fix,
        if fw4_ok { "（含 fw4 流分载旁路）" } else { "" }
    ));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_valid_nft_ruleset_with_and_without_fw4_bypass() {
        let s = render_ruleset("eth2", 64, true).unwrap();
        assert!(s.contains("table inet zwrt_fm350_ttl {"));
        assert!(s.contains("oifname \"eth2\" ip ttl set 64 comment \"!zwrt-fm350: ttl-fix\""));
        assert!(s.contains("oifname \"eth2\" ip6 hoplimit set 64 comment \"!zwrt-fm350: hl-fix\""));
        assert!(s.contains("iifname \"eth2\" ip ttl 1 ip ttl set 64 comment \"!zwrt-fm350: ttl-in-fix\""));
        assert!(s.contains("iifname \"eth2\" ip6 hoplimit 1 ip6 hoplimit set 64 comment \"!zwrt-fm350: hl-in-fix\""));
        assert!(s.contains("insert rule inet fw4 forward ct state established,related oifname \"eth2\" accept"));
        assert!(s.contains("insert rule inet fw4 forward ct state established,related iifname \"eth2\" accept"));

        let s_no_fw4 = render_ruleset("wwan0", 65, false).unwrap();
        assert!(s_no_fw4.contains("oifname \"wwan0\" ip ttl set 65"));
        assert!(!s_no_fw4.contains("inet fw4 forward"));
    }

    #[test]
    fn rejects_unsafe_dev_names_and_too_small_ttl() {
        assert!(render_ruleset("eth2", 0, false).is_err());
        assert!(render_ruleset("eth2", 1, false).is_err());
        assert!(render_ruleset("eth2", 15, false).is_err());
        assert!(render_ruleset("eth2\"; drop", 64, false).is_err());
        assert!(render_ruleset("-eth2", 64, false).is_err());
        assert!(render_ruleset("", 64, false).is_err());
        assert!(render_ruleset("eth2", 16, false).is_ok());
        assert!(render_ruleset("eth2", 255, false).is_ok());
    }

    #[test]
    fn parses_live_ttl_and_bypass_handles() {
        let sample_table = "\
table inet zwrt_fm350_ttl {
\tchain postrouting {
\t\ttype filter hook postrouting priority mangle; policy accept;
\t\toifname \"eth2\" ip ttl set 64 comment \"!zwrt-fm350: ttl-fix\"
\t\toifname \"eth2\" ip6 hoplimit set 64 comment \"!zwrt-fm350: hl-fix\"
\t}
}";
        assert_eq!(parse_live_ttl(sample_table), Some(64));
        assert_eq!(parse_live_ttl("table inet zwrt_fm350_ttl {}"), None);

        let sample_fwd = "\
table inet fw4 {
\tchain forward {
\t\tct state established,related oifname \"eth2\" accept comment \"!zwrt-fm350: ttl-bypass-offload\" # handle 41
\t\tct state established,related iifname \"eth2\" accept comment \"!zwrt-fm350: ttl-bypass-offload\" # handle 42
\t\tct state established,related ct mark != 0 accept comment \"!zwrt-ta: Bypass offload\" # handle 43
\t\tflow offload @ft # handle 44
\t}
}";
        assert_eq!(parse_bypass_handles(sample_fwd), vec![41, 42]);
        assert!(has_bypass_rules(sample_fwd, "eth2"));
        assert!(!has_bypass_rules(sample_fwd, "wwan0"));
    }
}
