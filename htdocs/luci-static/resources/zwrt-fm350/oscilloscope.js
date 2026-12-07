'use strict';
'require baseclass';

/* 轻量 HiDPI Canvas 5 分钟射频 / 温升 / 速率示波器 */

function createOscilloscope(containerEl, tipEl) {
	var canvas = document.createElement('canvas');
	canvas.className = 'zf-scope-canvas';
	containerEl.appendChild(canvas);

	var samples = [];
	var hoverIdx = -1;

	function normRsrp(v) {
		if (v == null) return null;
		return Math.max(0, Math.min(1, (v - (-130)) / ((-55) - (-130))));
	}
	function normSinr(v) {
		if (v == null) return null;
		return Math.max(0, Math.min(1, (v - (-10)) / (35 - (-10))));
	}
	function normTemp(v) {
		if (v == null) return null;
		return Math.max(0, Math.min(1, (v - 20) / (85 - 20)));
	}

	function drawSeries(ctx, w, h, pad, pts, color, fillAlpha) {
		var started = false;
		ctx.save();
		ctx.beginPath();
		var firstX = 0, lastX = 0;
		for (var i = 0; i < pts.length; i++) {
			var p = pts[i];
			if (p === null) continue;
			var x = pad.l + (pts.length > 1 ? (i / (pts.length - 1)) : 1) * (w - pad.l - pad.r);
			var y = pad.t + (1 - p) * (h - pad.t - pad.b);
			if (!started) {
				ctx.moveTo(x, y);
				firstX = x;
				started = true;
			} else {
				ctx.lineTo(x, y);
			}
			lastX = x;
		}
		if (!started) {
			ctx.restore();
			return;
		}
		ctx.strokeStyle = color;
		ctx.lineWidth = 2;
		ctx.lineJoin = 'round';
		ctx.lineCap = 'round';
		ctx.stroke();

		if (fillAlpha > 0) {
			ctx.lineTo(lastX, h - pad.b);
			ctx.lineTo(firstX, h - pad.b);
			ctx.closePath();
			ctx.globalAlpha = fillAlpha;
			ctx.fillStyle = color;
			ctx.fill();
		}
		ctx.restore();
	}

	function render() {
		var rect = containerEl.getBoundingClientRect();
		var w = Math.max(260, Math.floor(rect.width || 600));
		var h = Math.max(180, Math.floor(rect.height || 220));
		var dpr = Math.min(2, window.devicePixelRatio || 1);
		if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
			canvas.width = w * dpr;
			canvas.height = h * dpr;
		}
		var ctx = canvas.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);

		var cs = getComputedStyle(containerEl);
		var muted = cs.getPropertyValue('--zf-muted').trim() || 'rgba(148,163,184,0.85)';
		var pad = { l: 42, r: 16, t: 16, b: 24 };

		// Grid lines
		ctx.save();
		ctx.strokeStyle = 'rgba(148,163,184,0.16)';
		ctx.fillStyle = muted;
		ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
		ctx.lineWidth = 1;
		for (var g = 0; g <= 4; g++) {
			var gy = pad.t + (g / 4) * (h - pad.t - pad.b);
			ctx.beginPath();
			ctx.moveTo(pad.l, gy);
			ctx.lineTo(w - pad.r, gy);
			ctx.stroke();
			var rsrpLbl = Math.round(-55 - g * 18.75);
			ctx.fillText(rsrpLbl + '', 6, gy + 4);
		}
		ctx.restore();

		if (!samples.length) {
			ctx.save();
			ctx.fillStyle = muted;
			ctx.font = '13px sans-serif';
			ctx.textAlign = 'center';
			ctx.fillText('正在采集实时射频与温升样本…', w / 2, h / 2);
			ctx.restore();
			return;
		}

		var rsrpPts = samples.map(function(s) { return normRsrp(s.rsrp); });
		var sinrPts = samples.map(function(s) { return normSinr(s.sinr); });
		var tempPts = samples.map(function(s) { return normTemp(s.temp_peak != null ? s.temp_peak : s.temp_modem); });

		drawSeries(ctx, w, h, pad, rsrpPts, '#3b82f6', 0.14);
		drawSeries(ctx, w, h, pad, sinrPts, '#10b981', 0.08);
		drawSeries(ctx, w, h, pad, tempPts, '#f59e0b', 0.0);

		// Bottom time axis labels
		ctx.save();
		ctx.fillStyle = muted;
		ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
		var idxs = [0, Math.floor(samples.length / 2), samples.length - 1];
		idxs.forEach(function(idx, k) {
			var s = samples[idx];
			if (!s) return;
			var x = pad.l + (samples.length > 1 ? (idx / (samples.length - 1)) : 1) * (w - pad.l - pad.r);
			var d = new Date(Number(s.ts || 0) * 1000);
			var txt = isNaN(d.getTime()) ? '' : d.toTimeString().slice(0, 8);
			ctx.textAlign = k === 0 ? 'left' : (k === 2 ? 'right' : 'center');
			ctx.fillText(txt, x, h - 7);
		});
		ctx.restore();

		// Hover crosshair
		if (hoverIdx >= 0 && hoverIdx < samples.length) {
			var hx = pad.l + (samples.length > 1 ? (hoverIdx / (samples.length - 1)) : 1) * (w - pad.l - pad.r);
			ctx.save();
			ctx.strokeStyle = 'rgba(148,163,184,0.55)';
			ctx.setLineDash([4, 3]);
			ctx.beginPath();
			ctx.moveTo(hx, pad.t);
			ctx.lineTo(hx, h - pad.b);
			ctx.stroke();
			ctx.restore();
		}
	}

	function updateHover(clientX) {
		if (!samples.length) return;
		var rect = containerEl.getBoundingClientRect();
		var rel = Math.max(0, Math.min(1, (clientX - rect.left - 42) / Math.max(1, rect.width - 58)));
		hoverIdx = Math.round(rel * (samples.length - 1));
		var s = samples[hoverIdx];
		if (!s) return;
		var d = new Date(Number(s.ts || 0) * 1000);
		var tStr = isNaN(d.getTime()) ? '' : d.toTimeString().slice(0, 8);
		tipEl.innerHTML = '';
		tipEl.appendChild(E('div', { 'class': 'zf-mono', 'style': 'font-weight:700;margin-bottom:3px' },
			tStr + (s.band ? (' · ' + s.band) : '')));
		tipEl.appendChild(E('div', {}, 'RSRP: ' + (s.rsrp != null ? s.rsrp + ' dBm' : '—') +
			'  |  SINR: ' + (s.sinr != null ? s.sinr + ' dB' : '—')));
		tipEl.appendChild(E('div', {}, '峰值温度: ' + (s.temp_peak != null ? s.temp_peak + '°C' : '—') +
			'  |  下行: ' + ((Number(s.rx_bps || 0) * 8) / 1e6).toFixed(2) + ' Mbps'));
		tipEl.style.display = 'block';
		var left = Math.min(rect.width - 220, Math.max(12, clientX - rect.left + 12));
		tipEl.style.left = left + 'px';
		tipEl.style.top = '10px';
		render();
	}

	canvas.addEventListener('mousemove', function(e) { updateHover(e.clientX); });
	canvas.addEventListener('mouseleave', function() {
		hoverIdx = -1;
		tipEl.style.display = 'none';
		render();
	});
	if (typeof ResizeObserver !== 'undefined') {
		new ResizeObserver(render).observe(containerEl);
	}

	return {
		setSamples: function(arr) {
			samples = Array.isArray(arr) ? arr : [];
			render();
		}
	};
}

return baseclass.extend({
	create: createOscilloscope
});
