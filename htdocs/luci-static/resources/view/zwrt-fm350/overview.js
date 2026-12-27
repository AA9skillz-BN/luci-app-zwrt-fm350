'use strict';
'require view';
'require poll';
'require zwrt-fm350.api as api';
'require zwrt-fm350.oscilloscope as oscilloscope';

var FM350_CACHE_KEY = 'zwrt_fm350_overview_v1';
var FM350_CACHE_TTL_MS = 180000;

function readOverviewCache() {
	if (typeof sessionStorage === 'undefined')
		return null;
	try {
		var raw = sessionStorage.getItem(FM350_CACHE_KEY);
		if (!raw) return null;
		var obj = JSON.parse(raw);
		if (!obj || !obj.ts || (Date.now() - obj.ts) > FM350_CACHE_TTL_MS)
			return null;
		if (!obj.st || !obj.st.ok || !obj.st.status)
			return null;
		return obj;
	} catch (e) {
		return null;
	}
}

function writeOverviewCache(stEnv, hEnv, nEnv, tEnv) {
	if (typeof sessionStorage === 'undefined')
		return;
	if (!stEnv || !stEnv.ok || !stEnv.status)
		return;
	try {
		sessionStorage.setItem(FM350_CACHE_KEY, JSON.stringify({
			ts: Date.now(),
			st: stEnv,
			h: hEnv || null,
			n: nEnv || null,
			t: tEnv || null
		}));
	} catch (e) {}
}

return view.extend({
	load: function() {
		var cached = readOverviewCache();
		if (cached) {
			return Promise.resolve([cached.st, cached.h || {}, cached.n || {}, cached.t || {}, true]);
		}
		return Promise.all([
			api.status(false),
			api.rfHistory(),
			api.net(),
			api.traffic()
		]).then(function(res) {
			writeOverviewCache(res[0], res[1], res[2], res[3]);
			return [res[0], res[1], res[2], res[3], false];
		});
	},

	render: function(loaded) {
		api.loadCss();

		var huntMode = false;
		var showSecrets = false;
		var showAllTemp = false;
		var huntTimer = null;
		var inFlight = false;
		var pageEl = null;

		var statusEnv = loaded[0] || {};
		var histEnv = loaded[1] || {};
		var netEnv = loaded[2] || {};
		var trEnv = loaded[3] || {};
		var fromCache = loaded[4] === true;

		var errBanner = E('div', { 'class': 'zf-banner is-err', 'style': 'display:none' }, '');
		var safeBanner = E('div', { 'class': 'zf-banner is-warn', 'style': 'display:none' }, '');
		var rfDiagBanner = E('div', { 'class': 'zf-banner is-warn zf-diag-banner', 'style': 'display:none' }, '');

		/* ---- Hero Banner ---- */
		var sigBars = [1, 2, 3, 4, 5].map(function(i) {
			return E('span', { 'class': 'zf-sig-bar b' + i }, '');
		});
		var sigOrb = E('div', { 'class': 'zf-sig-orb' }, sigBars);
		var heroTitle = E('h2', { 'class': 'zf-hero-title' }, 'ZWRT 5G 模组中心');
		var pillRat = E('span', { 'class': 'zf-pill is-brand' }, '—');
		var pillOnline = E('span', { 'class': 'zf-pill' }, '检测中');
		var pillLock = E('a', {
			'class': 'zf-pill zf-lock-pill',
			'href': L.url('admin/modem/fm350/dial'),
			'title': '点击前往锁频与拨号设置'
		}, '选频读取中');
		var heroSub = E('div', { 'class': 'zf-hero-sub' }, '');

		var btnHunt = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '🎯 寻星模式 (2s)');
		var btnDial = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary zf-btn-sm' }, '重拨连接');
		var btnHangup = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-danger zf-btn-sm' }, '断开');

		var heroCard = E('div', { 'class': 'zf-card zf-hero' }, [
			E('div', { 'class': 'zf-hero-left' }, [
				sigOrb,
				E('div', { 'style': 'min-width:0' }, [
					E('div', { 'class': 'zf-hero-title-row' }, [heroTitle, pillRat, pillOnline, pillLock]),
					heroSub
				])
			]),
			E('div', { 'class': 'zf-actions' }, [btnHunt, btnDial, btnHangup])
		]);

		/* ---- 4 KPI Cards ---- */
		function makeKpi(label) {
			var badge = E('span', { 'class': 'zf-pill' }, '—');
			var val = E('div', { 'class': 'zf-kpi-val zf-mono' }, '—');
			var sub = E('div', { 'class': 'zf-kpi-sub' }, '');
			var barFill = E('div', { 'class': 'zf-bar-fill', 'style': 'width:0%' }, '');
			var el = E('div', { 'class': 'zf-kpi' }, [
				E('div', { 'class': 'zf-kpi-lbl' }, [E('span', {}, label), badge]),
				val,
				E('div', { 'class': 'zf-bar-track' }, [barFill]),
				sub
			]);
			return { el: el, badge: badge, val: val, sub: sub, barFill: barFill };
		}

		var kRsrp = makeKpi('信号强度 (RSRP)');
		var kSinr = makeKpi('信噪比 (SINR / RSRQ)');
		var kTemp = makeKpi('模组峰值温度');
		var kTraffic = makeKpi('蜂窝流量与速率');
		var kpiGrid = E('div', { 'class': 'zf-kpi-grid' }, [kRsrp.el, kSinr.el, kTemp.el, kTraffic.el]);

		/* ---- Real-time RF Oscilloscope Card ---- */
		var scopeTip = E('div', { 'class': 'zf-scope-tip' }, '');
		var scopeWrap = E('div', { 'class': 'zf-scope-wrap' }, [scopeTip]);
		var scopePill = E('span', { 'class': 'zf-pill' }, '常规 10s 刷新');
		var scopeCtrl = oscilloscope.create(scopeWrap, scopeTip);

		var scopeCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '实时射频与温升示波器'),
					scopePill
				]),
				E('div', { 'class': 'zf-legend' }, [
					E('span', { 'class': 'zf-legend-item' }, [E('span', { 'class': 'zf-dot', 'style': 'background:#3b82f6' }), 'RSRP (dBm)']),
					E('span', { 'class': 'zf-legend-item' }, [E('span', { 'class': 'zf-dot', 'style': 'background:#10b981' }), 'SINR (dB)']),
					E('span', { 'class': 'zf-legend-item' }, [E('span', { 'class': 'zf-dot', 'style': 'background:#f59e0b' }), '峰值温度 (°C)'])
				])
			]),
			scopeWrap
		]);

		/* ---- Bottom 2-Column Structured Cards: CA/Neighbors & 22-Sensor Thermal + Identity ---- */
		var caWrap = E('div', { 'style': 'display:flex;flex-direction:column;gap:10px' }, '');
		var neighWrap = E('div', {}, '');
		var caCountPill = E('span', { 'class': 'zf-pill' }, 'PCC');

		var rfCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '载波聚合 (CA) 与小区详情'),
					caCountPill
				]),
				E('span', { 'class': 'zf-pill' }, '3GPP / GTCAINFO')
			]),
			caWrap,
			neighWrap
		]);

		var tempGrid = E('div', { 'class': 'zf-temp-grid' }, '');
		var btnToggleTemp = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '展开全部 22 路');
		var btnToggleSecret = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '👁 显示敏感串号');
		var infoKv = E('div', { 'class': 'zf-kv-list' }, '');
		var fanPill = E('span', { 'class': 'zf-pill is-ok' }, '已导出至风扇温控');

		var hwCard = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '模组多点温感与硬件信息'),
					fanPill
				]),
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' }, [btnToggleTemp, btnToggleSecret])
			]),
			tempGrid,
			E('div', { 'class': 'zf-subcard', 'style': 'margin-top:12px' }, [
				E('div', { 'class': 'zf-subcard-head' }, [
					E('strong', {}, '模组身份与数据承载'),
					E('span', { 'class': 'zf-pill' }, '只读')
				]),
				E('div', { 'class': 'zf-subcard-body' }, [infoKv])
			])
		]);

		var detailGrid = E('div', { 'class': 'zf-grid-2' }, [rfCard, hwCard]);

		/* ---- Render Helpers ---- */
		var lastStatus = null;
		var lastNet = null;
		var lastTraffic = null;
		var lastSafe = null;
		var lastLockInfo = null;

		function renderLockPill(info) {
			if (!info) {
				pillLock.className = 'zf-pill zf-lock-pill';
				pillLock.textContent = '自动选频';
				return;
			}
			if (info.isLocked) {
				pillLock.className = 'zf-pill is-warn zf-lock-pill';
				pillLock.textContent = '🔒 ' + info.bandNames.join('/');
				pillLock.title = '当前已锁频：' + info.summary + '（点击修改或恢复全频）';
			} else {
				pillLock.className = 'zf-pill is-ok zf-lock-pill';
				pillLock.textContent = info.ratLabel + ' · 全频';
				pillLock.title = '当前选网模式：' + info.summary + '（点击调整）';
			}
		}

		function renderSafeBanner(sl) {
			if (!sl || !sl.pending) {
				safeBanner.style.display = 'none';
				return;
			}
			safeBanner.innerHTML = '';
			safeBanner.style.display = 'flex';
			safeBanner.appendChild(E('span', {},
				'⚠️ 安全锁频护栏生效中（' + sl.target + '）：将在 ' + sl.remaining_secs + ' 秒后自动回滚，若网络正常请点击确认。'));
			safeBanner.appendChild(E('div', { 'style': 'display:flex;gap:8px' }, [
				E('button', {
					'type': 'button',
					'class': 'zf-btn zf-btn-ok zf-btn-sm',
					'click': function() {
						api.lockConfirm().then(function(r) {
							renderSafeBanner(r && r.safe_lock);
						});
					}
				}, '确认生效'),
				E('button', {
					'type': 'button',
					'class': 'zf-btn zf-btn-danger zf-btn-sm',
					'click': function() {
						api.lockRollback().then(function(r) {
							renderSafeBanner(r && r.safe_lock);
						});
					}
				}, '立即回滚')
			]));
		}

		function renderAll() {
			var st = lastStatus;
			var net = lastNet || {};
			var tr = lastTraffic || {};

			if (!st) {
				return;
			}

			var sig = st.signal || {};
			var info = st.info || {};
			var pdp = st.pdp || {};
			var temp = st.temperature || {};

			/* Hero */
			var opName = sig.operator_name || sig.operator || '未注网';
			heroTitle.textContent = opName + ' · ' + (info.model || 'FM350-GL');
			pillRat.textContent = [sig.rat || '未知制式', sig.band, sig.bandwidth].filter(Boolean).join(' · ');

			var online = !!(pdp.active && (pdp.ipv4 || pdp.ipv6 || (net.ipv4 && net.ipv4.length)));
			pillOnline.className = 'zf-pill ' + (online ? 'is-ok' : 'is-err');
			pillOnline.textContent = online ? '已联网' : (st.at_ready ? '未拨号' : 'AT 离线');

			var lvl = Number(sig.overall_level || 0);
			sigOrb.className = 'zf-sig-orb' + (lvl <= 1 ? ' is-err' : (lvl <= 2 ? ' is-warn' : ''));
			sigBars.forEach(function(b, idx) {
				b.classList.toggle('is-on', idx < lvl);
			});

			heroSub.innerHTML = '';
			heroSub.appendChild(E('span', { 'class': 'zf-chip zf-mono' }, 'IPv4: ' + (pdp.ipv4 || (net.ipv4 && net.ipv4[0]) || '—')));
			if (pdp.ipv6 || (net.ipv6 && net.ipv6[0])) {
				heroSub.appendChild(E('span', { 'class': 'zf-chip zf-mono' }, 'IPv6: ' + (pdp.ipv6 || net.ipv6[0])));
			}
			heroSub.appendChild(E('span', { 'class': 'zf-chip zf-mono' }, 'AT: ' + (st.at_port || '—')));
			if (info.firmware) {
				heroSub.appendChild(E('span', { 'class': 'zf-chip zf-mono' }, 'FW: ' + info.firmware));
			}

			/* Smart RF Diagnostic Banner */
			var sinrVal = sig.sinr != null ? Number(sig.sinr) : null;
			var rsrpVal = sig.rsrp != null ? Number(sig.rsrp) : null;
			if (sinrVal != null && sinrVal < 5) {
				rfDiagBanner.innerHTML = '';
				rfDiagBanner.className = 'zf-banner is-err zf-diag-banner';
				rfDiagBanner.style.display = 'flex';
				rfDiagBanner.appendChild(E('span', {},
					'⚠️ 射频干扰告警：当前 ' + (sig.band || '频段') + ' 信噪比仅 ' + sinrVal + ' dB（< 5 dB），易出现高延迟或公网假死断流；建议避开该频段或微调天线位置。'));
				rfDiagBanner.appendChild(E('a', {
					'class': 'zf-btn zf-btn-sm zf-btn-primary',
					'href': L.url('admin/modem/fm350/dial')
				}, '前往锁频优化 →'));
			} else if (rsrpVal != null && rsrpVal < -112) {
				rfDiagBanner.innerHTML = '';
				rfDiagBanner.className = 'zf-banner is-warn zf-diag-banner';
				rfDiagBanner.style.display = 'flex';
				rfDiagBanner.appendChild(E('span', {},
					'⚠️ 弱覆盖提示：当前 ' + (sig.band || '频段') + ' 信号强度 ' + rsrpVal + ' dBm，建议调整摆放位置或切换信号更稳的频段。'));
				rfDiagBanner.appendChild(E('a', {
					'class': 'zf-btn zf-btn-sm',
					'href': L.url('admin/modem/fm350/dial')
				}, '锁频设置 →'));
			} else {
				rfDiagBanner.style.display = 'none';
			}

			/* KPIs */
			var rsrp = sig.rsrp;
			kRsrp.val.textContent = rsrp != null ? (rsrp + ' dBm') : '—';
			kRsrp.badge.className = 'zf-pill ' + (sig.overall >= 70 ? 'is-ok' : (sig.overall >= 45 ? 'is-brand' : 'is-warn'));
			kRsrp.badge.textContent = sig.overall != null ? (sig.overall_grade + ' ' + sig.overall) : '—';
			var rsrpPct = rsrp != null ? Math.max(0, Math.min(100, Math.round((rsrp + 130) * 100 / 70))) : 0;
			kRsrp.barFill.style.width = rsrpPct + '%';
			kRsrp.barFill.className = 'zf-bar-fill ' + (rsrp == null ? '' : (rsrp >= -85 ? 'is-ok' : (rsrp >= -105 ? '' : (rsrp >= -112 ? 'is-warn' : 'is-err'))));
			kRsrp.sub.textContent = 'PCI ' + (sig.pci || '—') + ' · ARFCN ' + (sig.arfcn || '—');

			kSinr.val.textContent = sig.sinr != null ? (sig.sinr + ' dB') : '—';
			var sinrCls = sinrVal == null ? 'is-warn' : (sinrVal >= 13 ? 'is-ok' : (sinrVal >= 5 ? 'is-brand' : 'is-err'));
			kSinr.badge.className = 'zf-pill ' + (sinrVal != null && sinrVal < 5 ? 'is-err' : (sig.rsrq_grade === '优' || sig.rsrq_grade === '良' ? 'is-ok' : 'is-warn'));
			kSinr.badge.textContent = 'RSRQ ' + (sig.rsrq != null ? (sig.rsrq + ' dB') : '—');
			var sinrPct = sig.sinr != null ? Math.max(0, Math.min(100, Math.round((sig.sinr + 10) * 100 / 40))) : 0;
			kSinr.barFill.style.width = sinrPct + '%';
			kSinr.barFill.className = 'zf-bar-fill ' + (sinrCls === 'is-brand' ? '' : sinrCls);
			kSinr.sub.textContent = (sinrVal != null && sinrVal < 5 ? '⚠️ 强干扰 · ' : '') + (sig.reg_state || sig.source || '—');

			var tPeak = temp.peak != null ? temp.peak : temp.modem;
			kTemp.val.textContent = tPeak != null ? (tPeak.toFixed(1) + ' °C') : '—';
			kTemp.badge.className = 'zf-pill ' + (tPeak >= 65 ? 'is-err' : (tPeak >= 52 ? 'is-warn' : 'is-ok'));
			kTemp.badge.textContent = tPeak >= 65 ? '高温警戒' : (tPeak >= 52 ? '温热' : '凉爽');
			var tPct = tPeak != null ? Math.max(5, Math.min(100, Math.round((tPeak - 20) * 100 / 65))) : 0;
			kTemp.barFill.style.width = tPct + '%';
			kTemp.barFill.className = 'zf-bar-fill ' + (tPeak >= 65 ? 'is-err' : (tPeak >= 52 ? 'is-warn' : 'is-ok'));
			kTemp.sub.textContent = '5G 基带 ' + (temp.modem != null ? temp.modem + '°C' : '—') +
				' · SoC ' + (temp.soc_max != null ? temp.soc_max + '°C' : '—');

			kTraffic.val.textContent = api.fmtBytes(tr.month_bytes || 0);
			kTraffic.badge.className = 'zf-pill ' + (tr.quota_warn ? 'is-warn' : 'is-brand');
			kTraffic.badge.textContent = tr.quota_gb > 0 ? (tr.quota_pct + '% / ' + tr.quota_gb + 'GB') : ('今日 ' + api.fmtBytes(tr.today_bytes || 0));
			kTraffic.barFill.style.width = tr.quota_gb > 0 ? Math.min(100, tr.quota_pct) + '%' : '35%';
			kTraffic.barFill.className = 'zf-bar-fill ' + (tr.quota_warn ? 'is-warn' : '');
			kTraffic.sub.textContent = '↓ ' + api.fmtBps(tr.rx_bps || 0) + '  ↑ ' + api.fmtBps(tr.tx_bps || 0);

			/* CA Carriers & Neighbors */
			var carriers = Array.isArray(sig.ca_carriers) ? sig.ca_carriers : [];
			var totalBwMhz = carriers.reduce(function(acc, c) {
				var m = parseFloat(String((c && c.bandwidth) || '').replace(/[^\d.]/g, '')) || 0;
				return acc + m;
			}, 0);
			caCountPill.className = 'zf-pill ' + (carriers.length > 1 ? 'is-ok' : '');
			caCountPill.textContent = carriers.length > 1
				? (carriers.length + ' 载波聚合' + (totalBwMhz > 0 ? (' · ' + Math.round(totalBwMhz) + ' MHz') : ''))
				: '单载波 (PCC)';
			caWrap.innerHTML = '';
			if (!carriers.length) {
				caWrap.appendChild(E('div', { 'class': 'zf-banner' }, '暂未读取到载波信息'));
			} else {
				carriers.forEach(function(c) {
					var isPcc = String(c.role || '').indexOf('PCC') === 0;
					var bwNum = parseFloat(String(c.bandwidth || '').replace(/[^\d.]/g, '')) || 0;
					var bwPct = bwNum > 0 ? Math.max(12, Math.min(100, Math.round(bwNum))) : 0;
					var cSinr = c.sinr != null ? Number(c.sinr) : null;
					var sinrTagCls = cSinr == null ? '' : (cSinr >= 13 ? ' is-ok' : (cSinr < 5 ? ' is-err' : ''));
					var stateBadge = null;
					if (!isPcc && c.state) {
						stateBadge = E('span', {
							'class': 'zf-pill ' + (c.state === 'activated' ? 'is-ok' : 'is-warn')
						}, c.state === 'activated' ? '已激活' : (c.state === 'deactivated' ? '待机' : c.state));
					}
					var ulBadge = (!isPcc && c.ul_ca)
						? E('span', { 'class': 'zf-pill is-brand' }, 'UL CA')
						: null;
					caWrap.appendChild(E('div', { 'class': 'zf-subcard ' + (isPcc ? 'is-accent' : '') }, [
						E('div', { 'class': 'zf-subcard-head' }, [
							E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
								E('span', { 'class': 'zf-pill ' + (isPcc ? 'is-brand' : 'is-ok') }, c.role || 'PCC'),
								E('strong', {}, [c.rat, c.band, c.bandwidth].filter(Boolean).join(' · ') || '—'),
								stateBadge,
								ulBadge
							].filter(Boolean)),
							E('span', { 'class': 'zf-mono', 'style': 'font-size:12px;font-weight:700' },
								c.rsrp != null ? (c.rsrp + ' dBm') : '—')
						]),
						E('div', { 'class': 'zf-subcard-body' }, [
							bwPct > 0 ? E('div', { 'class': 'zf-bw-row' }, [
								E('span', { 'class': 'zf-bw-lbl zf-mono' }, '频谱带宽 ' + c.bandwidth),
								E('div', { 'class': 'zf-bar-track', 'style': 'flex:1' }, [
									E('div', { 'class': 'zf-bar-fill ' + (isPcc ? '' : 'is-ok'), 'style': 'width:' + bwPct + '%' }, '')
								])
							]) : null,
							E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, [
								E('span', { 'class': 'zf-chip zf-mono' }, 'PCI: ' + (c.pci || '—')),
								E('span', { 'class': 'zf-chip zf-mono' }, 'ARFCN: ' + (c.arfcn || '—')),
								c.sinr != null ? E('span', { 'class': 'zf-chip zf-mono' + sinrTagCls }, 'SINR: ' + c.sinr + ' dB') : null,
								c.rsrq != null ? E('span', { 'class': 'zf-chip zf-mono' }, 'RSRQ: ' + c.rsrq + ' dB') : null,
								c.dl_mimo ? E('span', { 'class': 'zf-chip zf-mono' }, 'MIMO: ' + c.dl_mimo + ' 层') : null
							].filter(Boolean))
						].filter(Boolean))
					]));
				});
			}

			var neighbors = Array.isArray(sig.neighbors) ? sig.neighbors.slice() : [];
			neighWrap.innerHTML = '';
			if (neighbors.length > 0) {
				neighbors.sort(function(a, b) {
					var ra = (a.rsrp != null) ? Number(a.rsrp) : -999;
					var rb = (b.rsrp != null) ? Number(b.rsrp) : -999;
					if (ra !== rb) return rb - ra;
					var qa = (a.rsrq != null) ? Number(a.rsrq) : -999;
					var qb = (b.rsrq != null) ? Number(b.rsrq) : -999;
					return qb - qa;
				});
				var servRsrp = (sig.rsrp != null) ? Number(sig.rsrp) : null;
				var rows = neighbors.slice(0, 8).map(function(n) {
					var nr = (n.rsrp != null) ? Number(n.rsrp) : null;
					var nq = (n.rsrq != null) ? Number(n.rsrq) : null;
					var nPct = nr != null
						? Math.max(6, Math.min(100, Math.round((nr + 130) * 100 / 70)))
						: (nq != null ? Math.max(6, Math.min(100, Math.round((nq + 25) * 100 / 22))) : 0);
					var nCls = nr != null
						? (nr >= -85 ? 'is-ok' : (nr >= -100 ? '' : (nr >= -112 ? 'is-warn' : 'is-err')))
						: (nq != null ? (nq >= -12 ? 'is-ok' : (nq >= -16 ? '' : 'is-warn')) : '');
					var delta = (nr != null && servRsrp != null && nr > servRsrp) ? (' +' + (nr - servRsrp) + 'dB') : '';
					var valTxt = nr != null ? (nr + ' dBm' + delta) : (nq != null ? ('RSRQ ' + nq + ' dB') : '—');
					var rsrpCell = E('td', { 'class': 'zf-mono' }, [
						E('div', { 'class': 'zf-neigh-bar-wrap' }, [
							E('span', { 'class': 'zf-neigh-val' }, valTxt),
							E('div', { 'class': 'zf-bar-track zf-neigh-track' }, [
								E('div', { 'class': 'zf-bar-fill ' + nCls, 'style': 'width:' + nPct + '%' }, '')
							])
						])
					]);
					var canLock = !!(n.arfcn && n.pci);
					var lockBtn = canLock ? E('button', {
						'type': 'button',
						'class': 'zf-btn zf-btn-xs',
						'title': '使用 60s 安全回滚锁定此小区',
						'click': function() {
							var ratCode = /4g|lte/i.test(String(n.rat || '')) ? '7' : '11';
							var argsStr = ['1', ratCode, '0', String(n.arfcn), String(n.pci)].join(',');
							api.confirmModal(
								'一键安全锁小区',
								'将锁定至 ' + (n.band || n.rat || '小区') + '（ARFCN ' + n.arfcn + ' · PCI ' + n.pci + '），执行 AT+EMMCHLCK=' + argsStr + '。',
								'已启用 60 秒安全回滚：若锁定后网络不通或未点击确认，模组将自动解除锁定。',
								'安全锁定',
								false
							).then(function(ok) {
								if (!ok) return;
								api.lockSafe('cell', argsStr, 60).then(function(r) {
									if (r && r.ok) {
										if (r.safe_lock) renderSafeBanner(r.safe_lock);
										refresh(true);
									} else {
										errBanner.style.display = 'flex';
										errBanner.textContent = '⚠️ 锁小区失败：' + ((r && r.error) || '未知错误');
									}
								});
							});
						}
					}, '📌 锁小区') : E('span', { 'style': 'color:var(--zf-muted)' }, '—');
					return E('tr', {}, [
						E('td', {}, n.rat || '—'),
						E('td', { 'class': 'zf-mono' }, n.band || '—'),
						E('td', { 'class': 'zf-mono' }, n.pci || '—'),
						E('td', { 'class': 'zf-mono' }, n.arfcn || '—'),
						rsrpCell,
						E('td', { 'style': 'text-align:right;white-space:nowrap' }, [lockBtn])
					]);
				});
				neighWrap.appendChild(E('div', { 'class': 'zf-subcard', 'style': 'margin-top:12px' }, [
					E('div', { 'class': 'zf-subcard-head' }, [
						E('strong', {}, '邻区信号对比 (' + neighbors.length + ')'),
						E('div', { 'style': 'display:flex;align-items:center;gap:6px' }, [
							servRsrp != null ? E('span', { 'class': 'zf-pill is-brand zf-mono' }, '主小区 ' + servRsrp + ' dBm') : null,
							E('span', { 'class': 'zf-pill' }, 'GTCCINFO')
						].filter(Boolean))
					]),
					E('div', { 'class': 'zf-subcard-body', 'style': 'padding:6px 10px' }, [
						E('div', { 'style': 'overflow-x:auto' }, [
							E('table', { 'class': 'zf-table' }, [
								E('thead', {}, [E('tr', {}, [
									E('th', {}, '制式'), E('th', {}, '频段'), E('th', {}, 'PCI'), E('th', {}, 'ARFCN'), E('th', {}, '信号对比'), E('th', { 'style': 'text-align:right' }, '操作')
								])]),
								E('tbody', {}, rows)
							])
						])
					])
				]));
			}

			/* Thermal Sensors */
			var named = Array.isArray(temp.named_sensors) ? temp.named_sensors : [];
			var keyIds = [1, 10, 15, 14, 17, 19];
			var displaySensors = showAllTemp ? named : named.filter(function(s) { return keyIds.indexOf(s.id) >= 0; });
			if (!displaySensors.length) displaySensors = named.slice(0, 6);
			btnToggleTemp.textContent = showAllTemp ? '仅看核心 6 路' : ('展开全部 ' + named.length + ' 路');
			tempGrid.innerHTML = '';
			displaySensors.forEach(function(sn) {
				var pct = Math.max(5, Math.min(100, Math.round((sn.temp_c - 20) * 100 / 65)));
				var cls = sn.temp_c >= 65 ? 'is-err' : (sn.temp_c >= 52 ? 'is-warn' : 'is-ok');
				tempGrid.appendChild(E('div', { 'class': 'zf-temp-row' }, [
					E('div', { 'class': 'zf-temp-top' }, [
						E('span', {}, sn.label || sn.name || ('#' + sn.id)),
						E('strong', { 'class': 'zf-mono' }, sn.temp_c.toFixed(1) + '°C')
					]),
					E('div', { 'class': 'zf-bar-track' }, [
						E('div', { 'class': 'zf-bar-fill ' + cls, 'style': 'width:' + pct + '%' }, '')
					])
				]));
			});

			/* Hardware & Bearer KV */
			btnToggleSecret.textContent = showSecrets ? '🙈 隐藏敏感串号' : '👁 显示敏感串号';
			var secret = function(v) { return showSecrets ? (v || '—') : api.maskId(v); };
			var bearerApn = pdp.apn || pdp.apn_auto_resolved || pdp.bearer_apn || '—';
			var apnModeTag = pdp.apn_mode === 'auto' ? ' [自动匹配]' : '';
			var ttlTag = (net.ttl_active && Number(net.ttl_fix || 0) >= 16) ? (' · TTL/HL=' + net.ttl_fix) : '';
			var decodedNode = api.decodeCellId(sig.cid, sig.rat);
			var kvPairs = [
				['厂商 / 型号', (info.manufacturer || 'Fibocom') + ' · ' + (info.model || 'FM350-GL')],
				['模组固件', info.firmware || '—'],
				['IMEI', secret(info.imei)],
				['IMSI / ICCID', secret(info.imsi) + ' / ' + secret(info.iccid)],
				['数据承载', 'CID ' + (pdp.cid || '—') + ' · ' + bearerApn + apnModeTag + ' (' + (pdp.pdp_type || '—') + ')'],
				['数据网卡 / DNS', (net.dev || tr.dev || '—') + ttlTag + ' · ' + ((net.dns && net.dns.length ? net.dns : pdp.dns || []).join(', ') || '—')],
				['TAC / 基站 ID', (sig.lac || '—') + ' / ' + (sig.cid || '—') + (decodedNode ? (' (' + decodedNode + ')') : '')]
			];
			infoKv.innerHTML = '';
			kvPairs.forEach(function(pair) {
				infoKv.appendChild(E('div', { 'class': 'zf-kv' }, [
					E('span', { 'class': 'zf-kv-k' }, pair[0]),
					E('span', { 'class': 'zf-kv-v zf-mono' }, pair[1])
				]));
			});
		}

		function ingestResponses(stEnv, hEnv, nEnv, tEnv) {
			if (stEnv && stEnv.ok && stEnv.status) {
				errBanner.style.display = 'none';
				lastStatus = stEnv.status;
				if (stEnv.traffic) lastTraffic = stEnv.traffic;
				if (stEnv.safe_lock) {
					lastSafe = stEnv.safe_lock;
					renderSafeBanner(lastSafe);
				}
			} else if (stEnv && stEnv.error) {
				errBanner.style.display = 'flex';
				errBanner.textContent = '⚠️ ' + stEnv.error;
			}
			if (nEnv && nEnv.ok && nEnv.net) lastNet = nEnv.net;
			if (tEnv && tEnv.ok && tEnv.traffic) lastTraffic = tEnv.traffic;
			if (hEnv && hEnv.ok && Array.isArray(hEnv.history)) {
				scopeCtrl.setSamples(hEnv.history);
			}
			renderAll();
		}

		function stopHunt() {
			huntMode = false;
			if (huntTimer) {
				clearInterval(huntTimer);
				huntTimer = null;
			}
			btnHunt.className = 'zf-btn zf-btn-sm';
			btnHunt.textContent = '🎯 寻星模式 (2s)';
			scopePill.className = 'zf-pill';
			scopePill.textContent = '常规 10s 刷新';
		}

		function refresh(fresh) {
			if (inFlight)
				return Promise.resolve();
			inFlight = true;
			return Promise.all([
				api.status(!!fresh),
				api.rfHistory(),
				api.net(),
				api.traffic()
			]).then(function(res) {
				writeOverviewCache(res[0], res[1], res[2], res[3]);
				ingestResponses(res[0], res[1], res[2], res[3]);
			}).finally(function() {
				inFlight = false;
			});
		}

		btnToggleTemp.addEventListener('click', function() {
			showAllTemp = !showAllTemp;
			renderAll();
		});
		btnToggleSecret.addEventListener('click', function() {
			showSecrets = !showSecrets;
			renderAll();
		});

		function onPageHide() {
			stopHunt();
			window.removeEventListener('pagehide', onPageHide);
		}
		window.addEventListener('pagehide', onPageHide);

		btnHunt.addEventListener('click', function() {
			if (huntMode) {
				stopHunt();
				return;
			}
			huntMode = true;
			btnHunt.className = 'zf-btn zf-btn-ok zf-btn-sm';
			btnHunt.textContent = '🎯 寻星中 (2s) · 点击停止';
			scopePill.className = 'zf-pill is-ok';
			scopePill.textContent = '寻星高频 2s 采样';
			refresh(true);
			huntTimer = setInterval(function() {
				if (pageEl && !pageEl.isConnected) {
					stopHunt();
					window.removeEventListener('pagehide', onPageHide);
					return;
				}
				if (document.hidden)
					return;
				refresh(true);
			}, 2000);
		});

		btnDial.addEventListener('click', function() {
			btnDial.disabled = true;
			btnDial.textContent = '拨号中…';
			api.dial('').then(function(r) {
				btnDial.disabled = false;
				btnDial.textContent = '重拨连接';
				if (!r || !r.ok) {
					errBanner.style.display = 'flex';
					errBanner.textContent = '拨号失败：' + ((r && r.error) || '未知错误');
				}
				return refresh(true);
			});
		});

		btnHangup.addEventListener('click', function() {
			api.confirmModal('确认断开 5G 数据连接', '将向模组下发 AT+CGACT=0 去激活当前数据承载。', '如果开启了自动拨号，守护进程将在下一巡检周期重新拉起连接。', '确认断开', true)
				.then(function(ok) {
					if (!ok) return;
					api.hangup().then(function() { refresh(true); });
				});
		});

		ingestResponses(statusEnv, histEnv, netEnv, trEnv);
		/* 异步拉取当前锁频状态，不阻塞首屏秒开 */
		api.lockStatus().then(function(lr) {
			if (lr && lr.ok && lr.lock) {
				lastLockInfo = api.parseGtactLock(lr.lock);
				renderLockPill(lastLockInfo);
			}
		});
		if (fromCache) {
			/* SWR 缓存首帧秒出后，异步拉取实时状态并无感更新 */
			refresh(false);
		}
		poll.add(function() {
			if (pageEl && !pageEl.isConnected) {
				stopHunt();
				window.removeEventListener('pagehide', onPageHide);
				return;
			}
			if (!huntMode && !document.hidden) return refresh(false);
		}, 10);

		pageEl = E('div', { 'class': 'zf-page' }, [
			errBanner,
			safeBanner,
			heroCard,
			rfDiagBanner,
			kpiGrid,
			scopeCard,
			detailGrid
		]);
		return pageEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
