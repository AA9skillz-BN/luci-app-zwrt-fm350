# luci-app-zwrt-fm350

**ZWRT 5G Modem Center for Fibocom / MediaTek FM350-GL** — 基于 [LianXia233/luci-app-fm350](https://github.com/LianXia233/luci-app-fm350) 的 Rust 守护进程 `fm350d`（GPL-3.0）深度重构与实机适配，并采用 100% 原创 **ZWRT 2.0 Aurora** 风格 LuCI 前端与多级防卡死架构。

## 核心亮点（v1.0.0）

### 1. 实机级 FM350-GL 稳定识别（开箱即用，告别外部热补丁）
- **双 VID:PID 原生识别**：同时识别 `2cb7:*`（Fibocom）与 `0e8d:7125 / 7126 / 7127`（MediaTek T700 / FM350-GL，实机验证 `0e8d:7127`），AT 口与 RNDIS 数据网卡统一生效。
- **零哑口自探测（`at_port='auto'`）**：按 `:1.6`（主 AT 口）> `:1.2`（备用口）优先级探测并自动固化为 sysfs 拓扑稳定标识（`usb-usb2-2-1:1.6`），彻底解决重启后 `ttyUSB*` 编号漂移与默认 `/dev/ttyUSB1` 哑口问题。
- **原生启动自检（`boot_provision`）**：
  - 识别原厂 `29.23.17` 等无内置 `atproxy` 的固件，自动切换 `unbound_policy=legacy`，不再空等 600 秒；
  - 仅在 APN 为出厂默认值时按 IMSI 匹配国内四大运营商（`CMNET` / `CTNET` / `3GNET` / `CBNET`），绝不覆盖用户自定义 APN；
  - 自动跳过被 IMS 占用的 `CID=1`，切换到数据承载 CID。
- **PDP DNS & 5G SA 完备解析**：严格按 `cfg.cid` 过滤 `+CGCONTRDP`、避免将 DNS 误填为 IPv6，并补充 `AT+C5GREG?` 5G SA 注册态判定。
- **可控 `CME ERROR: 5702` 自愈**：已注网却连续 `5702` 拒拨时，执行单次受控 `CFUN=0 → 3s → CFUN=1` 上下文重建，拒绝无限循环。
- **USB 2.0 兼容防掉盘**：内置 `/etc/init.d/fm350-usb-compat` 与 UCI 开关 `usb2_compat`。

### 2. 全功能升级与生态联动
- **5 分钟实时射频示波器 & 2 秒寻星模式**：后端环形缓冲记录 RSRP / SINR / 峰值温度，前端 HiDPI Canvas 绘制多曲线并支持悬停十字光标与 2 秒高频刷新（摆天线神器）。
- **CA 载波聚合（PCC + SCC）与邻区表**：结构化展示主/辅载波频段、带宽、PCI、ARFCN 与 `+GTCCINFO?` 邻区信号对比。
- **安全锁频 / 锁小区 60 秒自动回滚护栏**：锁频或锁小区后自动挂载 60 秒倒计时，未点击「确认保留」则自动回滚至全频自动 / 解除锁小区，防止误锁失联。
- **可视化 5G NR / 4G LTE 频段锁矩阵**：一键点选 `n1 / n3 / n5 / n8 / n28 / n41 / n77 / n78 / n79` 与 `B1 / B3 / B5 / B8 / B34 / B38 / B39 / B40 / B41`，无需手算 `AT+GTACT` 参数。
- **账期流量与限额统计**：基于内核网卡计数器按日/账期统计，低频写盘保护 Flash（`/etc/fm350-traffic.json`），支持限额进度条与告警。
- **22 路全温度矩阵 + ZWRT 风扇联动**：自动将模组峰值温度（毫摄氏度）原子写入 `/tmp/zwrt-fm350-temp`，供 `luci-app-zwrt-fancontrol` 联动调速。
- **现代气泡短信中心 + 验证码一键复制 + Webhook 自动推送**：支持飞书、企业微信、Telegram、Bark 与自定义 JSON，60 秒后台去重巡检并高亮提取验证码，支持「发送测试推送」。
- **USB 端口拓扑图 & 一键脱敏诊断包**：完整列出 RNDIS / AT / ADB / 哑口角色；导出 JSON 自动对 IMEI / IMSI / ICCID / SMSC / 密码 / Webhook 密钥打码。
- **折叠式专家运维面板（默认收起 + 多重二次确认）**：完整保留 IMEI 读取/备份/改写（UCI 总闸 + 15 位格式与 Luhn 校验 + 弹窗二次确认 + 写前自动备份）及 F27/F32 ADB/SSH 隧道转发与双通道 Shell 执行。

## 后续更新与维护依据

1. **Fibocom FM350-GL 官方 AT 手册 & 3GPP 协议**：`AT+GTCCINFO`、`AT+GTCAINFO`、`AT+GTACT`、`AT+EMMCHLCK`、`AT+GTUSBMODE`、`AT+MTSM` 以及 3GPP TS 27.007 / 27.005（`+C5GREG`、`+CGCONTRDP`、PDU 短信）。
2. **上游 `LianXia233/luci-app-fm350` 精选同步**：定期跟进上游 `fm350d` 守护进程在固件兼容、串口自愈与协议解析上的有效修复（严格遵守 GPL-3.0）。
3. **OpenWrt / ImmortalWrt 平台适配**：跟进 LuCI JS API、rpcd ucode、netifd 与 Linux USB 内核驱动（`option` / `rndis_host`）变更。
4. **实机脱敏诊断回执**：使用「硬件诊断与 AT → 导出脱敏诊断包 (JSON)」获取零隐私泄露的现场证据（USB 拓扑、AT 响应、自愈时间线）。
5. **自动化 CI 门禁**：每次提交均经 `cargo test --locked`、`aarch64-unknown-linux-musl` 交叉编译、JS/Shell/JSON 契约与暗色主题 Token 测试验证。

## 版权与致谢

- 本项目依据 **GNU General Public License v3.0 (GPL-3.0-only)** 发布，完整协议见 [LICENSE](LICENSE)。
- Rust 守护进程 `fm350d` 衍生自 [LianXia233/luci-app-fm350](https://github.com/LianXia233/luci-app-fm350)（GPL-3.0），特此致谢原作者的开源贡献。
- LuCI 前端页面、样式表、安全锁频护栏、射频示波器、流量统计与 Webhook 推送模块由 ZWRT 项目重构与扩展。
