'use strict';
'require view';
'require poll';
'require zwrt-fm350.api as api';

var NR_BANDS = [
	{ code: '501', label: 'n1 (2100)' },
	{ code: '503', label: 'n3 (1800)' },
	{ code: '505', label: 'n5 (850)' },
	{ code: '508', label: 'n8 (900)' },
	{ code: '5028', label: 'n28 (700)' },
	{ code: '5041', label: 'n41 (2600)' },
	{ code: '5077', label: 'n77 (3700)' },
	{ code: '5078', label: 'n78 (3500)' },
	{ code: '5079', label: 'n79 (4900)' }
];

var BAND_PRESETS = [
	{ label: '三网高速去低频 (n28/n41/n78/n79)', rat: '14', pref: '6', bands: ['5028', '5041', '5078', '5079'] },
	{ label: '电信/联通 5G (n1+n78)', rat: '14', pref: '6', bands: ['501', '5078'] },
	{ label: '纯 n78 极速', rat: '14', pref: '6', bands: ['5078'] },
	{ label: '移动 5G 主力 (n41+n79)', rat: '14', pref: '6', bands: ['5041', '5079'] },
	{ label: '清空已选', rat: null, pref: null, bands: [] }
];

var LTE_BANDS = [
	{ code: '101', label: 'B1' },
	{ code: '103', label: 'B3' },
	{ code: '105', label: 'B5' },
	{ code: '108', label: 'B8' },
	{ code: '134', label: 'B34' },
	{ code: '138', label: 'B38' },
	{ code: '139', label: 'B39' },
	{ code: '140', label: 'B40' },
	{ code: '141', label: 'B41' }
];

return view.extend({
	load: function() {
		return Promise.all([
			api.config(),
			api.lockStatus(),
			api.lockSafeStatus(),
			api.traffic(),
			api.status(false),
			api.net(),
			api.multiwanStatus()
		]);
	},

	render: function(loaded) {
		api.loadCss();

		var cfg = (loaded[0] && loaded[0].config) || {};
		var lockRaw = (loaded[1] && loaded[1].lock) || [];
		var safeSt = (loaded[2] && loaded[2].safe_lock) || { pending: false };
		var tr = (loaded[3] && loaded[3].traffic) || {};
		var curStatus = (loaded[4] && loaded[4].status) || {};
		var curNet = (loaded[5] && loaded[5].net) || {};
		var mwData = loaded[6] || {};
		var curSig = curStatus.signal || {};
		var curPdp = curStatus.pdp || {};

		var notice = E('div', { 'class': 'zf-banner', 'style': 'display:none' }, '');
		var safeBanner = E('div', { 'class': 'zf-banner is-warn', 'style': 'display:none' }, '');

		function showNotice(msg, kind) {
			notice.style.display = 'flex';
			notice.className = 'zf-banner ' + (kind === 'err' ? 'is-err' : (kind === 'warn' ? 'is-warn' : 'is-ok'));
			notice.textContent = msg;
		}

		function renderSafeBanner(sl) {
			safeSt = sl || { pending: false };
			if (!safeSt.pending) {
				safeBanner.style.display = 'none';
				return;
			}
			safeBanner.innerHTML = '';
			safeBanner.style.display = 'flex';
			safeBanner.appendChild(E('span', {},
				'🛡️ 安全锁频护栏运行中（' + safeSt.kind + ': ' + safeSt.target + '）：将在 ' + safeSt.remaining_secs + ' 秒后自动回滚！'));
			safeBanner.appendChild(E('div', { 'style': 'display:flex;gap:8px' }, [
				E('button', {
					'type': 'button',
					'class': 'zf-btn zf-btn-ok zf-btn-sm',
					'click': function() {
						api.lockConfirm().then(function(r) {
							renderSafeBanner(r && r.safe_lock);
							showNotice('✓ 已确认当前锁频/锁小区生效，自动回滚已取消。', 'ok');
						});
					}
				}, '确认生效'),
				E('button', {
					'type': 'button',
					'class': 'zf-btn zf-btn-danger zf-btn-sm',
					'click': function() {
						api.lockRollback().then(function(r) {
							renderSafeBanner(r && r.safe_lock);
							showNotice('已手动回滚至默认自动选频/解锁状态。', 'warn');
						});
					}
				}, '立即回滚')
			]));
		}

		/* ---- Card 1: Dial & Network Settings ---- */
		var cfgApnRaw = String(cfg.apn || 'auto').trim();
		var isAutoInit = (!cfgApnRaw || cfgApnRaw.toLowerCase() === 'auto');
		var resolvedApnHint = curPdp.apn_auto_resolved || curPdp.apn || '';
		var detectedCarrier = curPdp.apn_auto_carrier || curSig.operator_name || '';
		var detectedPlmn = curPdp.apn_auto_plmn || '';

		var selApnMode = E('select', { 'class': 'zf-select' }, [
			['auto', '自动匹配 · 按 SIM 卡 PLMN（推荐，换卡即用）'],
			['manual', '手动指定 APN']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': (isAutoInit ? 'auto' : 'manual') === p[0] ? 'selected' : null }, p[1]);
		}));

		var inpApn = E('input', {
			'class': 'zf-input zf-mono',
			'value': isAutoInit ? (resolvedApnHint || 'CTNET') : cfgApnRaw,
			'placeholder': '如 CTNET / CMNET / 3GNET / CBNET'
		});
		var apnAutoText = (detectedCarrier && resolvedApnHint)
			? (detectedCarrier + (detectedPlmn ? (' (' + detectedPlmn + ')') : '') + ' → ' + resolvedApnHint)
			: (resolvedApnHint ? ('当前识别 → ' + resolvedApnHint) : '已启用自动匹配（拨号时按 SIM 卡 PLMN 自动选择 APN）');
		var apnAutoHint = E('div', {
			'class': 'zf-chip zf-mono',
			'style': 'display:flex;align-items:center;min-height:36px;padding:6px 10px'
		}, apnAutoText);
		var apnValLabel = E('label', {}, isAutoInit ? '当前自动识别结果' : '自定义 APN 接入点');
		var apnSubPill = E('span', { 'class': 'zf-pill ' + (isAutoInit ? 'is-ok' : '') },
			isAutoInit ? ('自动匹配' + (resolvedApnHint ? (' · ' + resolvedApnHint) : '')) : '手动 APN · 避开 IMS');

		function syncApnModeUi() {
			var auto = selApnMode.value === 'auto';
			apnValLabel.textContent = auto ? '当前自动识别结果' : '自定义 APN 接入点';
			apnAutoHint.style.display = auto ? 'flex' : 'none';
			inpApn.style.display = auto ? 'none' : '';
			apnSubPill.className = 'zf-pill ' + (auto ? 'is-ok' : '');
			apnSubPill.textContent = auto
				? ('自动匹配' + (resolvedApnHint ? (' · ' + resolvedApnHint) : ''))
				: '手动 APN · 避开 IMS';
		}
		selApnMode.addEventListener('change', syncApnModeUi);
		syncApnModeUi();
		var selPdp = E('select', { 'class': 'zf-select' }, ['IPV4V6', 'IP', 'IPV6'].map(function(v) {
			return E('option', { 'value': v, 'selected': (cfg.pdp_type || 'IPV4V6') === v ? 'selected' : null }, v);
		}));
		var inpCid = E('input', { 'class': 'zf-input zf-mono', 'type': 'number', 'min': '1', 'max': '16', 'value': String(cfg.cid || 1) });
		var selAuth = E('select', { 'class': 'zf-select' }, [
			['none', '无鉴权 (none)'], ['pap', 'PAP'], ['chap', 'CHAP'], ['both', 'PAP + CHAP']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': (cfg.auth || 'none') === p[0] ? 'selected' : null }, p[1]);
		}));
		var inpUser = E('input', { 'class': 'zf-input', 'value': cfg.username || '', 'placeholder': '可选' });
		var hasPassword = !!cfg.has_password;
		var inpPass = E('input', {
			'class': 'zf-input',
			'type': 'password',
			'value': '',
			'placeholder': hasPassword ? '已保存密码（留空保持不变）' : '可选'
		});
		var chkClearPass = E('input', { 'type': 'checkbox' });
		var clearPassWrap = E('label', { 'style': 'display:' + (hasPassword ? 'inline-flex' : 'none') + ';align-items:center;gap:6px;margin-top:4px;font-size:11.5px;color:var(--zf-muted);cursor:pointer' }, [
			chkClearPass,
			'清除已保存密码'
		]);
		var selV6Mode = E('select', { 'class': 'zf-select' }, [
			['dhcpv6', 'DHCPv6 (推荐)'], ['ra', 'SLAAC / RA'], ['static', '静态 /128'], ['off', '关闭 IPv6']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': (cfg.v6_mode || 'dhcpv6') === p[0] ? 'selected' : null }, p[1]);
		}));
		var selUnbound = E('select', { 'class': 'zf-select' }, [
			['auto', '自动 (先等 atproxy 再回落)'],
			['legacy', '原厂固件直连 (推荐 29.23.17)'],
			['assisted', '改版固件托管 (F27 atproxy)']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': (cfg.unbound_policy || 'auto') === p[0] ? 'selected' : null }, p[1]);
		}));
		var inpDns4A = E('input', { 'class': 'zf-input zf-mono', 'value': cfg.dns4_primary || '119.29.29.29' });
		var inpDns4B = E('input', { 'class': 'zf-input zf-mono', 'value': cfg.dns4_secondary || '223.5.5.5' });
		var inpNetProbes = E('input', {
			'class': 'zf-input zf-mono',
			'value': cfg.net_guard_probes || '223.5.5.5,119.29.29.29,2400:3200::1,2402:4e00::',
			'placeholder': '逗号分隔 IPv4/IPv6 探针地址'
		});

		var cfgTtl = Number(cfg.ttl_fix || 0);
		var isPresetTtl = (cfgTtl === 0 || cfgTtl === 64 || cfgTtl === 65 || cfgTtl === 128);
		var initTtlMode = isPresetTtl ? String(cfgTtl) : 'custom';
		var selTtlFix = E('select', { 'class': 'zf-select' }, [
			['0', '关闭 · 原始 TTL（默认，零额外开销）'],
			['64', '固定 64 · 伪装手机 / Linux 直连'],
			['65', '固定 65 · 兼容路由器后多跳设备'],
			['128', '固定 128 · 伪装 Windows 直连'],
			['custom', '自定义值（16–255）']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': initTtlMode === p[0] ? 'selected' : null }, p[1]);
		}));
		var inpTtlCustom = E('input', {
			'class': 'zf-input zf-mono',
			'type': 'number',
			'min': '16',
			'max': '255',
			'placeholder': '16–255，如 64 / 65 / 128',
			'value': (!isPresetTtl && cfgTtl >= 16 && cfgTtl <= 255) ? String(cfgTtl) : '64'
		});
		var ttlStatusHint = E('div', {
			'class': 'zf-chip zf-mono',
			'style': 'display:flex;align-items:center;min-height:36px;padding:6px 10px'
		}, '');
		var ttlRightLabel = E('label', {}, 'TTL / Hop Limit 状态');

		function updateTtlStatusText(netObj) {
			var n = netObj || curNet || {};
			var activeTtl = (n.ttl_active && Number(n.ttl_fix || 0) >= 16) ? Number(n.ttl_fix) : 0;
			var wantTtl = selTtlFix.value === 'custom' ? Number(inpTtlCustom.value || 0) : Number(selTtlFix.value || 0);
			if (wantTtl === 0) {
				ttlStatusHint.textContent = activeTtl
					? ('当前已生效 TTL/HL=' + activeTtl + '（保存后关闭并恢复流分载）')
					: '未启用（零开销，不干预流分载）';
			} else if (activeTtl === wantTtl) {
				ttlStatusHint.textContent = '✓ 已生效：TTL/HL=' + activeTtl
					+ (n.ttl_bypass_offload ? '（已自动旁路流分载）' : '');
			} else {
				ttlStatusHint.textContent = '保存后经 nftables 实时生效（TTL/HL=' + wantTtl + '），无需重拨';
			}
		}

		function syncTtlUi() {
			var isCustom = selTtlFix.value === 'custom';
			ttlRightLabel.textContent = isCustom ? '自定义 TTL / HL 值 (16–255)' : 'TTL / Hop Limit 状态';
			inpTtlCustom.style.display = isCustom ? '' : 'none';
			ttlStatusHint.style.display = isCustom ? 'none' : 'flex';
			updateTtlStatusText(curNet);
		}
		selTtlFix.addEventListener('change', syncTtlUi);
		syncTtlUi();

		var chkAutoDial = E('input', { 'type': 'checkbox', 'checked': cfg.auto_dial !== false ? 'checked' : null });
		var chkIpv6 = E('input', { 'type': 'checkbox', 'checked': cfg.ipv6 ? 'checked' : null });
		var chkV6Relay = E('input', { 'type': 'checkbox', 'checked': cfg.v6_lan_relay ? 'checked' : null });
		var chkDnsForce = E('input', { 'type': 'checkbox', 'checked': cfg.dns_force !== false ? 'checked' : null });
		var chkNetGuard = E('input', { 'type': 'checkbox', 'checked': cfg.net_guard !== false ? 'checked' : null });
		var chkBootRec = E('input', { 'type': 'checkbox', 'checked': cfg.boot_recovery !== false ? 'checked' : null });

		var btnSaveDial = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary zf-btn-sm' }, '保存拨号配置');
		var btnSaveAndDial = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-ok zf-btn-sm' }, '保存并立即重拨');

		function saveDialConfig(andRedial) {
			var apnToSave = selApnMode.value === 'auto' ? 'auto' : inpApn.value.trim();
			if (selApnMode.value === 'manual' && !apnToSave) {
				showNotice('手动模式下请输入 APN 名称，或切换为「自动匹配」。', 'warn');
				return;
			}
			var ttlToSave = selTtlFix.value === 'custom' ? inpTtlCustom.value.trim() : selTtlFix.value;
			if (selTtlFix.value === 'custom') {
				var ttlNum = Number(ttlToSave);
				if (!/^[0-9]+$/.test(ttlToSave) || ttlNum < 16 || ttlNum > 255) {
					showNotice('自定义 TTL / Hop Limit 必须为 16–255 之间的整数。', 'warn');
					return;
				}
			}
			btnSaveDial.disabled = true;
			btnSaveAndDial.disabled = true;
			var pairs = [
				['apn', apnToSave],
				['pdp_type', selPdp.value],
				['cid', inpCid.value.trim() || '1'],
				['auth', selAuth.value],
				['username', inpUser.value],
				['v6_mode', selV6Mode.value],
				['v6_lan_relay', chkV6Relay.checked ? '1' : '0'],
				['unbound_policy', selUnbound.value],
				['dns4_primary', inpDns4A.value.trim()],
				['dns4_secondary', inpDns4B.value.trim()],
				['net_guard_probes', inpNetProbes.value.trim()],
				['ttl_fix', ttlToSave],
				['auto_dial', chkAutoDial.checked ? '1' : '0'],
				['ipv6', chkIpv6.checked ? '1' : '0'],
				['dns_force', chkDnsForce.checked ? '1' : '0'],
				['net_guard', chkNetGuard.checked ? '1' : '0'],
				['boot_recovery', chkBootRec.checked ? '1' : '0']
			];
			if (chkClearPass.checked) {
				pairs.push(['clear_password', '1']);
			} else if (inpPass.value !== '') {
				pairs.push(['password', inpPass.value]);
			}
			api.setBatch(pairs).then(function(r) {
				if (!r || !r.ok) {
					showNotice('保存失败：' + ((r && r.error) || '未知错误'), 'err');
					return;
				}
				if (chkClearPass.checked) {
					hasPassword = false;
					chkClearPass.checked = false;
					inpPass.value = '';
					inpPass.placeholder = '可选';
					clearPassWrap.style.display = 'none';
				} else if (inpPass.value !== '') {
					hasPassword = true;
					inpPass.value = '';
					inpPass.placeholder = '已保存密码（留空保持不变）';
					clearPassWrap.style.display = 'inline-flex';
				}
				api.net().then(function(nr) {
					if (nr && nr.net) {
						curNet = nr.net;
						updateTtlStatusText(curNet);
					}
				});
				if (andRedial) {
					showNotice('配置已保存，正在重新拨号…', 'warn');
					return api.dial('').then(function(dr) {
						if (dr && dr.ok) showNotice('✓ 配置已保存并重拨成功。', 'ok');
						else showNotice('配置已保存，但重拨失败：' + ((dr && dr.error) || '请检查信号'), 'err');
					});
				}
				showNotice('✓ 拨号、TTL/HL 与自愈配置已保存。', 'ok');
			}).finally(function() {
				btnSaveDial.disabled = false;
				btnSaveAndDial.disabled = false;
			});
		}

		btnSaveDial.addEventListener('click', function() { saveDialConfig(false); });
		btnSaveAndDial.addEventListener('click', function() { saveDialConfig(true); });

		var dialCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '拨号参数与断网自愈'),
					E('span', { 'class': 'zf-pill' }, '/etc/config/fm350')
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [btnSaveDial, btnSaveAndDial])
			]),
			E('div', { 'class': 'zf-grid-2' }, [
				E('div', { 'class': 'zf-subcard' }, [
					E('div', { 'class': 'zf-subcard-head' }, [E('strong', {}, 'APN 与 PDP 承载'), apnSubPill]),
					E('div', { 'class': 'zf-subcard-body' }, [
						E('div', { 'class': 'zf-form-grid' }, [
							E('div', { 'class': 'zf-field' }, [E('label', {}, 'APN 模式'), selApnMode]),
							E('div', { 'class': 'zf-field' }, [apnValLabel, apnAutoHint, inpApn]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, 'PDP 类型'), selPdp]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '数据承载 CID (默认 1)'), inpCid]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '鉴权方式'), selAuth]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '用户名'), inpUser]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '密码'), inpPass, clearPassWrap])
						])
					])
				]),
				E('div', { 'class': 'zf-subcard' }, [
					E('div', { 'class': 'zf-subcard-head' }, [E('strong', {}, 'DNS、IPv6 与自愈守护'), E('span', { 'class': 'zf-pill is-ok' }, '5702 免疫')]),
					E('div', { 'class': 'zf-subcard-body' }, [
						E('div', { 'class': 'zf-form-grid' }, [
							E('div', { 'class': 'zf-field' }, [E('label', {}, 'IPv6 模式'), selV6Mode]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '未绑定自愈策略'), selUnbound]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '强制 DNS 1 (IPv4)'), inpDns4A]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '强制 DNS 2 (IPv4)'), inpDns4B]),
							E('div', { 'class': 'zf-field', 'style': 'grid-column:1 / -1' }, [E('label', {}, '断网自愈自定义探针（IPv4/IPv6 逗号分隔）'), inpNetProbes]),
							E('div', { 'class': 'zf-field' }, [E('label', {}, '出口 TTL / IPv6 HL 改写'), selTtlFix]),
							E('div', { 'class': 'zf-field' }, [ttlRightLabel, ttlStatusHint, inpTtlCustom])
						]),
						E('div', { 'class': 'zf-toggle-grid' }, [
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '自动拨号'), api.makeToggle(chkAutoDial)]),
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '开机 5702 重建'), api.makeToggle(chkBootRec)]),
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '启用 IPv6 双栈'), api.makeToggle(chkIpv6)]),
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, 'IPv6 LAN 中继 (无 PD 自动配置)'), api.makeToggle(chkV6Relay)]),
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '强制公共 DNS'), api.makeToggle(chkDnsForce)]),
							E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '断网自愈保活'), api.makeToggle(chkNetGuard)])
						])
					])
				])
			])
		]);

		/* ---- Card 2: Visual 5G/4G Band Lock Matrix with 60s Safe Rollback ---- */
		var parsedLock = api.parseGtactLock(lockRaw);
		var initRat = (parsedLock && ['10', '20', '17', '14', '2'].indexOf(parsedLock.rat) >= 0) ? parsedLock.rat : '17';
		var initPref = (parsedLock && ['6', '3', ''].indexOf(parsedLock.p1) >= 0) ? parsedLock.p1 : '6';
		var selectedBands = {};
		if (parsedLock && parsedLock.isLocked) {
			parsedLock.bands.forEach(function(code) { selectedBands[code] = true; });
		}
		var servingBandName = String(curSig.band || '').trim().toLowerCase();
		var bandChipMap = {};

		var selRat = E('select', { 'class': 'zf-select' }, [
			['10', '10 · 全自动选网 (Automatic)'],
			['20', '20 · 5G + 4G + 3G 三模全开'],
			['17', '17 · 5G NR + 4G LTE 双模'],
			['14', '14 · 仅 5G NR (SA)'],
			['2', '2 · 仅 4G LTE']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': p[0] === initRat ? 'selected' : null }, p[1]);
		}));
		var selPref = E('select', { 'class': 'zf-select' }, [
			['6', 'NR (5G) 优先'],
			['3', 'LTE (4G) 优先'],
			['', '不指定']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': p[0] === initPref ? 'selected' : null }, p[1]);
		}));
		var inpSafeSecs = E('input', { 'class': 'zf-input zf-mono', 'type': 'number', 'min': '0', 'max': '300', 'value': String(cfg.safe_lock_secs != null ? cfg.safe_lock_secs : 60) });
		var lockPairs = Array.isArray(lockRaw)
			? lockRaw
			: (lockRaw && typeof lockRaw === 'object'
				? Object.keys(lockRaw).map(function(k) { return [k, lockRaw[k]]; })
				: []);
		var lockSummaryPill = E('span', {
			'class': 'zf-pill ' + (parsedLock && parsedLock.isLocked ? 'is-warn' : 'is-ok')
		}, parsedLock ? (parsedLock.isLocked ? ('🔒 ' + parsedLock.summary) : parsedLock.summary) : '未读取');
		var persistLockPill = E('span', {
			'class': 'zf-pill ' + (cfg.band_lock ? 'is-brand' : ''),
			'title': cfg.band_lock ? ('开机/重连自动恢复：AT+GTACT=' + cfg.band_lock) : '确认锁频生效后自动持久化，重启不丢失'
		}, cfg.band_lock ? '💾 重启自动恢复' : '未持久化');
		var lockEcho = E('div', { 'class': 'zf-mono', 'style': 'font-size:11.5px;color:var(--zf-muted);word-break:break-all' },
			parsedLock ? ('AT+GTACT: ' + parsedLock.raw) : (lockPairs.map(function(pair) { return pair[0] + ': ' + String(pair[1] || '').replace(/\n/g, ' '); }).join(' | ') || '—'));
		var cmdPreviewEl = E('div', { 'class': 'zf-cmd-preview zf-mono' }, '');

		function buildGtactArgs() {
			var rat = selRat.value;
			var p1 = selPref.value;
			var p2 = '';
			var bands = Object.keys(selectedBands).sort(function(a, b) {
				return Number(a) - Number(b);
			});
			if (rat === '20') {
				p1 = p1 || '6';
				p2 = p1 === '6' ? '3' : '6';
			} else if (rat === '14') {
				p1 = '6';
				if (bands.length > 0) p2 = '6';
			} else if (rat === '2') {
				p1 = '3';
				if (bands.length > 0) p2 = '3';
			} else if (rat === '10') {
				p1 = '';
			}
			var args = bands.length > 0 ? [rat, p1, p2].concat(bands) : (p1 ? [rat, p1] : [rat]);
			return { args: args, bands: bands };
		}

		function syncBandUi() {
			Object.keys(bandChipMap).forEach(function(code) {
				bandChipMap[code].classList.toggle('is-on', !!selectedBands[code]);
			});
			var built = buildGtactArgs();
			var names = built.bands.map(api.bandCodeToName);
			cmdPreviewEl.innerHTML = '';
			cmdPreviewEl.appendChild(E('span', { 'class': 'zf-cmd-lbl' }, '预览指令'));
			cmdPreviewEl.appendChild(E('code', {}, 'AT+GTACT=' + built.args.join(',')));
			cmdPreviewEl.appendChild(E('span', { 'class': 'zf-pill ' + (names.length ? 'is-brand' : '') },
				names.length ? ('已选 ' + names.length + ' 频段：' + names.join(' / ')) : '不限频段'));
		}

		function makeBandMatrix(items) {
			return E('div', { 'class': 'zf-band-grid' }, items.map(function(b) {
				var bName = api.bandCodeToName(b.code).toLowerCase();
				var isServing = !!(servingBandName && bName && servingBandName === bName);
				var cls = 'zf-band-chip zf-mono' + (selectedBands[b.code] ? ' is-on' : '') + (isServing ? ' is-serving' : '');
				var children = isServing
					? [E('span', { 'class': 'zf-serving-dot', 'title': '当前正在驻留此频段' }, ''), b.label]
					: [b.label];
				var el = E('button', { 'type': 'button', 'class': cls, 'title': isServing ? '当前正在驻留此频段' : '' }, children);
				bandChipMap[b.code] = el;
				el.addEventListener('click', function() {
					if (selectedBands[b.code]) {
						delete selectedBands[b.code];
					} else {
						selectedBands[b.code] = true;
					}
					syncBandUi();
				});
				return el;
			}));
		}

		var presetStrip = E('div', { 'class': 'zf-preset-strip' }, [
			E('span', { 'class': 'zf-preset-lbl' }, '快捷预设：')
		].concat(BAND_PRESETS.map(function(pr) {
			return E('button', {
				'type': 'button',
				'class': 'zf-preset-btn',
				'click': function() {
					selectedBands = {};
					pr.bands.forEach(function(code) { selectedBands[code] = true; });
					if (pr.rat) selRat.value = pr.rat;
					if (pr.pref != null) selPref.value = pr.pref;
					syncBandUi();
				}
			}, pr.label);
		})));

		selRat.addEventListener('change', syncBandUi);
		selPref.addEventListener('change', syncBandUi);

		var btnApplyBand = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary zf-btn-sm' }, '🛡️ 应用安全锁频');
		var btnResetBand = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '恢复全频自动 (AT+GTACT=10)');

		btnApplyBand.addEventListener('click', function() {
			var built = buildGtactArgs();
			var args = built.args;
			var secs = Math.max(0, Math.min(300, Number(inpSafeSecs.value || 60)));
			api.confirmModal(
				'确认下发安全锁频',
				'将执行 AT+GTACT=' + args.join(',') + '（会短暂执行 CFUN=0→1 断网重注册）。',
				secs > 0 ? ('已启用 ' + secs + ' 秒安全回滚：若锁频后失联或超时未确认，模组将自动恢复全频自动模式。') : '警告：安全回滚时长已设为 0，锁错频段需手动恢复！',
				'立即下发',
				false
			).then(function(ok) {
				if (!ok) return;
				btnApplyBand.disabled = true;
				api.lockSafe('band', args.join(','), secs).then(function(r) {
					btnApplyBand.disabled = false;
					if (r && r.ok) {
						renderSafeBanner(r.safe_lock);
						showNotice('✓ 锁频命令已下发：AT+GTACT=' + args.join(','), 'ok');
					} else {
						showNotice('锁频失败：' + ((r && r.error) || '未知错误'), 'err');
					}
				});
			});
		});

		btnResetBand.addEventListener('click', function() {
			api.lockSafe('band', '10', 0).then(function(r) {
				if (r && r.ok) {
					renderSafeBanner(r.safe_lock);
					showNotice('✓ 已恢复模组全频段自动选网 (AT+GTACT=10)。', 'ok');
				} else {
					showNotice('恢复失败：' + ((r && r.error) || '未知错误'), 'err');
				}
			});
		});

		/* ---- Card 3: Cell Lock (PCI/ARFCN) & Traffic Quota ---- */
		var inpCellRat = E('select', { 'class': 'zf-select' }, [
			['11', '5G NR (11)'], ['7', '4G LTE (7)']
		].map(function(p) { return E('option', { 'value': p[0] }, p[1]); }));
		var inpCellArfcn = E('input', { 'class': 'zf-input zf-mono', 'placeholder': '如 428910 / 627264', 'value': curSig.arfcn || '' });
		var inpCellPci = E('input', { 'class': 'zf-input zf-mono', 'placeholder': '如 812', 'value': curSig.pci || '' });
		var btnLockCell = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary zf-btn-sm' }, '🛡️ 安全锁小区');
		var btnUnlockCell = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '解除小区锁定');

		btnLockCell.addEventListener('click', function() {
			var arfcn = inpCellArfcn.value.trim();
			var pci = inpCellPci.value.trim();
			if (!arfcn || !pci) {
				showNotice('请填写 ARFCN 频点与 PCI 物理小区号。', 'warn');
				return;
			}
			var args = ['1', inpCellRat.value, '0', arfcn, pci].join(',');
			var secs = Math.max(0, Math.min(300, Number(inpSafeSecs.value || 60)));
			api.lockSafe('cell', args, secs).then(function(r) {
				if (r && r.ok) {
					renderSafeBanner(r.safe_lock);
					showNotice('✓ 锁小区指令已下发（' + args + '）。', 'ok');
				} else {
					showNotice('锁小区失败：' + ((r && r.error) || '未知错误'), 'err');
				}
			});
		});

		btnUnlockCell.addEventListener('click', function() {
			api.lockSafe('cell', '0', 0).then(function(r) {
				if (r && r.ok) {
					renderSafeBanner(r.safe_lock);
					showNotice('✓ 已解除小区锁定 (AT+EMMCHLCK=0)。', 'ok');
				} else {
					showNotice('解锁失败：' + ((r && r.error) || '未知错误'), 'err');
				}
			});
		});

		var inpBillDay = E('input', { 'class': 'zf-input zf-mono', 'type': 'number', 'min': '1', 'max': '31', 'value': String(cfg.billing_day || 1) });
		var inpQuotaGb = E('input', { 'class': 'zf-input zf-mono', 'type': 'number', 'min': '0', 'max': '100000', 'value': String(cfg.quota_gb || 0) });
		var trSummary = E('div', { 'class': 'zf-kv-list' }, [
			E('div', { 'class': 'zf-kv' }, [E('span', { 'class': 'zf-kv-k' }, '今日下行 / 上行'), E('span', { 'class': 'zf-kv-v zf-mono' }, api.fmtBytes(tr.today_rx) + ' / ' + api.fmtBytes(tr.today_tx))]),
			E('div', { 'class': 'zf-kv' }, [E('span', { 'class': 'zf-kv-k' }, '本账期累计'), E('span', { 'class': 'zf-kv-v zf-mono' }, api.fmtBytes(tr.month_bytes) + ' (' + (tr.cycle_key || '—') + ')')])
		]);
		var btnSaveBill = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary zf-btn-sm' }, '保存账单设置');
		var btnResetTraffic = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-danger zf-btn-sm' }, '清零流量计数');

		btnSaveBill.addEventListener('click', function() {
			api.setBatch([
				['billing_day', inpBillDay.value.trim() || '1'],
				['quota_gb', inpQuotaGb.value.trim() || '0'],
				['safe_lock_secs', inpSafeSecs.value.trim() || '60']
			]).then(function(r) {
				if (r && r.ok) showNotice('✓ 账单与安全锁频超时配置已保存。', 'ok');
				else showNotice('保存失败：' + ((r && r.error) || '未知错误'), 'err');
			});
		});

		btnResetTraffic.addEventListener('click', function() {
			api.confirmModal('确认清零流量统计', '将重置今日与本账期的持久化流量统计（不影响运营商实际账单）。', '', '确认清零', true)
				.then(function(ok) {
					if (!ok) return;
					api.trafficReset().then(function() { showNotice('✓ 已清零蜂窝流量统计。', 'ok'); });
				});
		});

		var bandCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '可视化 5G / 4G 安全锁频矩阵'),
					lockSummaryPill,
					persistLockPill
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [btnResetBand, btnApplyBand])
			]),
			presetStrip,
			E('div', { 'class': 'zf-form-grid', 'style': 'margin-bottom:12px' }, [
				E('div', { 'class': 'zf-field' }, [E('label', {}, '目标网络制式 (<rat>)'), selRat]),
				E('div', { 'class': 'zf-field' }, [E('label', {}, '优先制式 (<PreferredAct>)'), selPref]),
				E('div', { 'class': 'zf-field' }, [E('label', {}, '安全回滚倒计时（秒，0=关闭）'), inpSafeSecs]),
				E('div', { 'class': 'zf-field' }, [E('label', {}, '当前模组回读状态'), lockEcho])
			]),
			E('div', { 'class': 'zf-grid-2' }, [
				E('div', { 'class': 'zf-subcard' }, [
					E('div', { 'class': 'zf-subcard-head' }, [E('strong', {}, '5G NR 频段（多选，绿点=当前驻留）'), E('span', { 'class': 'zf-pill is-brand' }, 'SA/NSA')]),
					E('div', { 'class': 'zf-subcard-body' }, [makeBandMatrix(NR_BANDS)])
				]),
				E('div', { 'class': 'zf-subcard' }, [
					E('div', { 'class': 'zf-subcard-head' }, [E('strong', {}, '4G LTE 频段（多选，留空=不锁频）'), E('span', { 'class': 'zf-pill' }, 'E-UTRA')]),
					E('div', { 'class': 'zf-subcard-body' }, [makeBandMatrix(LTE_BANDS)])
				])
			]),
			cmdPreviewEl
		]);
		syncBandUi();

		var lowerGrid = E('div', { 'class': 'zf-grid-2' }, [
			E('div', { 'class': 'zf-card' }, [
				E('div', { 'class': 'zf-card-head' }, [
					E('h3', { 'class': 'zf-card-title' }, '物理小区锁定 (PCI / ARFCN)'),
					E('div', { 'style': 'display:flex;gap:6px' }, [btnUnlockCell, btnLockCell])
				]),
				E('div', { 'class': 'zf-form-grid' }, [
					E('div', { 'class': 'zf-field' }, [E('label', {}, '小区制式'), inpCellRat]),
					E('div', { 'class': 'zf-field' }, [E('label', {}, 'ARFCN 频点'), inpCellArfcn]),
					E('div', { 'class': 'zf-field' }, [E('label', {}, 'PCI 物理小区 ID'), inpCellPci])
				])
			]),
			E('div', { 'class': 'zf-card' }, [
				E('div', { 'class': 'zf-card-head' }, [
					E('h3', { 'class': 'zf-card-title' }, '蜂窝流量账单与配额'),
					E('div', { 'style': 'display:flex;gap:6px' }, [btnResetTraffic, btnSaveBill])
				]),
				E('div', { 'class': 'zf-form-grid', 'style': 'margin-bottom:10px' }, [
					E('div', { 'class': 'zf-field' }, [E('label', {}, '每月结算日 (1-31)'), inpBillDay]),
					E('div', { 'class': 'zf-field' }, [E('label', {}, '月流量预警配额 (GB, 0=不限)'), inpQuotaGb])
				]),
				trSummary
			])
		]);

		/* ---- Card 4: Multi-Egress Failover & USB Smartphone Tethering ---- */
		var mwCfg = mwData.config || { usbnic_enable: true, failover_enable: false, primary_order: 'wan,fm350,zwrt_usbwan', probe_host: '223.5.5.5', probe_host2: '119.29.29.29' };
		var usbInfo = mwData.usbnic || {};
		var foObj = null;
		try {
			if (mwData.failover_raw) foObj = JSON.parse(mwData.failover_raw);
		} catch (e) {}

		var chkUsbNic = E('input', { 'type': 'checkbox', 'checked': mwCfg.usbnic_enable !== false ? 'checked' : null });
		var chkFailover = E('input', { 'type': 'checkbox', 'checked': mwCfg.failover_enable ? 'checked' : null });
		var selOrder = E('select', { 'class': 'zf-select' }, [
			['wan,fm350,zwrt_usbwan', '有线 WAN 优先 → 5G 备援 → USB 手机应急'],
			['fm350,wan,zwrt_usbwan', '5G 模组优先 → 有线 WAN 备援 → USB 手机应急'],
			['zwrt_usbwan,fm350,wan', 'USB 手机优先 → 5G 备援 → 有线 WAN']
		].map(function(p) {
			return E('option', { 'value': p[0], 'selected': p[0] === mwCfg.primary_order ? 'selected' : null }, p[1]);
		}));
		var inpProbe1 = E('input', { 'class': 'zf-input zf-mono', 'type': 'text', 'value': mwCfg.probe_host || '223.5.5.5', 'placeholder': '223.5.5.5' });
		var inpProbe2 = E('input', { 'class': 'zf-input zf-mono', 'type': 'text', 'value': mwCfg.probe_host2 || '119.29.29.29', 'placeholder': '119.29.29.29' });
		var btnSaveMw = E('button', {
			'type': 'button',
			'class': 'zf-btn zf-btn-primary',
			'click': function() {
				btnSaveMw.disabled = true;
				api.multiwanSet({
					usbnic_enable: chkUsbNic.checked,
					failover_enable: chkFailover.checked,
					primary_order: selOrder.value,
					probe_host: inpProbe1.value.trim() || '223.5.5.5',
					probe_host2: inpProbe2.value.trim() || '119.29.29.29'
				}).then(function(r) {
					btnSaveMw.disabled = false;
					if (r && r.ok) showNotice('✓ 多出口主备与 USB 共享策略已保存并生效。', 'ok');
					else showNotice('保存失败：' + ((r && r.error) || '请检查参数'), 'err');
				});
			}
		}, '保存多出口策略');

		var mwStatusPills = [
			E('span', { 'class': 'zf-pill ' + (usbInfo.active_dev ? 'is-ok' : '') },
				usbInfo.active_dev ? ('📱 USB 共享已接入 (' + usbInfo.active_dev + ')') : '📱 未接入 USB 手机共享')
		];
		if (foObj && foObj.active_egress) {
			mwStatusPills.push(E('span', { 'class': 'zf-pill is-brand' }, '当前主出口：' + foObj.active_egress));
		}

		var mwEgressTable = null;
		if (foObj && Array.isArray(foObj.egresses) && foObj.egresses.length > 0) {
			mwEgressTable = E('div', { 'style': 'overflow-x:auto;margin-bottom:12px' }, [
				E('table', { 'class': 'zf-table' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', {}, '出口接口'),
						E('th', {}, '三层设备'),
						E('th', {}, '在线'),
						E('th', {}, '健康态 (防抖)'),
						E('th', {}, 'Metric')
					])]),
					E('tbody', {}, foObj.egresses.map(function(eg) {
						var isActive = foObj.active_egress && foObj.active_egress === eg.iface;
						var streak = eg.fail_streak > 0 ? (' · 连续失败 ' + eg.fail_streak)
							: (eg.ok_streak > 0 ? (' · 连续正常 ' + eg.ok_streak) : '');
						return E('tr', {}, [
							E('td', { 'class': 'zf-mono' }, (isActive ? '★ ' : '') + (eg.iface || '—')),
							E('td', { 'class': 'zf-mono' }, eg.dev || '—'),
							E('td', {}, [E('span', { 'class': 'zf-pill ' + (eg.up ? 'is-ok' : '') }, eg.up ? 'UP' : 'DOWN')]),
							E('td', {}, [E('span', { 'class': 'zf-pill ' + (eg.healthy ? 'is-ok' : 'is-err') }, (eg.healthy ? '健康' : '异常') + streak)]),
							E('td', { 'class': 'zf-mono' }, String(eg.metric != null ? eg.metric : '—'))
						]);
					}))
				])
			]);
		}

		var multiwanCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '多出口自动主备 & USB 手机共享'),
					E('span', { 'class': 'zf-pill is-ok' }, '零常驻进程')
				]),
				btnSaveMw
			]),
			E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px' }, mwStatusPills),
			mwEgressTable,
			E('div', { 'class': 'zf-form-grid' }, [
				E('div', { 'class': 'zf-field' }, [E('label', {}, '出口优先级顺序'), selOrder]),
				E('div', { 'class': 'zf-field' }, [E('label', {}, '主连通性探测 IP'), inpProbe1]),
				E('div', { 'class': 'zf-field' }, [E('label', {}, '备用探测 IP'), inpProbe2])
			]),
			E('div', { 'class': 'zf-toggle-grid', 'style': 'margin-top:10px' }, [
				E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, 'USB 手机共享即插即用（热插拔自动建口与清理）'), api.makeToggle(chkUsbNic)]),
				E('div', { 'class': 'zf-toggle-item' }, [E('span', {}, '启用多出口自动主备切换（WAN ↔ 5G ↔ USB）'), api.makeToggle(chkFailover)])
			])
		].filter(Boolean));

		renderSafeBanner(safeSt);
		poll.add(function() {
			if (safeSt && safeSt.pending) {
				return api.lockSafeStatus().then(function(r) {
					if (r && r.ok) renderSafeBanner(r.safe_lock);
				});
			}
		}, 2);

		return E('div', { 'class': 'zf-page' }, [
			notice,
			safeBanner,
			dialCard,
			multiwanCard,
			bandCard,
			lowerGrid
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
