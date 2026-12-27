'use strict';
'require baseclass';
'require rpc';
'require ui';

var ZWRT_FM350_VER = '1.5.0';

var rpcPing = rpc.declare({ object: 'luci.fm350', method: 'ping', expect: {} });
var rpcStatus = rpc.declare({ object: 'luci.fm350', method: 'status', params: ['fresh'], expect: {} });
var rpcSummary = rpc.declare({ object: 'luci.fm350', method: 'summary', expect: {} });
var rpcRfHistory = rpc.declare({ object: 'luci.fm350', method: 'rf_history', expect: {} });
var rpcTimeline = rpc.declare({ object: 'luci.fm350', method: 'timeline', expect: {} });
var rpcUsbTopo = rpc.declare({ object: 'luci.fm350', method: 'usb_topo', expect: {} });
var rpcUsbReprobe = rpc.declare({ object: 'luci.fm350', method: 'usb_reprobe', expect: {} });
var rpcTraffic = rpc.declare({ object: 'luci.fm350', method: 'traffic', expect: {} });
var rpcTrafficReset = rpc.declare({ object: 'luci.fm350', method: 'traffic_reset', expect: {} });
var rpcConfig = rpc.declare({ object: 'luci.fm350', method: 'config', expect: {} });
var rpcNet = rpc.declare({ object: 'luci.fm350', method: 'net', expect: {} });
var rpcPorts = rpc.declare({ object: 'luci.fm350', method: 'ports', params: ['probe'], expect: {} });
var rpcLock = rpc.declare({ object: 'luci.fm350', method: 'lock', expect: {} });
var rpcLockSafeStatus = rpc.declare({ object: 'luci.fm350', method: 'lock_safe_status', expect: {} });
var rpcLockSafe = rpc.declare({ object: 'luci.fm350', method: 'lock_safe', params: ['kind', 'args', 'rollback_secs'], expect: {} });
var rpcLockConfirm = rpc.declare({ object: 'luci.fm350', method: 'lock_confirm', expect: {} });
var rpcLockRollback = rpc.declare({ object: 'luci.fm350', method: 'lock_rollback', expect: {} });
var rpcRat = rpc.declare({ object: 'luci.fm350', method: 'rat', params: ['order'], expect: {} });
var rpcDial = rpc.declare({ object: 'luci.fm350', method: 'dial', params: ['apn'], expect: {} });
var rpcHangup = rpc.declare({ object: 'luci.fm350', method: 'hangup', expect: {} });
var rpcAt = rpc.declare({ object: 'luci.fm350', method: 'at', params: ['cmd'], expect: {} });
var rpcSet = rpc.declare({ object: 'luci.fm350', method: 'set', params: ['key', 'value'], expect: {} });
var rpcSim = rpc.declare({ object: 'luci.fm350', method: 'sim', params: ['slot'], expect: {} });
var rpcCfun = rpc.declare({ object: 'luci.fm350', method: 'cfun', params: ['mode'], expect: {} });
var rpcUsbMode = rpc.declare({ object: 'luci.fm350', method: 'usbmode', params: ['mode'], expect: {} });
var rpcReboot = rpc.declare({ object: 'luci.fm350', method: 'reboot', expect: {} });
var rpcWebhookTest = rpc.declare({ object: 'luci.fm350', method: 'webhook_test', expect: {} });
var rpcDiag = rpc.declare({ object: 'luci.fm350', method: 'diag', expect: {} });
var rpcImeiRead = rpc.declare({ object: 'luci.fm350', method: 'imei_read', expect: {} });
var rpcImeiWrite = rpc.declare({ object: 'luci.fm350', method: 'imei_write', params: ['value', 'confirm'], expect: {} });
var rpcImeiBackup = rpc.declare({ object: 'luci.fm350', method: 'imei_backup', expect: {} });
var rpcSshFwd = rpc.declare({ object: 'luci.fm350', method: 'sshfwd', expect: {} });
var rpcModExec = rpc.declare({ object: 'luci.fm350', method: 'modexec', params: ['channel', 'cmd'], expect: {} });
var rpcSshBootstrap = rpc.declare({ object: 'luci.fm350', method: 'sshbootstrap', expect: {} });
var rpcMultiwanStatus = rpc.declare({ object: 'luci.fm350', method: 'multiwan_status', expect: {} });
var rpcMultiwanSet = rpc.declare({ object: 'luci.fm350', method: 'multiwan_set', params: ['usbnic_enable', 'failover_enable', 'primary_order', 'probe_host', 'probe_host2'], expect: {} });

var rpcSmsRead = rpc.declare({
	object: 'luci.fm350.sms',
	method: 'sms_read',
	params: ['action', 'mem', 'number', '_rid'],
	expect: {}
});

var rpcSmsAction = rpc.declare({
	object: 'luci.fm350.sms',
	method: 'sms',
	params: ['action', 'destination', 'message', 'smsc', 'mem', 'indices', 'session_id', 'ttl_ms', 'dedup_key', 'enable', 'number', 'items', 'all', '_rid'],
	expect: {}
});

var SMS_READ_ACTIONS = ['list', 'capacity', 'get_smsc', 'store_stats', 'store_read'];

function unwrap(res) {
	if (!res)
		return { ok: false, error: '未收到后端响应' };
	if (res.ok === false && res.error)
		return res;
	if (typeof res.raw === 'string') {
		try {
			return JSON.parse(res.raw);
		} catch (e) {
			return { ok: false, error: 'JSON 解析失败：' + e.message };
		}
	}
	return res;
}

function call(fn, args, timeoutMs) {
	var ms = timeoutMs || 30000;
	var p = fn.apply(null, args || []).then(unwrap);
	return Promise.race([
		p,
		new Promise(function(_, reject) {
			setTimeout(function() { reject(new Error('请求超时 (' + Math.round(ms / 1000) + 's)')); }, ms);
		})
	]).catch(function(err) {
		return { ok: false, error: err && err.message ? err.message : String(err) };
	});
}

function loadCss() {
	var base = (typeof L !== 'undefined' && typeof L.resource === 'function')
		? L.resource('zwrt-fm350/fm350.css')
		: '/luci-static/resources/zwrt-fm350/fm350.css';
	var href = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'zwrt_v=' + ZWRT_FM350_VER;
	var existing = document.getElementById('zwrt-fm350-styles');
	if (existing) {
		if (existing.getAttribute('data-ver') === ZWRT_FM350_VER)
			return;
		existing.href = href;
		existing.setAttribute('data-ver', ZWRT_FM350_VER);
		return;
	}
	var link = document.createElement('link');
	link.id = 'zwrt-fm350-styles';
	link.rel = 'stylesheet';
	link.href = href;
	link.setAttribute('data-ver', ZWRT_FM350_VER);
	document.head.appendChild(link);
}

function fmtBytes(bytes) {
	var n = Number(bytes || 0);
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
	if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';
	return (n / 1073741824).toFixed(2) + ' GB';
}

function fmtBps(bytesPerSec) {
	var bits = Number(bytesPerSec || 0) * 8;
	if (bits < 1000) return Math.round(bits) + ' bps';
	if (bits < 1000000) return (bits / 1000).toFixed(1) + ' Kbps';
	if (bits < 1000000000) return (bits / 1000000).toFixed(2) + ' Mbps';
	return (bits / 1000000000).toFixed(2) + ' Gbps';
}

function fmtTime(epoch) {
	if (!epoch) return '—';
	var d = new Date(Number(epoch) * 1000);
	return isNaN(d.getTime()) ? '—' : d.toLocaleTimeString();
}

function fmtDateTime(epoch) {
	if (!epoch) return '—';
	var d = new Date(Number(epoch) * 1000);
	return isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

function maskId(v) {
	var s = String(v || '').trim();
	if (!s) return '—';
	if (s.length <= 6) return '••••••';
	return s.slice(0, 4) + '••••' + s.slice(-3);
}

function extractOtp(text) {
	var s = String(text || '');
	var kwRe = /(验证码|校验码|动态码|动态密码|确认码|安全码|verification\s*code|passcode|otp|code)/ig;
	var kwHits = [];
	var km;
	while ((km = kwRe.exec(s)) !== null) {
		kwHits.push(km.index + km[0].length);
	}
	if (!kwHits.length)
		return '';
	var numRe = /(?:^|[^\d])(\d{4,8})(?!\d)/g;
	var best = '';
	var bestDist = Infinity;
	var nm;
	while ((nm = numRe.exec(s)) !== null) {
		var code = nm[1];
		var pos = nm.index + nm[0].indexOf(code);
		if (/^(10000|10001|10010|10086|10099)$/.test(code))
			continue;
		if (code.length === 4 && Number(code) >= 2020 && Number(code) <= 2039)
			continue;
		for (var i = 0; i < kwHits.length; i++) {
			var dist = Math.abs(pos - kwHits[i]);
			if (dist < bestDist) {
				bestDist = dist;
				best = code;
			}
		}
	}
	return best;
}

function copyText(text, btn, doneLabel) {
	if (!text) return;
	var orig = btn ? btn.textContent : '';
	function flash() {
		if (!btn) return;
		btn.textContent = doneLabel || '已复制';
		setTimeout(function() { btn.textContent = orig; }, 1500);
	}
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(flash).catch(function() {});
		return;
	}
	try {
		var ta = document.createElement('textarea');
		ta.value = text;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		flash();
	} catch (e) {}
}

function confirmModal(title, bodyText, warnText, okLabel, isDanger) {
	return new Promise(function(resolve) {
		var resolved = false;
		function done(v) {
			if (resolved) return;
			resolved = true;
			ui.hideModal();
			resolve(v);
		}
		var nodes = [
			E('p', { 'style': 'margin:0 0 10px' }, bodyText)
		];
		if (warnText) {
			nodes.push(E('div', { 'class': 'zf-banner ' + (isDanger ? 'is-err' : 'is-warn'), 'style': 'margin-bottom:12px' }, warnText));
		}
		nodes.push(E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px' }, [
			E('button', { 'type': 'button', 'class': 'zf-btn', 'click': function() { done(false); } }, '取消'),
			E('button', { 'type': 'button', 'class': 'zf-btn ' + (isDanger ? 'zf-btn-danger' : 'zf-btn-primary'), 'click': function() { done(true); } }, okLabel || '确认')
		]));
		ui.showModal(title, nodes);
	});
}

function makeToggle(inputEl) {
	return E('label', { 'class': 'zf-switch' }, [
		inputEl,
		E('span', { 'class': 'zf-slider' })
	]);
}

function bandCodeToName(code) {
	var c = String(code || '').trim();
	if (!c) return '';
	if (/^50\d+$/.test(c)) return 'n' + c.slice(2);
	var n = Number(c);
	if (n >= 101 && n <= 199) return 'B' + (n - 100);
	if (n >= 1 && n <= 20) return 'W' + n;
	return c;
}

function parseGtactLock(lockRaw) {
	var pairs = Array.isArray(lockRaw)
		? lockRaw
		: (lockRaw && typeof lockRaw === 'object'
			? Object.keys(lockRaw).map(function(k) { return [k, lockRaw[k]]; })
			: []);
	var line = '';
	for (var i = 0; i < pairs.length; i++) {
		var resp = String((pairs[i] && pairs[i][1]) || '');
		var m = resp.match(/\+GTACT:\s*([^\r\n]+)/);
		if (m) { line = m[1].trim(); break; }
	}
	if (!line) return null;
	var parts = line.split(',').map(function(s) { return s.trim(); });
	var rat = parts[0] || '';
	var p1 = parts[1] || '';
	var p2 = parts[2] || '';
	var bands = parts.slice(3).filter(function(s) { return /^\d+$/.test(s) && s !== '0'; });
	var bandNames = bands.map(bandCodeToName);
	var ratMap = {
		'10': '全自动',
		'20': '5G+4G+3G',
		'17': '5G+4G 双模',
		'14': '纯 5G SA',
		'2': '纯 4G LTE',
		'1': '纯 3G',
		'4': '4G+3G',
		'16': '5G+3G'
	};
	var isLocked = bands.length > 0 && bands.length <= 12;
	var ratLabel = ratMap[rat] || ('RAT ' + rat);
	var summary = isLocked
		? (ratLabel + ' · ' + bandNames.join('/'))
		: (ratLabel + ' (全频)');
	return {
		raw: line,
		rat: rat,
		p1: p1,
		p2: p2,
		bands: bands,
		bandNames: bandNames,
		isLocked: isLocked,
		ratLabel: ratLabel,
		summary: summary
	};
}

function decodeCellId(cidHex, rat) {
	var s = String(cidHex || '').trim();
	if (!s || !/^[0-9a-fA-F]+$/.test(s)) return '';
	var val = parseInt(s, 16);
	if (!isFinite(val) || val <= 0) return '';
	var isNr = /5g|nr/i.test(String(rat || ''));
	if (isNr) {
		var gnb = Math.floor(val / 16384);
		var sec = val % 16384;
		return 'gNB ' + gnb + ' / #' + sec;
	}
	var enb = Math.floor(val / 256);
	var cell = val % 256;
	return 'eNB ' + enb + ' / #' + cell;
}

function setBatch(pairs) {
	var chain = Promise.resolve({ ok: true });
	pairs.forEach(function(kv) {
		chain = chain.then(function(prev) {
			if (!prev || prev.ok === false) return prev;
			return call(rpcSet, [String(kv[0]), String(kv[1])], 20000);
		});
	});
	return chain;
}

return baseclass.extend({
	version: ZWRT_FM350_VER,
	loadCss: loadCss,
	fmtBytes: fmtBytes,
	fmtBps: fmtBps,
	fmtTime: fmtTime,
	fmtDateTime: fmtDateTime,
	maskId: maskId,
	extractOtp: extractOtp,
	copyText: copyText,
	confirmModal: confirmModal,
	makeToggle: makeToggle,
	bandCodeToName: bandCodeToName,
	parseGtactLock: parseGtactLock,
	decodeCellId: decodeCellId,
	setBatch: setBatch,

	ping: function() { return call(rpcPing, [], 8000); },
	status: function(fresh) { return call(rpcStatus, [fresh ? '1' : '0'], 15000); },
	summary: function() { return call(rpcSummary, [], 8000); },
	rfHistory: function() { return call(rpcRfHistory, [], 8000); },
	timeline: function() { return call(rpcTimeline, [], 8000); },
	usbTopo: function() { return call(rpcUsbTopo, [], 8000); },
	usbReprobe: function() { return call(rpcUsbReprobe, [], 45000); },
	traffic: function() { return call(rpcTraffic, [], 8000); },
	trafficReset: function() { return call(rpcTrafficReset, [], 10000); },
	config: function() { return call(rpcConfig, [], 10000); },
	net: function() { return call(rpcNet, [], 10000); },
	ports: function(probe) { return call(rpcPorts, [probe === false ? '0' : '1'], 12000); },
	lockStatus: function() { return call(rpcLock, [], 12000); },
	lockSafeStatus: function() { return call(rpcLockSafeStatus, [], 8000); },
	lockSafe: function(kind, argsStr, rollbackSecs) {
		return call(rpcLockSafe, [kind, argsStr, rollbackSecs != null ? String(rollbackSecs) : ''], 90000);
	},
	lockConfirm: function() { return call(rpcLockConfirm, [], 10000); },
	lockRollback: function() { return call(rpcLockRollback, [], 90000); },
	rat: function(order) { return call(rpcRat, [order || ''], order ? 30000 : 12000); },
	dial: function(apn) { return call(rpcDial, [apn || ''], 90000); },
	hangup: function() { return call(rpcHangup, [], 30000); },
	at: function(cmd) { return call(rpcAt, [cmd], 30000); },
	set: function(k, v) { return call(rpcSet, [k, String(v)], 20000); },
	sim: function(slot) { return call(rpcSim, [String(slot)], 30000); },
	cfun: function(mode) { return call(rpcCfun, [String(mode)], 30000); },
	usbmode: function(mode) { return call(rpcUsbMode, [String(mode)], 30000); },
	reboot: function() { return call(rpcReboot, [], 30000); },
	webhookTest: function() { return call(rpcWebhookTest, [], 25000); },
	diag: function() { return call(rpcDiag, [], 25000); },
	imeiRead: function() { return call(rpcImeiRead, [], 15000); },
	imeiWrite: function(val, confirm) { return call(rpcImeiWrite, [val, confirm ? '1' : '0'], 30000); },
	imeiBackup: function() { return call(rpcImeiBackup, [], 20000); },
	sshfwd: function() { return call(rpcSshFwd, [], 10000); },
	modexec: function(ch, cmd) { return call(rpcModExec, [ch, cmd], 30000); },
	sshbootstrap: function() { return call(rpcSshBootstrap, [], 45000); },
	multiwanStatus: function() { return call(rpcMultiwanStatus, [], 10000); },
	multiwanSet: function(o) {
		var p = o || {};
		return call(rpcMultiwanSet, [
			p.usbnic_enable ? '1' : '0',
			p.failover_enable ? '1' : '0',
			String(p.primary_order || 'wan,fm350,zwrt_usbwan'),
			String(p.probe_host || '223.5.5.5'),
			String(p.probe_host2 || '119.29.29.29')
		], 15000);
	},

	sms: function(action, opts) {
		var o = opts || {};
		var rid = 'zw' + Date.now().toString(36);
		if (SMS_READ_ACTIONS.indexOf(action) >= 0) {
			var rtmo = action === 'list' ? 30000 : 20000;
			return call(rpcSmsRead, [
				action,
				o.mem || '',
				o.number || '',
				rid
			], rtmo);
		}
		var tmo = (action === 'send' || action === 'delete' || action === 'set_smsc') ? 90000 : 20000;
		return call(rpcSmsAction, [
			action,
			o.destination || '',
			o.message || '',
			o.smsc || '',
			o.mem || '',
			Array.isArray(o.indices) ? o.indices : [],
			Number(o.session_id || 0),
			Number(o.ttl_ms || 0),
			o.dedup_key || '',
			!!o.enable,
			o.number || '',
			Array.isArray(o.items) ? o.items : [],
			!!o.all,
			rid
		], tmo);
	}
});
