'use strict';

if (!window.__tabAudioAnalyzerLoaded) {
  window.__tabAudioAnalyzerLoaded = true;

  // ── Constants ──────────────────────────────────────────────────────────────
  const MIN_DB        = -40;
  const MAX_DB        = 0;
  const RED_DB        = -6;
  const PEAK_HOLD_MS  = 2000;
  const DECAY_PER_S   = 22;    // dB / second for meters
  const CORR_DECAY    = 0.92;  // per-frame smoothing for correlation

  // ── Live state ─────────────────────────────────────────────────────────────
  let isVisible   = false;
  let lastTs      = 0;
  let rafId       = null;

  let inL   = MIN_DB, inR   = MIN_DB;   // latest from offscreen
  let dispL = MIN_DB, dispR = MIN_DB;   // displayed value (decaying)
  let holdL = MIN_DB, holdR = MIN_DB;   // peak hold
  let holdTL = 0, holdTR = 0;
  let phasePoints  = [];
  let corrRaw      = 0;   // latest correlation sample
  let corrDisplay  = 0;   // smoothed display value

  // ── Shadow DOM ─────────────────────────────────────────────────────────────
  const host = document.createElement('div');
  Object.assign(host.style, {
    position: 'fixed', top: '18px', left: '50%',
    transform: 'translateX(-50%)',
    zIndex: '2147483647', display: 'none'
  });
  const shadow = host.attachShadow({ mode: 'open' });

  // ─────────────────────────────────────────────────────────────────────────
  shadow.innerHTML = `
<style>
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

.panel {
  width: 800px;
  min-width: 500px;
  min-height: 140px;
  resize: both;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #131313;
  border: 1px solid #383838;
  border-radius: 8px;
  box-shadow: 0 10px 40px rgba(0,0,0,.95), 0 0 0 1px rgba(255,255,255,.04);
  user-select: none;
  font-family: 'SF Mono','Consolas','Courier New',monospace;
}

/* ─── Title bar ─── */
.titlebar {
  height: 30px;
  flex-shrink: 0;
  background: linear-gradient(180deg,#252525,#1c1c1c);
  border-bottom: 1px solid #333;
  display: flex;
  align-items: center;
  padding: 0 10px;
  gap: 8px;
  cursor: move;
}
.rec-dot {
  width:9px; height:9px; border-radius:50%;
  background:#2a2a2a; border:1px solid #404040;
  flex-shrink:0; transition:background .3s,box-shadow .3s;
}
.rec-dot.active { background:#ff3b3b; box-shadow:0 0 7px rgba(255,60,60,.8); }
.title-text { flex:1; color:#777; font-size:10px; letter-spacing:1.5px; }
.close-btn {
  width:16px; height:16px; border-radius:50%;
  background:#8b1010; border:none; color:transparent;
  cursor:pointer; font-size:9px; text-align:center; line-height:16px;
  padding:0; flex-shrink:0; transition:background .15s,color .15s;
}
.close-btn:hover { background:#e74c3c; color:#fff; }

/* ─── Main row ─── */
.content {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
}

/* ─── Meters column ─── */
.meters-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 10px 12px 8px 12px;
  gap: 6px;
}

/* Each channel row: label + canvas + readout */
.meter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;        /* ← fixed, reliable height */
}
.ch { width:10px; flex-shrink:0; font-size:10px; font-weight:700; color:#555; text-align:center; }
.meter-cv {
  flex: 1;
  height: 28px;        /* must match .meter-row height */
  display: block;
  border-radius: 3px;
}
.dbval {
  width:58px; flex-shrink:0;
  font-size:10px; color:#777; text-align:right; letter-spacing:.3px;
}

/* Scale strip */
.scale-wrap { padding: 0 70px 0 18px; }
.scale-cv   { display:block; width:100%; height:16px; }

/* ─── Goniometer column ─── */
.goniot-col {
  flex-shrink: 0;
  width: 170px;
  min-width: 90px;
  border-left: 1px solid #262626;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 8px 6px;
  gap: 5px;
}
.goniot-label,
.corr-label {
  font-size: 8px;
  letter-spacing: 1.4px;
  color: #444;
  flex-shrink: 0;
}
.goniot-cv { display:block; border-radius:3px; }

/* Correlation meter */
.corr-cv   { display:block; border-radius:3px; }
</style>

<div class="panel" id="panel">
  <div class="titlebar" id="titlebar">
    <div class="rec-dot" id="rec-dot"></div>
    <span class="title-text">TAB AUDIO ANALYZER</span>
    <button class="close-btn" id="close-btn">✕</button>
  </div>
  <div class="content">

    <!-- Meters -->
    <div class="meters-col">
      <div class="meter-row">
        <span class="ch">L</span>
        <canvas class="meter-cv" id="cvL" height="28"></canvas>
        <span class="dbval" id="dbL">—</span>
      </div>
      <div class="meter-row">
        <span class="ch">R</span>
        <canvas class="meter-cv" id="cvR" height="28"></canvas>
        <span class="dbval" id="dbR">—</span>
      </div>
      <div class="scale-wrap">
        <canvas class="scale-cv" id="cvScale"></canvas>
      </div>
    </div>

    <!-- Goniometer + Correlation -->
    <div class="goniot-col" id="goniotCol">
      <span class="goniot-label">GONIOMETER</span>
      <canvas class="goniot-cv" id="cvGoniot"></canvas>
      <span class="corr-label">CORRELATION</span>
      <canvas class="corr-cv"   id="cvCorr" height="20"></canvas>
    </div>

  </div>
</div>`;

  document.documentElement.appendChild(host);

  // ── Element refs ───────────────────────────────────────────────────────────
  const panelEl   = shadow.getElementById('panel');
  const recDot    = shadow.getElementById('rec-dot');
  const cvL       = shadow.getElementById('cvL');
  const cvR       = shadow.getElementById('cvR');
  const cvScale   = shadow.getElementById('cvScale');
  const cvGoniot  = shadow.getElementById('cvGoniot');
  const cvCorr    = shadow.getElementById('cvCorr');
  const goniotCol = shadow.getElementById('goniotCol');
  const dbL       = shadow.getElementById('dbL');
  const dbR       = shadow.getElementById('dbR');

  const ctxL      = cvL.getContext('2d');
  const ctxR      = cvR.getContext('2d');
  const ctxScale  = cvScale.getContext('2d');
  const ctxGoniot = cvGoniot.getContext('2d');
  const ctxCorr   = cvCorr.getContext('2d');

  // ── Drag ───────────────────────────────────────────────────────────────────
  let dragging = false, dX0, dY0, hX0, hY0;
  shadow.getElementById('titlebar').addEventListener('mousedown', e => {
    if (e.target.id === 'close-btn') return;
    dragging = true;
    const r = host.getBoundingClientRect();
    hX0 = r.left; hY0 = r.top; dX0 = e.clientX; dY0 = e.clientY;
    e.preventDefault();
  });
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    host.style.left      = (hX0 + e.clientX - dX0) + 'px';
    host.style.top       = (hY0 + e.clientY - dY0) + 'px';
    host.style.transform = 'none';
  });
  document.addEventListener('mouseup', () => { dragging = false; });
  shadow.getElementById('close-btn').addEventListener('click', () => {
    hide();
    chrome.runtime.sendMessage({ type: 'USER_CLOSED_OVERLAY' }).catch(() => {});
  });

  // ── Canvas sizing ──────────────────────────────────────────────────────────
  // Meters: only width is dynamic; height is fixed at 28px (CSS)
  function syncMeterWidth(cv) {
    const r = cv.getBoundingClientRect();
    const w = Math.round(r.width);
    if (w > 0 && cv.width !== w) { cv.width = w; }
  }

  function syncScale() {
    const r = cvScale.getBoundingClientRect();
    const w = Math.round(r.width);
    if (w > 0 && cvScale.width !== w) {
      cvScale.width  = w;
      cvScale.height = 16;
      drawScale();
    }
  }

  // Goniometer: square, fills available section space
  function syncGoniot() {
    const r   = goniotCol.getBoundingClientRect();
    // Reserve space for 2 labels (≈14px each) + corr canvas (20px) + gaps (≈20px)
    const avail = Math.max(50, Math.round(Math.min(r.width, r.height) - 70));
    if (cvGoniot.width !== avail || cvGoniot.height !== avail) {
      cvGoniot.width  = avail;
      cvGoniot.height = avail;
      ctxGoniot.fillStyle = '#000';
      ctxGoniot.fillRect(0, 0, avail, avail);
    }
    // Correlation meter width = goniometer width
    const cw = Math.round(r.width - 12); // 6px padding × 2
    if (cw > 0 && cvCorr.width !== cw) { cvCorr.width = cw; }
  }

  // Observe panel resizes (CSS resize drag)
  new ResizeObserver(() => {
    syncMeterWidth(cvL);
    syncMeterWidth(cvR);
    syncScale();
    syncGoniot();
  }).observe(panelEl);

  // ── Scale drawing ──────────────────────────────────────────────────────────
  const dbToFrac = db => Math.max(0, Math.min(1, (db - MIN_DB) / (MAX_DB - MIN_DB)));

  function drawScale() {
    const W = cvScale.width, H = 16;
    ctxScale.clearRect(0, 0, W, H);
    ctxScale.textAlign    = 'center';
    ctxScale.textBaseline = 'top';
    ctxScale.font         = `9px 'SF Mono',Consolas,monospace`;
    for (const db of [-40, -30, -20, -12, -9, -6, -3, 0]) {
      const x   = dbToFrac(db) * W;
      const red = db >= RED_DB;
      ctxScale.fillStyle = red ? '#552222' : '#2d422d';
      ctxScale.fillRect(x - 0.5, 0, 1, 4);
      ctxScale.fillStyle = red ? '#bb5555' : '#567856';
      ctxScale.fillText(db === 0 ? '0' : String(db), x, 5);
    }
  }

  // ── Meter bar drawing ──────────────────────────────────────────────────────
  function drawMeter(ctx, W, H, db, peakDb) {
    ctx.clearRect(0, 0, W, H);

    const redX = dbToFrac(RED_DB) * W;
    const levX = dbToFrac(db)     * W;

    // ── Ghost background (always visible, shows scale) ─────────────────────
    // Dark green zone (safe)
    ctx.fillStyle = '#0a180a';
    ctx.fillRect(0, 0, redX, H);
    // Dark red zone (danger)
    ctx.fillStyle = '#1a0808';
    ctx.fillRect(redX, 0, W - redX, H);

    // ── Active level ────────────────────────────────────────────────────────
    if (levX > 0) {
      // Green segment
      const gEnd = Math.min(levX, redX);
      const g = ctx.createLinearGradient(0, 0, redX, 0);
      g.addColorStop(0,    '#0d2b0d');
      g.addColorStop(0.55, '#0e9f0e');
      g.addColorStop(1,    '#22dd22');
      ctx.fillStyle = g;
      ctx.fillRect(1, 1, gEnd - 1, H - 2);
    }
    if (levX > redX) {
      // Red segment
      const g = ctx.createLinearGradient(redX, 0, W, 0);
      g.addColorStop(0, '#cc1111');
      g.addColorStop(1, '#ff2020');
      ctx.fillStyle = g;
      ctx.fillRect(redX, 1, levX - redX, H - 2);
    }

    // Divider at -6 dB
    ctx.fillStyle = '#000';
    ctx.fillRect(redX - 0.5, 0, 1, H);

    // ── Tick marks ──────────────────────────────────────────────────────────
    for (const d of [-30, -20, -12]) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(dbToFrac(d) * W - 0.5, 0, 1, H);
    }

    // ── Peak-hold line ───────────────────────────────────────────────────────
    if (peakDb > MIN_DB) {
      const px = dbToFrac(peakDb) * W;
      ctx.fillStyle = peakDb >= RED_DB ? '#ff7070' : '#70ff70';
      ctx.fillRect(Math.max(0, px - 1), 0, 2, H);
    }

    // Outer border
    ctx.strokeStyle = '#282828';
    ctx.lineWidth   = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, H - 1);
  }

  // ── Goniometer ─────────────────────────────────────────────────────────────
  function drawGoniometer(points) {
    const W = cvGoniot.width, H = cvGoniot.height;
    if (!W || !H) return;
    const cx = W / 2, cy = H / 2;
    const R  = Math.min(cx, cy) - 3;

    // Trail fade
    ctxGoniot.fillStyle = 'rgba(0,0,0,0.14)';
    ctxGoniot.fillRect(0, 0, W, H);

    // Outer circle
    ctxGoniot.strokeStyle = '#282828';
    ctxGoniot.lineWidth   = 1;
    ctxGoniot.beginPath();
    ctxGoniot.arc(cx, cy, R, 0, Math.PI * 2);
    ctxGoniot.stroke();

    // Cross
    ctxGoniot.strokeStyle = '#222';
    ctxGoniot.beginPath();
    ctxGoniot.moveTo(cx, cy - R); ctxGoniot.lineTo(cx, cy + R);
    ctxGoniot.moveTo(cx - R, cy); ctxGoniot.lineTo(cx + R, cy);
    ctxGoniot.stroke();

    // Mono diagonal reference
    ctxGoniot.strokeStyle = '#1a3322';
    ctxGoniot.beginPath();
    ctxGoniot.moveTo(cx - R * .72, cy + R * .72);
    ctxGoniot.lineTo(cx + R * .72, cy - R * .72);
    ctxGoniot.stroke();

    // Axis labels
    const fs = Math.max(7, Math.round(R * 0.11));
    ctxGoniot.font      = `${fs}px monospace`;
    ctxGoniot.fillStyle = '#3a3a3a';
    ctxGoniot.textAlign = 'center';
    ctxGoniot.fillText('+', cx,        cy - R + fs + 1);
    ctxGoniot.fillText('L', cx - R + fs, cy + 3);
    ctxGoniot.fillText('R', cx + R - fs, cy + 3);

    // M/S Lissajous  (X = Side = L−R, Y = Mid = L+R)
    const scale = R * 0.94;
    ctxGoniot.fillStyle = '#00ee77';
    for (let i = 0; i + 1 < points.length; i += 2) {
      const l = points[i], r = points[i + 1];
      const px = cx + (l - r) * 0.5 * scale;
      const py = cy - (l + r) * 0.5 * scale;
      if (px >= 0 && px <= W && py >= 0 && py <= H) {
        ctxGoniot.fillRect(px - .5, py - .5, 1.5, 1.5);
      }
    }
  }

  // ── Correlation meter ──────────────────────────────────────────────────────
  // corr: -1 (out-of-phase) … 0 (uncorrelated) … +1 (in-phase / mono)
  function drawCorr(ctx, W, H, corr) {
    ctx.clearRect(0, 0, W, H);

    // Background gradient: red → dark → green
    const bg = ctx.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0,    '#1c0505');
    bg.addColorStop(0.5,  '#1c1005');
    bg.addColorStop(1,    '#051c05');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Active fill from center to value
    const cx   = W / 2;
    const valX = ((corr + 1) / 2) * W;   // map -1…+1 → 0…W

    if (corr >= 0) {
      // positive: green fill from center rightward
      const g = ctx.createLinearGradient(cx, 0, W, 0);
      g.addColorStop(0, '#226622');
      g.addColorStop(1, '#22dd22');
      ctx.fillStyle = g;
      ctx.fillRect(cx, 1, valX - cx, H - 2);
    } else {
      // negative: amber/red fill from valX to center
      const g = ctx.createLinearGradient(0, 0, cx, 0);
      g.addColorStop(0, '#dd2222');
      g.addColorStop(1, '#886611');
      ctx.fillStyle = g;
      ctx.fillRect(valX, 1, cx - valX, H - 2);
    }

    // Center line
    ctx.fillStyle = '#444';
    ctx.fillRect(cx - 0.5, 0, 1, H);

    // Indicator tick
    ctx.fillStyle = corr >= 0 ? '#88ff88' : (corr > -0.5 ? '#ffcc44' : '#ff6666');
    ctx.fillRect(Math.max(0, valX - 1), 0, 2, H);

    // Scale labels: -1  0  +1
    ctx.font      = `8px monospace`;
    ctx.fillStyle = '#444';
    ctx.textAlign = 'left';   ctx.fillText('-1', 2,     H - 1);
    ctx.textAlign = 'center'; ctx.fillText('0',  cx,    H - 1);
    ctx.textAlign = 'right';  ctx.fillText('+1', W - 2, H - 1);

    // Outer border
    ctx.strokeStyle = '#282828';
    ctx.lineWidth   = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, H - 1);
  }

  // ── Draw loop ──────────────────────────────────────────────────────────────
  function drawFrame(ts) {
    if (!isVisible) return;

    if (lastTs === 0) lastTs = ts;
    const dt    = Math.min((ts - lastTs) / 1000, 0.1);
    lastTs      = ts;
    const now   = Date.now();
    const decay = DECAY_PER_S * dt;

    // Meters: decay toward incoming level
    dispL = Math.max(inL, dispL - decay);
    dispR = Math.max(inR, dispR - decay);

    // Peak hold
    if (now - holdTL > PEAK_HOLD_MS) holdL = Math.max(holdL - decay * .6, dispL);
    if (now - holdTR > PEAK_HOLD_MS) holdR = Math.max(holdR - decay * .6, dispR);

    // Correlation: exponential smoothing toward latest raw value
    corrDisplay += (corrRaw - corrDisplay) * (1 - CORR_DECAY);

    // Sync canvas widths (cheap, only triggers if resized)
    syncMeterWidth(cvL);
    syncMeterWidth(cvR);

    // Draw meters
    if (cvL.width > 0) {
      drawMeter(ctxL, cvL.width, cvL.height, dispL, holdL);
      drawMeter(ctxR, cvR.width, cvR.height, dispR, holdR);
    }

    // Draw goniometer
    drawGoniometer(phasePoints);

    // Draw correlation
    if (cvCorr.width > 0) {
      drawCorr(ctxCorr, cvCorr.width, cvCorr.height, corrDisplay);
    }

    // Text readouts
    dbL.textContent = dispL <= MIN_DB + 0.5
      ? ' -∞ dB' : (dispL >= 0 ? '+' : '') + dispL.toFixed(1) + ' dB';
    dbR.textContent = dispR <= MIN_DB + 0.5
      ? ' -∞ dB' : (dispR >= 0 ? '+' : '') + dispR.toFixed(1) + ' dB';

    rafId = requestAnimationFrame(drawFrame);
  }

  // ── Show / hide ────────────────────────────────────────────────────────────
  function show() {
    isVisible = true;
    host.style.display = 'block';
    recDot.classList.add('active');

    // Two rAF cycles to ensure layout is fully computed before reading sizes
    requestAnimationFrame(() => requestAnimationFrame(() => {
      syncMeterWidth(cvL);
      syncMeterWidth(cvR);
      syncScale();
      syncGoniot();

      // Black fill on goniometer
      ctxGoniot.fillStyle = '#000';
      ctxGoniot.fillRect(0, 0, cvGoniot.width || 140, cvGoniot.height || 140);

      lastTs = 0;
      rafId  = requestAnimationFrame(drawFrame);
    }));
  }

  function hide() {
    isVisible = false;
    host.style.display = 'none';
    recDot.classList.remove('active');
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    inL = inR = dispL = dispR = holdL = holdR = MIN_DB;
    holdTL = holdTR = 0;
    phasePoints  = [];
    corrRaw = corrDisplay = 0;
    lastTs  = 0;
  }

  // ── Messages ───────────────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg) => {
    switch (msg.type) {
      case 'SHOW_OVERLAY': show(); break;
      case 'HIDE_OVERLAY': hide(); break;
      case 'AUDIO_DATA': {
        inL = Math.max(msg.dbL, MIN_DB);
        inR = Math.max(msg.dbR, MIN_DB);
        const now = Date.now();
        if (inL >= holdL) { holdL = inL; holdTL = now; }
        if (inR >= holdR) { holdR = inR; holdTR = now; }
        phasePoints = msg.phaseData || [];
        corrRaw     = msg.corr ?? 0;
        break;
      }
    }
  });

} // end guard
