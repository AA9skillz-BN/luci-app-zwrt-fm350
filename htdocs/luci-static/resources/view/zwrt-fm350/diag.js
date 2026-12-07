'use strict';
'require view';
'require ui';
'require zwrt-fm350.api as api';

function luhnOk(imei) {
	var s = String(imei || '');
	if (!/^\d{15}$/.test(s)) return false;
	var sum = 0;
	for (var i = 0; i < 15; i++) {
		var d = Number(s[i]);
		if ((14 - i) % 2 === 1) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
	}
	return sum % 10 === 0;
}

var QUICK_AT = [
	{ label: 'AT 握手', cmd: 'AT' },
	{ label: '模组型号', cmd: 'ATI' },
	{ label: '固件版本', cmd: 'AT+CGMR' },
	{ label: 'SIM 状态', cmd: 'AT+CPIN?' },
	{ label: '小区/邻区', cmd: 'AT+GTCCINFO?' },
	{ label: 'CA 载波聚合', cmd: 'AT+GTCAINFO?' },
	{ label: 'PDP 列表', cmd: 'AT+CGDCONT?' },
	{ label: 'PDP 地址/DNS', cmd: 'AT+CGCONTRDP' },
	{ label: '数据通道绑定', cmd: 'AT+EMBIND?' },
	{ label: 'USB 模式', cmd: 'AT+GTUSBMODE?' },
	{ label: '22 路温度', cmd: 'AT+MTSM=1' }
];

return view.extend({
	load: function() {
		api.loadCss();
		return Promise.all([
			api.usbTopo(),
			api.ports(true),
			api.timeline(),
			api.config(),
			api.sshfwd()
		]);
	},

	render: function(initial) {
		var topo = (initial[0] && initial[0].ok && Array.isArray(initial[0].interfaces)) ? initial[0].interfaces : [];
		var portsRes = initial[1] || {};
		var ports = Array.isArray(portsRes.ports) ? portsRes.ports : [];
		var events = (initial[2] && initial[2].ok && Array.isArray(initial[2].events)) ? initial[2].events : [];
		var cfg = (initial[3] && initial[3].ok && initial[3].config) ? initial[3].config : {};
		var sshfwd = (initial[4] && initial[4].ok && initial[4].sshfwd) ? initial[4].sshfwd : {};

		var bannerEl = E('div', { 'class': 'zf-banner', 'style': 'display:none' });
		function setBanner(msg, cls) {
			if (!msg) {
				bannerEl.style.display = 'none';
				return;
			}
			bannerEl.className = 'zf-banner ' + (cls || '');
			bannerEl.textContent = msg;
			bannerEl.style.display = 'flex';
		}

		/* ================================================================
		 * Card 1: Visual USB Port Topology + Manual AT Port Selector
		 * ================================================================ */
		var topoTbody = E('tbody', {});
		var portSelect = E('select', { 'class': 'zf-select zf-mono', 'style': 'max-width:340px' });
		var currentPortPill = E('span', { 'class': 'zf-pill is-brand zf-mono' }, cfg.at_port || 'auto');

		function renderTopo(list) {
			topoTbody.innerHTML = '';
			if (!list.length) {
				topoTbody.appendChild(E('tr', {}, [
					E('td', { 'colspan': 5, 'style': 'color:var(--zf-muted)' }, '未检测到 FM350 (2cb7 / 0e8d:7125~7127) USB 接口，请检查模组供电或 USB 总线。')
				]));
				return;
			}
			list.forEach(function(it) {
				var roleCls = it.current_at ? 'is-ok'
					: (it.net_dev ? 'is-brand'
					: (it.role && it.role.indexOf('ADB') >= 0 ? 'is-warn' : ''));
				var nodeText = it.tty || (it.net_dev ? ('网卡 ' + it.net_dev) : '—');
				topoTbody.appendChild(E('tr', {}, [
					E('td', { 'class': 'zf-mono' }, it.iface || '—'),
					E('td', { 'class': 'zf-mono' }, (it.vid || '?') + ':' + (it.pid || '?')),
					E('td', { 'class': 'zf-mono' }, (it.driver || '—') + ' (' + (it.class_code || '—') + ')'),
					E('td', { 'class': 'zf-mono' }, nodeText),
					E('td', {}, [E('span', { 'class': 'zf-pill ' + roleCls }, it.role || '未知')])
				]));
			});
		}

		function renderPortOptions(list, activeVal) {
			portSelect.innerHTML = '';
			portSelect.appendChild(E('option', { 'value': 'auto' }, 'auto（推荐：自动探测 :1.6 / :1.2 并锁定拓扑 ID）'));
			var added = { 'auto': true };
			(list || []).forEach(function(p) {
				var val = p.by_id || p.stable || p.path;
				if (!val || added[val]) return;
				added[val] = true;
				var prefix = p.stable || p.by_id ? '★ ' : '';
				var tag = p.likely_fm350 ? ' [FM350]' : '';
				portSelect.appendChild(E('option', { 'value': val }, prefix + val + ' → ' + p.path + tag));
			});
			if (activeVal && !added[activeVal])
				portSelect.appendChild(E('option', { 'value': activeVal }, activeVal + '（当前配置）'));
			portSelect.value = activeVal || 'auto';
			currentPortPill.textContent = activeVal || 'auto';
		}

		var btnReprobe = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-primary' }, '一键重探活跃 AT 口');
		var btnRefreshTopo = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '刷新拓扑');
		var btnApplyPort = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '保存端口');

		btnRefreshTopo.addEventListener('click', function() {
			Promise.all([api.usbTopo(), api.ports(true), api.config()]).then(function(res) {
				if (res[0] && res[0].ok) renderTopo(res[0].interfaces || []);
				var c = (res[2] && res[2].ok && res[2].config) ? res[2].config : cfg;
				if (res[1] && res[1].ok) renderPortOptions(res[1].ports || [], c.at_port);
				setBanner('USB 端口拓扑已刷新', 'is-ok');
			});
		});

		btnReprobe.addEventListener('click', function() {
			btnReprobe.disabled = true;
			setBanner('正在释放旧句柄并按 :1.6 → :1.2 优先级逐口验证 AT 应答…', '');
			api.usbReprobe().then(function(r) {
				btnReprobe.disabled = false;
				if (r && r.ok) {
					renderTopo(r.interfaces || []);
					renderPortOptions(ports, r.at_port);
					setBanner('已自动探测并锁定活跃 AT 口：' + r.at_port, 'is-ok');
				} else {
					setBanner('重探失败：' + (r && r.error || '未发现可应答 AT 的串口'), 'is-err');
				}
			});
		});

		btnApplyPort.addEventListener('click', function() {
			var v = portSelect.value;
			btnApplyPort.disabled = true;
			api.set('at_port', v).then(function(r) {
				btnApplyPort.disabled = false;
				if (r && r.ok) {
					currentPortPill.textContent = v;
					setBanner('AT 端口已切换为 ' + v + '（下一条 AT 指令立即热切换生效）', 'is-ok');
				} else {
					setBanner('保存端口失败：' + (r && r.error || '未知错误'), 'is-err');
				}
			});
		});

		renderTopo(topo);
		renderPortOptions(ports, cfg.at_port || 'auto');

		var topoCard = E('div', { 'class': 'zf-subcard' }, [
			E('div', { 'class': 'zf-subcard-head' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
					E('strong', {}, 'USB 端口拓扑图（原生识别 2cb7 / 0e8d:7125~7127）'),
					currentPortPill
				]),
				E('div', { 'class': 'zf-actions' }, [btnRefreshTopo, btnReprobe])
			]),
			E('div', { 'class': 'zf-subcard-body' }, [
				E('div', { 'style': 'overflow-x:auto' }, [
					E('table', { 'class': 'zf-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', {}, 'USB 接口'),
								E('th', {}, 'VID:PID'),
								E('th', {}, '驱动 / Class'),
								E('th', {}, '系统节点'),
								E('th', {}, '识别角色')
							])
						]),
						topoTbody
					])
				])
			]),
			E('div', { 'class': 'zf-subcard-foot', 'style': 'flex-wrap:wrap' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1' }, [
					E('span', { 'style': 'font-size:12px;color:var(--zf-muted);font-weight:600' }, '手动指定 AT 口：'),
					portSelect,
					btnApplyPort
				]),
				E('span', { 'style': 'font-size:11.5px;color:var(--zf-muted)' }, '推荐保留 auto 或 ★ usb- 稳定拓扑标识，杜绝重启 ttyUSB 编号漂移')
			])
		]);

		/* ================================================================
		 * Card 2: Interactive AT Console
		 * ================================================================ */
		var atInput = E('input', { 'class': 'zf-input zf-mono', 'placeholder': '输入 AT 命令，例如 AT+GTCCINFO?（Enter 发送）' });
		var atLog = E('pre', { 'class': 'zf-terminal' }, '# ZWRT FM350 AT 诊断终端（经 fm350d 优先级串口队列独占执行，不与后台巡检冲突）\n# 注：IMEI 写命令在透传口强制拦截，请使用下方折叠专家面板。\n');
		var btnSendAt = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary' }, '发送 AT');
		var btnClearAt = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '清空终端');

		function execAt(cmd) {
			var c = String(cmd || '').trim();
			if (!c) return;
			btnSendAt.disabled = true;
			atLog.textContent += '\n>>> ' + c + '\n';
			atLog.scrollTop = atLog.scrollHeight;
			api.at(c).then(function(r) {
				btnSendAt.disabled = false;
				if (r && r.ok)
					atLog.textContent += (r.result || 'OK') + '\n';
				else
					atLog.textContent += '[ERR] ' + (r && r.error || '未知错误') + '\n';
				atLog.scrollTop = atLog.scrollHeight;
			});
		}

		btnSendAt.addEventListener('click', function() { execAt(atInput.value); });
		atInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				execAt(atInput.value);
			}
		});
		btnClearAt.addEventListener('click', function() { atLog.textContent = '# 终端已清空\n'; });

		var quickAtRow = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, QUICK_AT.map(function(q) {
			return E('button', {
				'type': 'button',
				'class': 'zf-btn zf-btn-sm zf-mono',
				'title': q.cmd,
				'click': function() {
					atInput.value = q.cmd;
					execAt(q.cmd);
				}
			}, q.label);
		}));

		var atCard = E('div', { 'class': 'zf-subcard' }, [
			E('div', { 'class': 'zf-subcard-head' }, [
				E('strong', {}, '交互式 AT 诊断终端'),
				btnClearAt
			]),
			E('div', { 'class': 'zf-subcard-body' }, [
				quickAtRow,
				E('div', { 'style': 'display:flex;gap:8px' }, [atInput, btnSendAt]),
				atLog
			])
		]);

		/* ================================================================
		 * Card 3: Self-Heal Event Timeline + Redacted Diagnostic Export
		 * ================================================================ */
		var timelineEl = E('div', { 'class': 'zf-timeline' });
		function renderTimeline(list) {
			timelineEl.innerHTML = '';
			if (!list || !list.length) {
				timelineEl.appendChild(E('div', { 'style': 'color:var(--zf-muted);padding:12px 0;font-size:12.5px' }, '暂无自愈与运维事件记录（重启/重连/安全锁频/Webhook 推送将实时记录在此）'));
				return;
			}
			list.forEach(function(ev) {
				var cls = ev.kind === 'heal' ? 'is-ok'
					: (ev.kind === 'lock' ? 'is-warn'
					: (ev.kind === 'sms' ? 'is-brand' : ''));
				timelineEl.appendChild(E('div', { 'class': 'zf-ev-row' }, [
					E('span', { 'class': 'zf-pill ' + cls }, ev.kind || 'info'),
					E('div', { 'style': 'flex:1;min-width:0' }, [
						E('div', { 'style': 'display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap' }, [
							E('strong', {}, ev.title || '事件'),
							E('span', { 'class': 'zf-mono', 'style': 'font-size:11px;color:var(--zf-muted)' }, api.fmtDateTime(ev.ts))
						]),
						ev.detail ? E('div', { 'style': 'font-size:12px;color:var(--zf-muted);margin-top:2px;word-break:break-word' }, ev.detail) : ''
					])
				]));
			});
		}
		renderTimeline(events);

		var btnRefreshTl = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '刷新时间线');
		var btnExportDiag = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-ok' }, '导出脱敏诊断包 (JSON)');

		btnRefreshTl.addEventListener('click', function() {
			api.timeline().then(function(r) {
				if (r && r.ok) renderTimeline(r.events || []);
			});
		});

		btnExportDiag.addEventListener('click', function() {
			btnExportDiag.disabled = true;
			api.diag().then(function(r) {
				btnExportDiag.disabled = false;
				if (!r || !r.ok) {
					setBanner('生成诊断包失败：' + (r && r.error || '未知错误'), 'is-err');
					return;
				}
				var blob = new Blob([JSON.stringify(r.diag || r, null, 2)], { type: 'application/json' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'zwrt-fm350-diag-' + new Date().toISOString().slice(0, 10) + '.json';
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
				setBanner('已导出脱敏诊断 JSON（IMEI / IMSI / ICCID / SMSC / 密码 / Webhook 密钥均已自动打码）', 'is-ok');
			});
		});

		var timelineCard = E('div', { 'class': 'zf-subcard' }, [
			E('div', { 'class': 'zf-subcard-head' }, [
				E('strong', {}, '自愈事件时间线与一键排障'),
				E('div', { 'class': 'zf-actions' }, [btnRefreshTl, btnExportDiag])
			]),
			E('div', { 'class': 'zf-subcard-body' }, [timelineEl])
		]);

		/* ================================================================
		 * Card 4: Hardware Maintenance & USB 2.0 Compatibility
		 * ================================================================ */
		var usb2Chk = E('input', { 'type': 'checkbox', 'checked': !!cfg.usb2_compat });
		usb2Chk.addEventListener('change', function() {
			api.set('usb2_compat', usb2Chk.checked ? '1' : '0').then(function(r) {
				if (r && r.ok)
					setBanner('USB 2.0 兼容开关已保存（' + (usb2Chk.checked ? '已启用' : '已关闭') + '，下次重启路由器生效；如需立即切换可在 SSH 执行 /etc/init.d/fm350-usb-compat restart）', 'is-ok');
				else
					setBanner('保存失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		var usbModeSel = E('select', { 'class': 'zf-select', 'style': 'max-width:240px' }, [
			E('option', { 'value': '41' }, '41 — RNDIS + AT + ADB（推荐/实机默认）'),
			E('option', { 'value': '40' }, '40 — RNDIS + AT（无 ADB）'),
			E('option', { 'value': '18' }, '18 — MBIM + AT')
		]);
		usbModeSel.value = '41';

		var btnSetUsbMode = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-warn' }, '切换 USB 模式');
		btnSetUsbMode.addEventListener('click', function() {
			var m = usbModeSel.value;
			api.confirmModal('切换模组 USB 模式', '将下发 AT+GTUSBMODE=' + m + '，模组会立即断开并重新枚举 USB 接口。', '切到非 RNDIS 模式可能导致宿主机驱动不匹配而暂时失联。', '确认切换', true)
				.then(function(ok) {
					if (!ok) return;
					return api.usbmode(m).then(function(r) {
						if (r && r.ok) setBanner('USB 模式已下发为 ' + m + '，请等待 10~20 秒模组重新枚举', 'is-ok');
						else setBanner('切换失败：' + (r && r.error || '未知错误'), 'is-err');
					});
				});
		});

		var maintCard = E('div', { 'class': 'zf-subcard' }, [
			E('div', { 'class': 'zf-subcard-head' }, [
				E('strong', {}, '硬件维护与 USB 兼容控制'),
				E('span', { 'class': 'zf-pill' }, 'MT7981 / FM350-GL')
			]),
			E('div', { 'class': 'zf-subcard-body' }, [
				E('div', { 'class': 'zf-toggle-row' }, [
					E('div', {}, [
						E('div', { 'style': 'font-weight:600' }, 'USB 2.0 兼容防掉盘模式（usb2_compat）'),
						E('div', { 'style': 'font-size:12px;color:var(--zf-muted)' }, '部分 M.2 转接板或 USB 3.0 供电不稳时，开启后通过 /etc/init.d/fm350-usb-compat 降速到 USB 2.0 高速稳定运行')
					]),
					api.makeToggle(usb2Chk)
				]),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px' }, [
					E('button', {
						'type': 'button', 'class': 'zf-btn zf-btn-sm',
						'click': function() {
							api.confirmModal('切换 SIM 卡槽', '切换到 SIM 卡槽 0（外置主卡槽）？模组将短暂脱网重注。', '', '切到 SIM 0', false)
								.then(function(ok) { if (ok) api.sim(0).then(function(r) { setBanner(r && r.ok ? '已切到 SIM 卡槽 0' : ('切换失败：' + (r && r.error)), r && r.ok ? 'is-ok' : 'is-err'); }); });
						}
					}, '切到 SIM 0'),
					E('button', {
						'type': 'button', 'class': 'zf-btn zf-btn-sm',
						'click': function() {
							api.confirmModal('切换 SIM 卡槽', '切换到 SIM 卡槽 1（内置 eSIM/副卡槽）？模组将短暂脱网重注。', '', '切到 SIM 1', false)
								.then(function(ok) { if (ok) api.sim(1).then(function(r) { setBanner(r && r.ok ? '已切到 SIM 卡槽 1' : ('切换失败：' + (r && r.error)), r && r.ok ? 'is-ok' : 'is-err'); }); });
						}
					}, '切到 SIM 1'),
					E('button', {
						'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-ok',
						'click': function() {
							api.cfun(1).then(function(r) { setBanner(r && r.ok ? '射频已恢复全功能在线 (CFUN=1)' : ('失败：' + (r && r.error)), r && r.ok ? 'is-ok' : 'is-err'); });
						}
					}, '射频在线 (CFUN=1)'),
					E('button', {
						'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-warn',
						'click': function() {
							api.confirmModal('关闭射频 (飞行模式)', '下发 AT+CFUN=0 将立即断开蜂窝连接。', '用于强制重置注网上下文或排查发热。', '确认关闭射频', true)
								.then(function(ok) { if (ok) api.cfun(0).then(function(r) { setBanner(r && r.ok ? '已进入最低功能模式 (CFUN=0)' : ('失败：' + (r && r.error)), r && r.ok ? 'is-warn' : 'is-err'); }); });
						}
					}, '飞行模式 (CFUN=0)'),
					E('button', {
						'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-danger',
						'click': function() {
							api.confirmModal('软重启 FM350 模组', '确定下发 AT+CFUN=15 重启基带模组吗？', '蜂窝网络将中断约 20~40 秒，守护进程会自动重连并重新拨号。', '确认重启模组', true)
								.then(function(ok) { if (ok) api.reboot().then(function(r) { setBanner(r && r.ok ? '已下发模组软重启指令 (AT+CFUN=15)' : ('失败：' + (r && r.error)), r && r.ok ? 'is-ok' : 'is-err'); }); });
						}
					}, '软重启模组')
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px' }, [
					E('span', { 'style': 'font-size:12px;color:var(--zf-muted);font-weight:600' }, 'USB 组合模式：'),
					usbModeSel,
					btnSetUsbMode
				])
			])
		]);

		/* ================================================================
		 * Card 5: Collapsed Double-Confirmed Expert Panel (IMEI + F27/F32)
		 * ================================================================ */
		var imeiReal = '';
		var imeiRevealed = false;
		var imeiDisplayEl = E('span', { 'class': 'zf-mono', 'style': 'font-weight:700' }, '点击「读取当前 IMEI」查询');
		var imeiBackupEl = E('span', { 'class': 'zf-mono', 'style': 'font-size:12px;color:var(--zf-muted)' }, '尚未读取备份状态');
		var imeiGateChk = E('input', { 'type': 'checkbox', 'checked': !!cfg.imei_write });
		var imeiInput = E('input', { 'class': 'zf-input zf-mono', 'maxlength': 15, 'placeholder': '输入 15 位纯数字新 IMEI' });
		var imeiCheckHint = E('span', { 'style': 'font-size:12px;color:var(--zf-muted)' }, '需先打开上方写入总闸，写入前后端会自动备份原 IMEI');

		function updateImeiDisplay() {
			if (!imeiReal) return;
			imeiDisplayEl.textContent = imeiRevealed ? imeiReal : api.maskId(imeiReal);
		}

		imeiInput.addEventListener('input', function() {
			var v = imeiInput.value.trim();
			if (!v) {
				imeiCheckHint.textContent = '需先打开上方写入总闸，写入前后端会自动备份原 IMEI';
				return;
			}
			if (!/^\d{15}$/.test(v)) {
				imeiCheckHint.textContent = '格式未通过：当前 ' + v.length + ' 位，必须为 15 位纯数字';
				return;
			}
			imeiCheckHint.textContent = luhnOk(v)
				? '格式通过 · Luhn 校验位正确'
				: '格式通过 · 提示：Luhn 第 15 位校验位不标准（后端仅提醒不阻断）';
		});

		imeiGateChk.addEventListener('change', function() {
			api.set('imei_write', imeiGateChk.checked ? '1' : '0').then(function(r) {
				if (r && r.ok)
					setBanner('IMEI 写入总闸（fm350.main.imei_write）已' + (imeiGateChk.checked ? '解锁' : '锁定'), imeiGateChk.checked ? 'is-warn' : 'is-ok');
				else
					setBanner('切换写入总闸失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		var btnImeiRead = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '读取当前 IMEI');
		var btnImeiEye = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '显示明文');
		var btnImeiBackup = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-ok' }, '立即备份');
		var btnImeiWrite = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-danger' }, '写入新 IMEI');

		btnImeiRead.addEventListener('click', function() {
			btnImeiRead.disabled = true;
			api.imeiRead().then(function(r) {
				btnImeiRead.disabled = false;
				if (r && r.ok && r.imei) {
					imeiReal = r.imei.imei || '';
					imeiGateChk.checked = !!r.imei.write_enabled;
					updateImeiDisplay();
					imeiBackupEl.textContent = r.imei.backup ? ('已存在备份：' + api.maskId(r.imei.backup)) : '尚未创建 /etc/fm350/imei.backup';
				} else {
					setBanner('读取 IMEI 失败：' + (r && r.error || '未知错误'), 'is-err');
				}
			});
		});

		btnImeiEye.addEventListener('click', function() {
			imeiRevealed = !imeiRevealed;
			btnImeiEye.textContent = imeiRevealed ? '隐藏明文' : '显示明文';
			updateImeiDisplay();
		});

		btnImeiBackup.addEventListener('click', function() {
			btnImeiBackup.disabled = true;
			api.imeiBackup().then(function(r) {
				btnImeiBackup.disabled = false;
				if (r && r.ok) {
					imeiBackupEl.textContent = '备份成功（/etc/fm350/imei.backup）';
					setBanner('当前 IMEI 已备份至 /etc/fm350/imei.backup', 'is-ok');
				} else {
					setBanner('备份失败：' + (r && r.error || '未知错误'), 'is-err');
				}
			});
		});

		btnImeiWrite.addEventListener('click', function() {
			var v = imeiInput.value.trim();
			if (!imeiGateChk.checked) {
				setBanner('请先开启「允许写入 IMEI 总闸」开关', 'is-warn');
				return;
			}
			if (!/^\d{15}$/.test(v)) {
				setBanner('IMEI 必须为 15 位纯数字', 'is-warn');
				return;
			}
			var warnMsg = '即将执行高风险扩展指令 AT+EGMREXT=1,7 写入新串号 ' + v + '。后端会先自动备份原 IMEI，写入后需软重启模组生效。请确认你拥有该设备的合法维护权限。';
			api.confirmModal('二次确认：写入模组 IMEI', '目标 IMEI：' + v + (luhnOk(v) ? '（Luhn 通过）' : '（Luhn 非标准）'), warnMsg, '确认写入 IMEI', true)
				.then(function(ok) {
					if (!ok) return;
					btnImeiWrite.disabled = true;
					return api.imeiWrite(v, true).then(function(r) {
						btnImeiWrite.disabled = false;
						if (r && r.ok) {
							setBanner('IMEI 写入成功，请执行「软重启模组」使新串号生效', 'is-ok');
						} else {
							setBanner('IMEI 写入失败：' + (r && r.error || '未知错误'), 'is-err');
						}
					});
				});
		});

		/* ---- Expert Sub-card B: F27/F32 ADB & SSH Tunnel + ModExec ---- */
		var sshEnableChk = E('input', { 'type': 'checkbox', 'checked': !!cfg.sshfwd_enable });
		var sshLanPort = E('input', { 'type': 'number', 'class': 'zf-input zf-mono', 'min': 1024, 'max': 65535, 'value': String(cfg.sshfwd_lan_port || 2222) });
		var sshFwdPort = E('input', { 'type': 'number', 'class': 'zf-input zf-mono', 'min': 1024, 'max': 65535, 'value': String(cfg.sshfwd_port || 22222) });
		var sshStatusRow = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' });

		function renderSshState(s) {
			sshStatusRow.innerHTML = '';
			sshStatusRow.appendChild(E('span', { 'class': 'zf-pill ' + (s.enabled ? 'is-ok' : '') }, s.enabled ? '转发已启用' : '转发已关闭'));
			sshStatusRow.appendChild(E('span', { 'class': 'zf-pill ' + (s.adb_online ? 'is-ok' : 'is-warn') }, s.adb_online ? 'ADB 在线' : 'ADB 离线'));
			sshStatusRow.appendChild(E('span', { 'class': 'zf-pill ' + (s.forward_ok ? 'is-ok' : '') }, s.forward_ok ? 'ADB 隧道就绪' : '无隧道'));
			sshStatusRow.appendChild(E('span', { 'class': 'zf-pill ' + (s.socat_running ? 'is-ok' : '') }, s.socat_running ? ('socat :' + (s.lan_port || cfg.sshfwd_lan_port || 2222)) : 'socat 未运行'));
			if (s.port_conflict)
				sshStatusRow.appendChild(E('span', { 'class': 'zf-pill is-err' }, '端口冲突'));
			if (s.detail)
				sshStatusRow.appendChild(E('span', { 'style': 'font-size:12px;color:var(--zf-muted)' }, s.detail));
		}
		renderSshState(sshfwd);

		var btnSaveSsh = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-primary' }, '保存转发配置');
		var btnRefreshSsh = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '刷新状态');
		var btnBootstrap = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-ok' }, '注入 SSH 免密公钥');

		btnSaveSsh.addEventListener('click', function() {
			api.setBatch([
				['sshfwd_enable', sshEnableChk.checked ? '1' : '0'],
				['sshfwd_lan_port', sshLanPort.value.trim() || '2222'],
				['sshfwd_port', sshFwdPort.value.trim() || '22222']
			]).then(function(r) {
				if (r && r.ok !== false) setBanner('ADB/SSH 转发配置已保存（守护进程 15 秒内自动拉起/收口）', 'is-ok');
				else setBanner('保存失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		btnRefreshSsh.addEventListener('click', function() {
			api.sshfwd().then(function(r) {
				if (r && r.ok && r.sshfwd) renderSshState(r.sshfwd);
			});
		});

		btnBootstrap.addEventListener('click', function() {
			btnBootstrap.disabled = true;
			api.sshbootstrap().then(function(r) {
				btnBootstrap.disabled = false;
				if (r && r.ok) setBanner('SSH 公钥引导完成：' + JSON.stringify(r.result), 'is-ok');
				else setBanner('SSH 公钥引导失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		var modChan = E('select', { 'class': 'zf-select', 'style': 'max-width:110px' }, [
			E('option', { 'value': 'adb' }, 'ADB'),
			E('option', { 'value': 'ssh' }, 'SSH')
		]);
		var modCmd = E('input', { 'class': 'zf-input zf-mono', 'placeholder': '在模组 AP 内执行命令（如 uname -a）' });
		var modOut = E('pre', { 'class': 'zf-terminal', 'style': 'min-height:100px;max-height:200px' }, '# 模组内部 Shell 输出（仅适用于已开启 ADB/SSH 调试的模组固件）');
		var btnModExec = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-warn' }, '执行');

		btnModExec.addEventListener('click', function() {
			var cmd = modCmd.value.trim();
			if (!cmd) return;
			btnModExec.disabled = true;
			api.modexec(modChan.value, cmd).then(function(r) {
				btnModExec.disabled = false;
				if (r && r.ok)
					modOut.textContent = JSON.stringify(r.result, null, 2);
				else
					modOut.textContent = '[ERR] ' + (r && r.error || '执行失败');
			});
		});

		var expertDetails = E('details', { 'class': 'zf-expert-details' }, [
			E('summary', {}, [
				E('span', {}, '专家运维面板（默认折叠 · IMEI 串号管理 & F27/F32 ADB/SSH 模组通道）'),
				E('span', { 'class': 'zf-pill is-warn' }, '高风险 / 进阶')
			]),
			E('div', { 'class': 'zf-grid-2', 'style': 'margin-top:14px' }, [
				E('div', { 'class': 'zf-subcard is-warn' }, [
					E('div', { 'class': 'zf-subcard-head' }, [
						E('strong', {}, 'IMEI 串号管理（三重保护）'),
						E('div', { 'class': 'zf-actions' }, [btnImeiRead, btnImeiEye, btnImeiBackup])
					]),
					E('div', { 'class': 'zf-subcard-body' }, [
						E('div', { 'class': 'zf-kv' }, [E('span', { 'class': 'zf-kv-k' }, '当前 IMEI'), imeiDisplayEl]),
						E('div', { 'class': 'zf-kv' }, [E('span', { 'class': 'zf-kv-k' }, '自动备份'), imeiBackupEl]),
						E('div', { 'class': 'zf-toggle-row' }, [
							E('div', {}, [
								E('div', { 'style': 'font-weight:600' }, '允许写入 IMEI 总闸（fm350.main.imei_write）'),
								E('div', { 'style': 'font-size:11.5px;color:var(--zf-muted)' }, '默认关闭；关闭时后端与透传口均严格禁止修改串号')
							]),
							api.makeToggle(imeiGateChk)
						]),
						E('div', { 'style': 'display:flex;gap:8px' }, [imeiInput, btnImeiWrite]),
						imeiCheckHint
					])
				]),
				E('div', { 'class': 'zf-subcard' }, [
					E('div', { 'class': 'zf-subcard-head' }, [
						E('strong', {}, 'F27/F32 模组 ADB/SSH 转发与 Shell'),
						E('div', { 'class': 'zf-actions' }, [btnRefreshSsh, btnBootstrap])
					]),
					E('div', { 'class': 'zf-subcard-body' }, [
						sshStatusRow,
						E('div', { 'class': 'zf-toggle-row' }, [
							E('div', {}, [
								E('div', { 'style': 'font-weight:600' }, '启用 ADB → LAN SSH 转发（sshfwd_enable）'),
								E('div', { 'style': 'font-size:11.5px;color:var(--zf-muted)' }, '把模组 dropbear:22 映射到路由器 LAN，默认关闭零开销')
							]),
							api.makeToggle(sshEnableChk)
						]),
						E('div', { 'class': 'zf-form-grid' }, [
							E('div', { 'class': 'zf-field' }, [E('label', {}, 'LAN 暴露端口'), sshLanPort]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '本机 ADB 转发端口'), sshFwdPort])
						]),
						E('div', { 'style': 'display:flex;justify-content:flex-end' }, [btnSaveSsh]),
						E('div', { 'style': 'display:flex;gap:8px;margin-top:4px' }, [modChan, modCmd, btnModExec]),
						modOut
					])
				])
			])
		]);

		return E('div', { 'class': 'zf-page' }, [
			bannerEl,
			topoCard,
			E('div', { 'class': 'zf-grid-2' }, [atCard, timelineCard]),
			maintCard,
			expertDetails
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
