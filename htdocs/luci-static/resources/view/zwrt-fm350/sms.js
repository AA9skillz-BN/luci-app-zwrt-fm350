'use strict';
'require view';
'require ui';
'require zwrt-fm350.api as api';

var GSM7_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
var GSM7_EXT = '\f^{}\\[~]|€';

function isGsm7(str) {
	var s = String(str || '');
	for (var i = 0; i < s.length; i++) {
		var ch = s.charAt(i);
		if (GSM7_BASIC.indexOf(ch) < 0 && GSM7_EXT.indexOf(ch) < 0)
			return false;
	}
	return true;
}

function smsCounter(str) {
	var s = String(str || '');
	if (!s.length)
		return { enc: 'GSM-7', len: 0, limit: 160, parts: 0 };
	if (isGsm7(s)) {
		var septets = 0;
		for (var i = 0; i < s.length; i++) {
			septets += (GSM7_EXT.indexOf(s.charAt(i)) >= 0) ? 2 : 1;
		}
		var parts = septets <= 160 ? 1 : Math.ceil(septets / 153);
		return { enc: 'GSM-7', len: septets, limit: parts === 1 ? 160 : parts * 153, parts: parts };
	}
	var uparts = s.length <= 70 ? 1 : Math.ceil(s.length / 67);
	return { enc: 'UCS2 (中文)', len: s.length, limit: uparts === 1 ? 70 : uparts * 67, parts: uparts };
}

function normalizeNumber(num) {
	return String(num || '').trim() || '未知号码';
}

function classifyThread(t) {
	if (t.otp)
		return 'otp';
	var num = String(t.number || '').replace(/^\+?86/, '');
	if (/^(10000|10001|10010|10086|10099|106[0-9]{2,})$/.test(num))
		return 'carrier';
	var body = String(t.latestText || '');
	if (/(中国电信|中国移动|中国联通|中国广电|话费|流量提醒|余额|账单|套餐)/.test(body))
		return 'carrier';
	return 'other';
}

function buildThreads(entries) {
	var map = {};
	(entries || []).forEach(function(item) {
		var num = normalizeNumber(item.number);
		if (!map[num])
			map[num] = { number: num, items: [], latestTime: '', latestText: '', otp: '' };
		map[num].items.push(item);
	});

	var list = Object.keys(map).map(function(num) {
		var t = map[num];
		t.items.sort(function(a, b) {
			var ta = String(a.time || '');
			var tb = String(b.time || '');
			if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
			return Number(a.index || 0) - Number(b.index || 0);
		});
		var last = t.items[t.items.length - 1];
		t.latestTime = last && last.time ? String(last.time) : '';
		t.latestText = last && last.content ? String(last.content) : '';
		for (var i = t.items.length - 1; i >= 0; i--) {
			var code = api.extractOtp(t.items[i].content);
			if (code) {
				t.otp = code;
				break;
			}
		}
		return t;
	});

	list.sort(function(a, b) {
		if (a.latestTime && b.latestTime && a.latestTime !== b.latestTime)
			return a.latestTime > b.latestTime ? -1 : 1;
		return b.items.length - a.items.length;
	});
	return list;
}

return view.extend({
	load: function() {
		api.loadCss();
		return Promise.all([
			api.sms('list'),
			api.sms('get_smsc'),
			api.config(),
			api.summary().catch(function() { return {}; })
		]);
	},

	render: function(initial) {
		var self = this;
		var smsRes = initial[0] || {};
		var smscRes = initial[1] || {};
		var cfg = (initial[2] && initial[2].ok && initial[2].config) ? initial[2].config : {};
		var sum = initial[3] || {};
		var activeOpName = String(
			(sum && sum.summary && sum.summary.operator_name) ||
			(sum && sum.signal && (sum.signal.operator_name || sum.signal.operator)) ||
			''
		);

		var state = {
			entries: (smsRes.ok && Array.isArray(smsRes.entries)) ? smsRes.entries : [],
			storage: (smsRes.ok && smsRes.storage) ? smsRes.storage : null,
			smscRaw: (smscRes.ok && smscRes.result) ? String(smscRes.result) : '',
			selected: '',
			composingNew: false,
			category: 'all',
			archiveByNum: {}
		};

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

		if (smsRes.ok === false && smsRes.error)
			setBanner('短信列表读取失败：' + smsRes.error, 'is-warn');

		/* ---- Top Summary & SMSC Bar ---- */
		var storageText = E('span', { 'class': 'zf-mono' }, '—');
		var storageFill = E('div', { 'class': 'zf-bar-fill', 'style': 'width:0%' });
		var smscInput = E('input', { 'class': 'zf-input zf-mono', 'style': 'max-width:210px', 'placeholder': '+8613800100500' });

		function parseSmsc(raw) {
			var m = String(raw || '').match(/\+CSCA:\s*"([^"]+)"/);
			return m ? m[1] : '';
		}
		smscInput.value = parseSmsc(state.smscRaw);

		var btnRefreshSms = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '刷新短信');
		var btnNewChat = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-primary' }, '+ 新建短信');
		var btnSaveSmsc = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm' }, '保存短信中心');
		var selPruneKeep = E('select', { 'class': 'zf-select', 'style': 'width:auto;padding:4px 26px 4px 8px;font-size:12px' }, [
			E('option', { 'value': '10' }, '保留最新 10 条'),
			E('option', { 'value': '20', 'selected': 'selected' }, '保留最新 20 条'),
			E('option', { 'value': '30' }, '保留最新 30 条')
		]);
		var btnPruneOld = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-danger' }, '清理旧短信');

		/* ---- Carrier Quick-Query Shortcodes (CTCC / CMCC / CUCC / CBN) ---- */
		var CARRIER_PRESETS = [
			{ id: 'ct', name: '中国电信', match: /(电信|46003|46005|46011)/, to: '10001', cmds: [
				{ label: '电信查流量 (108)', text: '108' },
				{ label: '电信查话费 (102)', text: '102' }
			] },
			{ id: 'cm', name: '中国移动', match: /(移动|46000|46002|46004|46007|46008)/, to: '10086', cmds: [
				{ label: '移动查流量 (CXLL)', text: 'CXLL' },
				{ label: '移动查话费 (CXYE)', text: 'CXYE' }
			] },
			{ id: 'cu', name: '中国联通', match: /(联通|46001|46006|46009)/, to: '10010', cmds: [
				{ label: '联通查流量 (CXLL)', text: 'CXLL' },
				{ label: '联通查话费 (CXYE)', text: 'CXYE' }
			] },
			{ id: 'cbn', name: '中国广电', match: /(广电|46015)/, to: '10099', cmds: [
				{ label: '广电查流量 (CXLL)', text: 'CXLL' },
				{ label: '广电查话费 (CXYE)', text: 'CXYE' }
			] }
		];

		function sendCarrierQuery(carrier, cmd) {
			api.confirmModal(
				'一键发送运营商查询短信',
				'即将向 ' + carrier.name + ' (' + carrier.to + ') 发送「' + cmd.text + '」查询余额/剩余流量。',
				'发送免费，通常 5~10 秒内收到运营商回复短信，页面将在 8 秒后自动刷新收件箱。',
				'立即发送',
				false
			).then(function(ok) {
				if (!ok) return;
				setBanner('正在向 ' + carrier.to + ' 发送查询指令「' + cmd.text + '」…', '');
				api.sms('send', { destination: carrier.to, message: cmd.text, dedup_key: carrier.to + '|' + cmd.text + '|' + Date.now() }).then(function(r) {
					if (r && r.ok && r.outcome === 'accepted') {
						state.composingNew = false;
						state.selected = carrier.to;
						delete state.archiveByNum[carrier.to];
						setBanner('✓ 已发送至 ' + carrier.to + '，8 秒后自动刷新收取运营商回复…', 'is-ok');
						loadArchiveFor(carrier.to);
						refreshSms();
						setTimeout(function() { refreshSms(); }, 8000);
					} else {
						setBanner('快捷指令发送失败：' + ((r && (r.message || r.error)) || '未知错误'), 'is-err');
					}
				});
			});
		}

		var carrierChipEls = [];
		CARRIER_PRESETS.forEach(function(carrier) {
			var isCur = !!(activeOpName && carrier.match.test(activeOpName));
			carrier.cmds.forEach(function(cmd) {
				carrierChipEls.push(E('button', {
					'type': 'button',
					'class': 'zf-preset-btn' + (isCur ? ' is-carrier-cur' : ''),
					'title': '向 ' + carrier.to + ' 发送 ' + cmd.text,
					'click': function() { sendCarrierQuery(carrier, cmd); }
				}, (isCur ? '★ ' : '') + cmd.label));
			});
		});

		var carrierQuickBar = E('div', { 'class': 'zf-carrier-bar' }, [
			E('span', { 'class': 'zf-preset-lbl' }, '运营商一键查流量/话费：'),
			E('div', { 'class': 'zf-carrier-chips' }, carrierChipEls)
		]);

		var topBar = E('div', { 'class': 'zf-card' }, [
			E('div', { 'class': 'zf-card-head', 'style': 'margin-bottom:10px' }, [
				E('div', { 'class': 'zf-card-title-row' }, [
					E('h3', { 'class': 'zf-card-title' }, '短信中心（PDU 双模 + 验证码识别）'),
					E('span', { 'class': 'zf-pill is-brand' }, 'SIM 存储'),
					storageText
				]),
				E('div', { 'class': 'zf-actions' }, [selPruneKeep, btnPruneOld, btnRefreshSms, btnNewChat])
			]),
			E('div', { 'class': 'zf-bar-track', 'style': 'margin-bottom:12px' }, [storageFill]),
			carrierQuickBar,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
					E('span', { 'style': 'font-size:12px;color:var(--zf-muted);font-weight:600' }, '短信中心 (SMSC)：'),
					smscInput,
					btnSaveSmsc
				]),
				E('span', { 'style': 'font-size:12px;color:var(--zf-muted)' }, '提示：FM350 实机仅支持 SIM 卡 (SM) 存储；收到验证码会自动高亮并支持一键复制')
			])
		]);

		/* ---- Split Conversation Layout ---- */
		var filterBarEl = E('div', { 'class': 'zf-sms-filter', 'role': 'tablist', 'aria-label': '短信分类筛选' });
		var threadListEl = E('div', { 'class': 'zf-sms-threads' });
		var threadCountPill = E('span', { 'class': 'zf-pill' }, '0 个会话');
		var chatTitleEl = E('strong', {}, '选择左侧会话或新建短信');
		var chatSubEl = E('span', { 'class': 'zf-pill' }, '—');
		var chatBodyEl = E('div', { 'class': 'zf-sms-chat' });

		var toInput = E('input', { 'class': 'zf-input zf-mono', 'placeholder': '收件人号码（如 10001 / +86138...）' });
		var msgInput = E('textarea', { 'class': 'zf-textarea', 'rows': 3, 'placeholder': '输入短信内容（自动识别 GSM-7 / 中文 UCS2 编码）…' });
		var counterEl = E('span', { 'style': 'font-size:12px;color:var(--zf-muted)' }, 'GSM-7 · 0 / 160');
		var btnSend = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary' }, '发送短信');
		var btnClearThread = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-sm zf-btn-danger', 'style': 'display:none' }, '清空本会话 SIM 短信');

		msgInput.addEventListener('input', function() {
			var c = smsCounter(msgInput.value);
			counterEl.textContent = c.enc + ' · ' + c.len + ' / ' + c.limit + (c.parts > 1 ? '（将自动拆分为 ' + c.parts + ' 条长短信发送）' : '');
		});

		function renderStorage() {
			if (!state.storage || !state.storage.total) {
				storageText.textContent = state.entries.length + ' 条';
				storageFill.style.width = '0%';
				return;
			}
			var used = Number(state.storage.used || 0);
			var total = Number(state.storage.total || 1);
			var pct = Math.min(100, Math.round(used * 100 / total));
			storageText.textContent = used + ' / ' + total + ' (' + pct + '%)';
			storageFill.style.width = pct + '%';
			storageFill.className = 'zf-bar-fill ' + (pct >= 85 ? 'is-err' : pct >= 65 ? 'is-warn' : 'is-ok');
		}

		function loadArchiveFor(num) {
			if (!num || state.archiveByNum[num]) return;
			api.sms('store_read', { number: num }).then(function(r) {
				if (r && r.ok && Array.isArray(r.entries)) {
					state.archiveByNum[num] = r.entries;
					renderChat();
				}
			});
		}

		function renderAllThreads() {
			renderStorage();
			var allThreads = buildThreads(state.entries);
			var counts = { all: allThreads.length, otp: 0, carrier: 0, other: 0 };
			allThreads.forEach(function(t) {
				t.category = classifyThread(t);
				counts[t.category] = (counts[t.category] || 0) + 1;
			});

			filterBarEl.innerHTML = '';
			[
				['all', '全部'],
				['otp', '验证码'],
				['carrier', '运营商'],
				['other', '其他']
			].forEach(function(pair) {
				var key = pair[0];
				var btn = E('button', {
					'type': 'button',
					'class': 'zf-sms-filter-btn' + (state.category === key ? ' is-active' : ''),
					'click': function() {
						state.category = key;
						renderAllThreads();
					}
				}, pair[1] + ' (' + (counts[key] || 0) + ')');
				filterBarEl.appendChild(btn);
			});

			var threads = state.category === 'all'
				? allThreads
				: allThreads.filter(function(t) { return t.category === state.category; });

			threadCountPill.textContent = threads.length + ' 个会话';
			threadListEl.innerHTML = '';

			if (!state.composingNew && threads.length && !threads.some(function(t) { return t.number === state.selected; }))
				state.selected = threads[0].number;

			if (!threads.length) {
				threadListEl.appendChild(E('div', { 'style': 'padding:18px 10px;text-align:center;color:var(--zf-muted);font-size:12.5px' }, state.category === 'all' ? 'SIM 卡暂无短信' : '当前分类下暂无会话'));
			} else {
				threads.forEach(function(t) {
					var active = !state.composingNew && state.selected === t.number;
					var row = E('div', {
						'class': 'zf-thread-item' + (active ? ' is-active' : ''),
						'click': function() {
							state.composingNew = false;
							state.selected = t.number;
							toInput.value = t.number;
							loadArchiveFor(t.number);
							renderAllThreads();
						}
					}, [
						E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:6px' }, [
							E('strong', { 'class': 'zf-mono', 'style': 'font-size:13px' }, t.number),
							E('span', { 'class': 'zf-pill' + (t.otp ? ' is-brand' : '') }, t.otp ? ('验证码 ' + t.otp) : (t.items.length + ' 条'))
						]),
						E('div', { 'class': 'zf-thread-preview' }, t.latestText || '（空内容）'),
						E('div', { 'style': 'font-size:11px;color:var(--zf-muted)' }, t.latestTime || '无时间戳')
					]);
					threadListEl.appendChild(row);
				});
			}

			if (state.selected && !state.composingNew)
				loadArchiveFor(state.selected);
			renderChat();
		}

		function renderChat() {
			chatBodyEl.innerHTML = '';
			if (state.composingNew || !state.selected) {
				chatTitleEl.textContent = '新建短信';
				chatSubEl.textContent = '填写号码与正文';
				btnClearThread.style.display = 'none';
				chatBodyEl.appendChild(E('div', { 'style': 'padding:28px 12px;text-align:center;color:var(--zf-muted)' }, '在下方输入收件人号码与正文即可发送 PDU 短信。'));
				return;
			}

			var num = state.selected;
			toInput.value = num;
			var simItems = state.entries.filter(function(e) { return normalizeNumber(e.number) === num; });
			var archived = (state.archiveByNum[num] || []).map(function(a) {
				return {
					index: null,
					number: num,
					content: a.content || '',
					time: a.time || '',
					direction: a.direction || 'sent',
					archived: true
				};
			});

			/* Merge SIM entries + local sent archive without duplicating identical content+time */
			var seen = {};
			var merged = [];
			simItems.concat(archived).forEach(function(item) {
				var key = (item.direction || '') + '|' + (item.time || '') + '|' + (item.content || '');
				if (seen[key]) return;
				seen[key] = true;
				merged.push(item);
			});
			merged.sort(function(a, b) {
				var ta = String(a.time || '');
				var tb = String(b.time || '');
				if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
				return Number(a.index || 0) - Number(b.index || 0);
			});

			chatTitleEl.textContent = num;
			chatSubEl.textContent = merged.length + ' 条消息';
			btnClearThread.style.display = simItems.length ? '' : 'none';

			if (!merged.length) {
				chatBodyEl.appendChild(E('div', { 'style': 'padding:28px 12px;text-align:center;color:var(--zf-muted)' }, '当前会话暂无消息'));
				return;
			}

			merged.forEach(function(m) {
				var isSent = m.direction === 'sent';
				var otp = !isSent ? api.extractOtp(m.content) : '';
				var bubbleChildren = [
					E('div', { 'style': 'white-space:pre-wrap;word-break:break-word' }, m.content || '（空内容）')
				];
				if (otp) {
					var otpBtn = E('button', {
						'type': 'button',
						'class': 'zf-otp-pill zf-mono',
						'click': function() { api.copyText(otp, otpBtn, '已复制 ' + otp); }
					}, '验证码：' + otp + ' · 点击复制');
					bubbleChildren.push(otpBtn);
				}

				var partIndices = (Array.isArray(m.parts) && m.parts.length) ? m.parts.map(Number) : (m.index != null ? [Number(m.index)] : []);
				var simTag = m.archived ? ' · 本地发件归档'
					: (partIndices.length > 1 ? (' · SIM #' + partIndices.join(',') + ' (' + partIndices.length + '分片)') : (' · SIM #' + m.index));
				var metaActions = [E('span', {}, (m.time || '未知时间') + simTag)];
				if (partIndices.length > 0) {
					var delBtn = E('button', {
						'type': 'button',
						'class': 'zf-btn zf-btn-sm',
						'style': 'padding:2px 7px;font-size:11px',
						'click': function() {
							var desc = partIndices.length > 1
								? ('确定删除长短信的全部 ' + partIndices.length + ' 个 SIM 分片 (#' + partIndices.join(', #') + ') 吗？')
								: ('确定删除 SIM 槽位 #' + m.index + ' 的这条短信吗？');
							api.confirmModal('删除 SIM 短信', desc, '删除后无法从 SIM 卡恢复。', '确认删除', true)
								.then(function(ok) {
									if (!ok) return;
									return api.sms('delete', { indices: partIndices }).then(function(r) {
										if (r && r.ok) {
											setBanner('已删除短信 #' + partIndices.join(','), 'is-ok');
											return refreshSms();
										}
										setBanner('删除失败：' + (r && r.error || '未知错误'), 'is-err');
									});
								});
						}
					}, '删除');
					metaActions.push(delBtn);
				}
				bubbleChildren.push(E('div', { 'class': 'zf-bubble-meta' }, metaActions));

				chatBodyEl.appendChild(E('div', { 'class': 'zf-bubble ' + (isSent ? 'is-sent' : 'is-recv') }, bubbleChildren));
			});
			chatBodyEl.scrollTop = chatBodyEl.scrollHeight;
		}

		function refreshSms() {
			btnRefreshSms.disabled = true;
			return api.sms('list').then(function(r) {
				btnRefreshSms.disabled = false;
				if (r && r.ok) {
					state.entries = Array.isArray(r.entries) ? r.entries : [];
					state.storage = r.storage || null;
					renderAllThreads();
				} else {
					setBanner('刷新短信失败：' + (r && r.error || '未知错误'), 'is-err');
				}
			});
		}

		btnRefreshSms.addEventListener('click', refreshSms);
		btnPruneOld.addEventListener('click', function() {
			var keep = Number(selPruneKeep.value || 20);
			var indexed = state.entries.filter(function(e) { return e && e.index != null; });
			if (indexed.length <= keep) {
				setBanner('当前 SIM 卡仅 ' + indexed.length + ' 条短信，未超过保留上限 (' + keep + ' 条)，无需清理。', 'is-ok');
				return;
			}
			var sorted = indexed.slice().sort(function(a, b) {
				var ta = String(a.time || '');
				var tb = String(b.time || '');
				if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
				return Number(a.index || 0) - Number(b.index || 0);
			});
			var toDelete = [];
			sorted.slice(0, sorted.length - keep).forEach(function(e) {
				if (Array.isArray(e.parts) && e.parts.length) {
					e.parts.forEach(function(p) { toDelete.push(Number(p)); });
				} else {
					toDelete.push(Number(e.index));
				}
			});
			api.confirmModal(
				'清理 SIM 卡旧短信',
				'将删除最旧的 ' + toDelete.length + ' 条 SIM 卡短信，保留最新的 ' + keep + ' 条。',
				'删除后无法从 SIM 卡恢复（本地发件归档不受影响）。',
				'确认清理',
				true
			).then(function(ok) {
				if (!ok) return;
				btnPruneOld.disabled = true;
				return api.sms('delete', { indices: toDelete }).then(function(r) {
					btnPruneOld.disabled = false;
					if (r && r.ok) {
						setBanner('✓ 已清理 ' + (r.deleted || toDelete.length) + ' 条旧短信，释放 SIM 卡存储空间。', 'is-ok');
						return refreshSms();
					}
					setBanner('清理旧短信失败：' + (r && r.error || '未知错误'), 'is-err');
				});
			});
		});
		btnNewChat.addEventListener('click', function() {
			state.composingNew = true;
			state.selected = '';
			toInput.value = '';
			renderAllThreads();
			toInput.focus();
		});

		btnSaveSmsc.addEventListener('click', function() {
			var num = smscInput.value.trim();
			if (!num) {
				setBanner('请输入有效的短信中心号码（如 +8613800100500）', 'is-warn');
				return;
			}
			btnSaveSmsc.disabled = true;
			api.sms('set_smsc', { number: num }).then(function(r) {
				btnSaveSmsc.disabled = false;
				if (r && r.ok)
					setBanner('短信中心号码已更新为 ' + num, 'is-ok');
				else
					setBanner('设置短信中心失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		btnClearThread.addEventListener('click', function() {
			var num = state.selected;
			var indices = [];
			state.entries
				.filter(function(e) { return normalizeNumber(e.number) === num && e.index != null; })
				.forEach(function(e) {
					if (Array.isArray(e.parts) && e.parts.length) {
						e.parts.forEach(function(p) { indices.push(Number(p)); });
					} else {
						indices.push(Number(e.index));
					}
				});
			if (!indices.length) return;
			api.confirmModal('清空会话 SIM 短信', '将从 SIM 卡删除与 ' + num + ' 关联的 ' + indices.length + ' 条短信。', '此操作不可撤销。', '全部删除', true)
				.then(function(ok) {
					if (!ok) return;
					return api.sms('delete', { indices: indices }).then(function(r) {
						if (r && r.ok) {
							setBanner('已删除 ' + (r.deleted || 0) + ' 条短信', 'is-ok');
							state.selected = '';
							return refreshSms();
						}
						setBanner('批量删除失败：' + (r && r.error || '未知错误'), 'is-err');
					});
				});
		});

		btnSend.addEventListener('click', function() {
			var dest = toInput.value.trim();
			var text = msgInput.value.trim();
			if (!dest || !text) {
				setBanner('请填写收件人号码和短信内容', 'is-warn');
				return;
			}
			btnSend.disabled = true;
			setBanner('正在经 PDU 模式提交短信至模组…', '');
			api.sms('send', { destination: dest, message: text, dedup_key: dest + '|' + Date.now() }).then(function(r) {
				btnSend.disabled = false;
				if (r && r.ok && r.outcome === 'accepted') {
					msgInput.value = '';
					counterEl.textContent = 'GSM-7 · 0 / 160';
					state.composingNew = false;
					state.selected = dest;
					delete state.archiveByNum[dest];
					setBanner('短信发送成功（' + (r.message || '模组已确认提交') + '）', 'is-ok');
					loadArchiveFor(dest);
					return refreshSms();
				}
				var msg = (r && (r.message || r.error)) || '发送失败';
				setBanner('短信发送异常（' + (r && r.outcome ? r.outcome : 'error') + '）：' + msg, 'is-err');
			});
		});

		var splitCard = E('div', { 'class': 'zf-sms-layout' }, [
			E('div', { 'class': 'zf-subcard' }, [
				E('div', { 'class': 'zf-subcard-head' }, [
					E('strong', {}, '会话列表'),
					threadCountPill
				]),
				E('div', { 'class': 'zf-subcard-body' }, [filterBarEl, threadListEl])
			]),
			E('div', { 'class': 'zf-subcard' }, [
				E('div', { 'class': 'zf-subcard-head' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [chatTitleEl, chatSubEl]),
					btnClearThread
				]),
				E('div', { 'class': 'zf-subcard-body' }, [chatBodyEl]),
				E('div', { 'class': 'zf-subcard-foot', 'style': 'flex-direction:column;align-items:stretch;gap:8px' }, [
					E('div', { 'class': 'zf-form-grid', 'style': 'grid-template-columns:1fr' }, [
						toInput,
						msgInput
					]),
					E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap' }, [
						counterEl,
						btnSend
					])
				])
			])
		]);

		/* ---- Webhook SMS Forwarding & 5G Ops Alerts Card ---- */
		var whEnable = E('input', { 'type': 'checkbox', 'checked': !!cfg.webhook_enable });
		var whAlertNet = E('input', { 'type': 'checkbox', 'checked': !!cfg.webhook_alert_net });
		var whAlertQuota = E('input', { 'type': 'checkbox', 'checked': !!cfg.webhook_alert_quota });
		var whAlertTemp = E('input', { 'type': 'checkbox', 'checked': !!cfg.webhook_alert_temp });
		var chkAutoPrune = E('input', { 'type': 'checkbox', 'checked': !!cfg.sms_auto_prune });
		var whType = E('select', { 'class': 'zf-select' }, [
			E('option', { 'value': 'feishu' }, '飞书机器人 (Feishu Webhook)'),
			E('option', { 'value': 'wecom' }, '企业微信机器人 (WeCom Webhook)'),
			E('option', { 'value': 'telegram' }, 'Telegram Bot API'),
			E('option', { 'value': 'bark' }, 'Bark 推送 (iOS)'),
			E('option', { 'value': 'custom' }, '自定义 JSON Webhook')
		]);
		whType.value = cfg.webhook_type || 'custom';

		var hasWhSecret = !!cfg.has_webhook_secret;
		var whUrl = E('input', { 'class': 'zf-input zf-mono', 'value': cfg.webhook_url || '', 'placeholder': 'https://open.feishu.cn/open-apis/bot/v2/hook/...' });
		var whSecret = E('input', { 'type': 'password', 'class': 'zf-input zf-mono', 'value': '', 'placeholder': hasWhSecret ? '已保存密钥（留空保持不变）' : '可选：飞书签名密钥 / Bearer Token / Telegram Chat ID' });
		var chkClearWhSecret = E('input', { 'type': 'checkbox' });
		var clearWhSecretWrap = E('label', { 'style': 'display:' + (hasWhSecret ? 'inline-flex' : 'none') + ';align-items:center;gap:6px;margin-top:4px;font-size:11.5px;color:var(--zf-muted);cursor:pointer' }, [
			chkClearWhSecret,
			'清除已保存密钥'
		]);
		var whSecretLbl = E('label', {}, '附加参数 / Secret / Chat ID');

		function updateWebhookHints() {
			var t = whType.value;
			if (t === 'feishu') {
				whUrl.placeholder = 'https://open.feishu.cn/open-apis/bot/v2/hook/xxxxxxxx';
				whSecretLbl.textContent = '飞书可选签名密钥 Secret（纯 Rust HMAC-SHA256 加签）';
			} else if (t === 'wecom') {
				whUrl.placeholder = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxx';
				whSecretLbl.textContent = '可选鉴权 Header（企业微信一般留空）';
			} else if (t === 'telegram') {
				whUrl.placeholder = 'https://api.telegram.org/bot<TOKEN>/sendMessage';
				whSecretLbl.textContent = 'Telegram Chat ID（必填，如 123456789）';
			} else if (t === 'bark') {
				whUrl.placeholder = 'https://api.day.app/<YOUR_KEY>';
				whSecretLbl.textContent = 'Bark 可选分组 / Token（留空即可）';
			} else {
				whUrl.placeholder = 'https://example.com/hook/sms';
				whSecretLbl.textContent = '可选 Authorization Token（将以 Bearer 附带）';
			}
			whSecret.placeholder = hasWhSecret ? '已保存密钥（留空保持不变）' : '可选：密钥 / Token / Chat ID';
		}
		whType.addEventListener('change', updateWebhookHints);
		updateWebhookHints();

		function buildWebhookPairs() {
			var pairs = [
				['webhook_enable', whEnable.checked ? '1' : '0'],
				['webhook_type', whType.value],
				['webhook_url', whUrl.value.trim()],
				['webhook_alert_net', whAlertNet.checked ? '1' : '0'],
				['webhook_alert_quota', whAlertQuota.checked ? '1' : '0'],
				['webhook_alert_temp', whAlertTemp.checked ? '1' : '0'],
				['sms_auto_prune', chkAutoPrune.checked ? '1' : '0']
			];
			if (chkClearWhSecret.checked) {
				pairs.push(['clear_webhook_secret', '1']);
			} else if (whSecret.value.trim() !== '') {
				pairs.push(['webhook_secret', whSecret.value.trim()]);
			}
			return pairs;
		}

		function syncWhSecretAfterSave() {
			if (chkClearWhSecret.checked) {
				hasWhSecret = false;
				chkClearWhSecret.checked = false;
				whSecret.value = '';
				clearWhSecretWrap.style.display = 'none';
			} else if (whSecret.value.trim() !== '') {
				hasWhSecret = true;
				whSecret.value = '';
				clearWhSecretWrap.style.display = 'inline-flex';
			}
			updateWebhookHints();
		}

		var btnSaveWh = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-primary' }, '保存转发配置');
		var btnTestWh = E('button', { 'type': 'button', 'class': 'zf-btn zf-btn-ok' }, '发送测试推送');

		btnSaveWh.addEventListener('click', function() {
			btnSaveWh.disabled = true;
			api.setBatch(buildWebhookPairs()).then(function(r) {
				btnSaveWh.disabled = false;
				if (r && r.ok !== false) {
					syncWhSecretAfterSave();
					setBanner('Webhook 短信转发与 5G 运维告警配置已保存并热生效', 'is-ok');
				} else {
					setBanner('保存转发配置失败：' + (r && r.error || '未知错误'), 'is-err');
				}
			});
		});

		btnTestWh.addEventListener('click', function() {
			btnTestWh.disabled = true;
			setBanner('正在先保存配置并发送测试 Webhook 推送…', '');
			api.setBatch(buildWebhookPairs()).then(function(sr) {
				if (!sr || sr.ok === false) return sr;
				syncWhSecretAfterSave();
				return api.webhookTest();
			}).then(function(r) {
				btnTestWh.disabled = false;
				if (r && r.ok)
					setBanner('测试推送成功：' + (r.response || r.message || '目标服务器已接收'), 'is-ok');
				else
					setBanner('测试推送失败：' + (r && r.error || '未知错误'), 'is-err');
			});
		});

		var webhookCard = E('div', { 'class': 'zf-subcard' }, [
			E('div', { 'class': 'zf-subcard-head' }, [
				E('strong', {}, 'Webhook 推送中心（新短信转发 + 5G 运维告警）'),
				E('span', { 'class': 'zf-pill ' + (cfg.webhook_enable ? 'is-ok' : '') }, cfg.webhook_enable ? '已开启' : '未开启')
			]),
			E('div', { 'class': 'zf-subcard-body' }, [
				E('div', { 'class': 'zf-toggle-row' }, [
					E('div', {}, [
						E('div', { 'style': 'font-weight:600' }, '启用 Webhook 推送总开关（含新短信转发）'),
						E('div', { 'style': 'font-size:12px;color:var(--zf-muted)' }, '守护进程每 60 秒比对 SIM 新收短信并去重转发（自动高亮验证码、支持长短信重组）；也可勾选下方 5G 运维事件推送')
					]),
					api.makeToggle(whEnable)
				]),
				E('div', { 'class': 'zf-toggle-grid' }, [
					E('div', { 'class': 'zf-toggle-item' }, [
						E('span', {}, '5G 断网 / 回落 4G 告警'),
						api.makeToggle(whAlertNet)
					]),
					E('div', { 'class': 'zf-toggle-item' }, [
						E('span', {}, '月流量 80% / 100% 配额预警'),
						api.makeToggle(whAlertQuota)
					]),
					E('div', { 'class': 'zf-toggle-item' }, [
						E('span', {}, '模组 ≥80°C 高温预警'),
						api.makeToggle(whAlertTemp)
					]),
					E('div', { 'class': 'zf-toggle-item' }, [
						E('span', {}, 'SIM 满载 (≥90%) 自动清理最旧已读短信'),
						api.makeToggle(chkAutoPrune)
					])
				]),
				E('div', { 'class': 'zf-form-grid' }, [
					E('div', { 'class': 'zf-field' }, [E('label', {}, '推送通道类型'), whType]),
					E('div', { 'class': 'zf-field' }, [whSecretLbl, whSecret, clearWhSecretWrap]),
					E('div', { 'class': 'zf-field', 'style': 'grid-column:1 / -1' }, [E('label', {}, 'Webhook URL'), whUrl])
				])
			]),
			E('div', { 'class': 'zf-subcard-foot' }, [
				E('span', { 'style': 'font-size:12px;color:var(--zf-muted)' }, '脱敏导出与诊断日志不会泄露 Webhook 密钥'),
				E('div', { 'class': 'zf-actions' }, [btnTestWh, btnSaveWh])
			])
		]);

		renderAllThreads();

		return E('div', { 'class': 'zf-page' }, [
			bannerEl,
			topBar,
			splitCard,
			webhookCard
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
