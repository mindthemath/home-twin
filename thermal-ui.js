// thermal-ui.js - browser glue for thermal.mjs. build.py inlines thermal.mjs (as THERMAL) and this file into app.js at the
// /*__PLUGINS__*/ marker, just before the explorer boots, so it shares app.js's scope and can wrap its functions.
// Adds a Simulation section to the Sensors tab: the stove day runs live in the page, the heat map paints the simulated
// air (not an interpolation between sensors), sensors read that air, and the stoves glow with their output.
// An optional precomputed run (sim/example.json, `make sim`) replaces the synthetic demo.
const TH_CFG = /*__THERMAL_CFG__*/null;
const TH_DEMO = /*__THERMAL_DEMO__*/null;
const TH = { model: null, active: false, running: false, speed: 900, h: 3, pix: {}, last: 0, painted: 0, lut: null, lutKey: '' };

if (TH_DEMO) demoData = () => ({ sensors: TH_DEMO.sensors.map(s => ({ ...s })), readings: TH_DEMO.readings });

if (TH_CFG) {
  // ---- panel section (before the Time group in the Sensors tab)
  const st = document.createElement('style');
  st.textContent = `
#sim-grp .sim-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
#sim-grp select { font: 13px var(--f-ui); padding: 6px 8px; border: 1px solid var(--line); border-radius: var(--r); background: var(--panel-2); color: var(--ink); }
#sim-read { display: grid; gap: 5px; font: 12px var(--f-mono); color: var(--ink-2); font-variant-numeric: tabular-nums; }
#sim-read .clock { color: var(--ink); font-size: 13px; }
#sim-read .src { display: grid; grid-template-columns: 8.5em 1fr 6.5em; gap: 8px; align-items: center; }
#sim-read .bar { height: 7px; border-radius: 99px; background: var(--panel-2); border: 1px solid var(--line); overflow: hidden; }
#sim-read .bar i { display: block; height: 100%; background: linear-gradient(90deg, #e7a04a, #c4452e); }
#sim-read .bar.bg i { background: var(--ink-3); }
#sim-stoves { display: grid; gap: 6px; }
#sim-stoves .st { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; align-items: center; font-size: 13px; }
#sim-stoves select { grid-column: 1 / -1; min-width: 0; width: 100%; }
#sim-read .src b { font-weight: 500; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`;
  document.head.appendChild(st);
  const sec = document.createElement('section'); sec.className = 'grp'; sec.id = 'sim-grp';
  const bgSet = TH_CFG.background ? TH_CFG.background.setpoint_f : null;
  sec.innerHTML = `<h3>Simulation · wood stoves</h3>
<p class="hint">An illustrative scenario from thermal.json. Heat moves by conduction, stove radiation, and buoyant airflow. The heat map and sensors show simulated air temperatures, not measured readings. This is not an engineering or equipment-sizing tool.</p>
<div class="sim-row"><button class="btn primary" id="sim-run" type="button">Run simulation</button><button class="btn" id="sim-reset" type="button">Reset</button>
<label class="field">Speed<select id="sim-speed"><option value="300">5 min / s</option><option value="900" selected>15 min / s</option><option value="2700">45 min / s</option></select></label></div>
<div class="chips"><button class="chip" id="sim-floor" type="button" aria-pressed="true">Air at 3 ft</button><button class="chip" id="sim-ceil" type="button" aria-pressed="false">Ceiling air</button>${bgSet != null ? `<button class="chip" id="sim-bg" type="button" aria-pressed="${TH_CFG.background.on !== false}" title="Idealized uniform backup heat, not individual equipment">Backup heat ${bgSet}°F</button>` : ''}</div>
<div id="sim-stoves"></div>
<div id="sim-read"></div>`;
  $('pane-data').insertBefore(sec, $('time-grp'));

  // ---- model lifecycle
  const ensureModel = () => { if (!TH.model) { const t0 = performance.now(); TH.model = THERMAL.thCreate(HOUSE, TH_CFG); TH.model.background = TH_CFG.background ? TH_CFG.background.on !== false : false; TH.buildMs = performance.now() - t0; TH.pix = {}; stoveControls(); } return TH.model; };
  TH.ensure = ensureModel;
  function enterSim() {
    const m = ensureModel();
    if (!TH.active) {
      TH.active = true;
      const sensors = THERMAL.thSensors(HOUSE, TH_CFG, m).map(s => ({ ...s, sim: true }));
      TH.inSet = true; setSensors(sensors, [], true); TH.inSet = false;
      if (!S.heat) { S.heat = true; $('t-heat').setAttribute('aria-pressed', true); }
      const lg = TH_CFG.legend || { setpoint_f: 64, span_f: 9 }; // fit the colour ramp to the stove day (setback to warm)
      S.setpoint = lg.setpoint_f; S.span = lg.span_f; $('setpoint').value = S.setpoint; $('span').value = S.span;
      if (!S.showSensors) { S.showSensors = true; $('t-sensors').setAttribute('aria-pressed', true); sensorWraps().forEach(w => (w.visible = true)); }
    }
  }
  function exitSim() { TH.active = false; TH.running = false; glow(true); syncButtons(); }
  const _setSensors = setSensors;
  setSensors = function (sensors, readings, demo) { if (!TH.inSet && TH.active) exitSim(); return _setSensors(sensors, readings, demo); };
  const _valueOf = valueOf;
  valueOf = function (s) { if (TH.active && TH.model && s.sim) return TH.model.sample(s.level, s.position[0], s.position[1], s.position[2] ?? 4); return _valueOf(s); };
  const _paintHeat = paintHeat;
  paintHeat = function () { if (TH.active && TH.model) return thPaint(); return _paintHeat(); };
  const _build = build;
  build = function () { // house changed: rebuild the grid; keep a run going when only openings changed (same grid)
    const prev = TH.model, wasActive = TH.active, wasRunning = TH.running;
    TH.model = null; TH.active = false; TH.running = false; TH.pix = {};
    applyWindowStates(); ensureModel(); // the grid needs this viewer's open/closed windows
    if (prev && wasActive && TH.model.adopt(prev)) { TH.active = true; TH.running = wasRunning; stoveControls(); }
    syncButtons();
    const r = _build(); if (TH.active) { thPaint(); glow(); } return r;
  };

  // ---- painting: per heat-map pixel, up to four same-room cells and bilinear weights (no blending across walls)
  function pixMap(lid, h) {
    if (TH.pix[lid]) return TH.pix[lid];
    const m = TH.model, n = h.W * h.H, idx = new Int32Array(n * 4).fill(-1), wt = new Float32Array(n * 4), out = new Uint8Array(n);
    for (let j = 0; j < h.H; j++) for (let i = 0; i < h.W; i++) {
      const p = j * h.W + i, k = h.idx[p]; if (k < 0) continue;
      const x = h.x0 + (i + 0.5) / PPF, y = h.y1 - (j + 0.5) / PPF, own = m.cellAt(lid, x, y);
      if (own < 0) { out[p] = 1; continue; }                         // inside a room the sim treats as outdoors (porches)
      const room = m.cells[own].room, fx = (x - m.X0) / m.dx - 0.5, fy = (y - m.Y0) / m.dx - 0.5, i0 = Math.floor(fx), j0 = Math.floor(fy), u = fx - i0, v = fy - j0;
      let q = 0, ws = 0;
      for (const [di, dj, w] of [[0, 0, (1 - u) * (1 - v)], [1, 0, u * (1 - v)], [0, 1, (1 - u) * v], [1, 1, u * v]]) {
        const c = m.cellAt(lid, m.X0 + (i0 + di + 0.5) * m.dx, m.Y0 + (j0 + dj + 0.5) * m.dx);
        if (c < 0 || m.cells[c].room !== room || w <= 0) continue; idx[p * 4 + q] = c; wt[p * 4 + q] = w; ws += w; q++;
      }
      if (!q) { idx[p * 4] = own; wt[p * 4] = 1; } else for (let r = 0; r < q; r++) wt[p * 4 + r] /= ws;
    }
    return (TH.pix[lid] = { idx, wt, out });
  }
  function lut() { // colour lookup at 0.1 °F over the legend range (colorFor is OKLab maths, too slow per pixel)
    const key = S.setpoint + '/' + S.span + '/' + css('--neutral');
    if (TH.lutKey !== key) { const lo = S.setpoint - S.span - 1, n = Math.ceil((2 * S.span + 2) * 10) + 1, a = new Uint8Array(n * 3); for (let k = 0; k < n; k++) a.set(colorFor(lo + k / 10), k * 3); TH.lut = { lo, n, a }; TH.lutKey = key; }
    return TH.lut;
  }
  function thPaint() {
    const m = TH.model, L = lut(), To = m.outdoor();
    const col = (v) => { let k = Math.round((v - L.lo) * 10); k = k < 0 ? 0 : k >= L.n ? L.n - 1 : k; return k * 3; };
    for (const [lid, h] of Object.entries(heat)) {
      h.mesh.visible = S.heat; if (!S.heat) continue;
      h.mesh.position.y = (h.elev + S.heatH) * FT;
      const P = pixMap(lid, h), cellT = new Float32Array(m.cells.length);
      for (let c = 0; c < m.cells.length; c++) cellT[c] = m.at(c, TH.h);
      const ctx = h.canvas.getContext('2d'), img = ctx.createImageData(h.W, h.H), d = img.data, oc = col(To);
      for (let p = 0, n = h.W * h.H; p < n; p++) {
        let ci;
        if (P.out[p]) ci = oc;
        else { if (P.idx[p * 4] < 0) continue; let v = 0; for (let r = 0; r < 4; r++) { const c = P.idx[p * 4 + r]; if (c < 0) break; v += cellT[c] * P.wt[p * 4 + r]; } ci = col(v); }
        const o = p * 4; d[o] = L.a[ci]; d[o + 1] = L.a[ci + 1]; d[o + 2] = L.a[ci + 2]; d[o + 3] = 255;
      }
      ctx.putImageData(img, 0, 0); h.tex.needsUpdate = true;
    }
    const stops = []; for (let i = 0; i <= 10; i++) { const v = S.setpoint - S.span + (2 * S.span * i) / 10; const [r, g, b] = colorFor(v); stops.push(`rgb(${r} ${g} ${b}) ${i * 10}%`); }
    $('legend-bar').style.background = `linear-gradient(90deg, ${stops.join(',')})`;
    const f = (v) => (Math.round(v * 10) / 10).toString();
    $('legend-ticks').innerHTML = `<span>≤${f(S.setpoint - S.span)}°</span><span>${f(S.setpoint)}° setpoint</span><span>≥${f(S.setpoint + S.span)}°</span>`;
    updateSensorVisuals(); readout();
  }

  // ---- stoves glow with their output (own material clone so other fixtures are untouched)
  function glow(off) {
    const m = TH.model; if (!m || !model) return;
    for (const s of m.stoves) model.traverse(o => {
      if (!o.isMesh || o.userData.id !== s.fixture) return;
      if (!o.userData.thMat) { o.userData.thBase = o.material; o.userData.thMat = o.material.clone(); }
      if (off || !TH.active) { o.material = o.userData.thBase; return; }
      o.material = o.userData.thMat; const k = Math.min(1, s.q / 30000);
      o.material.emissive.setRGB(1, 0.36, 0.08); o.material.emissiveIntensity = 0.15 + 1.6 * k * k;
    });
  }

  // ---- readout
  const fmtK = (q) => (q < 400 ? 'cold' : (q / 1000).toFixed(q < 9500 ? 1 : 0) + 'k Btu/h');
  function readout() {
    const m = TH.model; if (!m) return;
    const d = m.date(), when = d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const end = (TH_CFG.hours ?? 24) * 3600, rows = m.stoves.map(s => `<div class="src"><b>${esc(s.name)}</b><span class="bar"><i style="width:${Math.min(100, s.q / 300).toFixed(0)}%"></i></span><span>${fmtK(s.q)}</span></div>`);
    if (TH_CFG.background) rows.push(`<div class="src"><b>Backup heat</b><span class="bar bg"><i style="width:${Math.min(100, m.bgQ / 600).toFixed(0)}%"></i></span><span>${m.background ? fmtK(m.bgQ) : 'off'}</span></div>`);
    $('sim-read').innerHTML = `<div class="clock">${when} · outside ${m.outdoor().toFixed(0)}°F${m.t >= end ? ' · end of run' : ''}</div>${rows.join('')}`;
    $('when').textContent = when;
  }
  function syncButtons() {
    $('sim-run').textContent = TH.running ? 'Pause' : TH.active && TH.model && TH.model.t > 0 ? 'Resume' : 'Run simulation';
    $('sim-floor').setAttribute('aria-pressed', TH.h < 50); $('sim-ceil').setAttribute('aria-pressed', TH.h >= 50);
  }

  // ---- per-stove feeding: scheduled loads, kept fed at a level, or left to go out; plus an armful right now
  const LEVELS = [['low', 0.6], ['medium', 1], ['high', 1.4]];
  function stoveControls() {
    const m = TH.model; if (!m) return;
    $('sim-stoves').innerHTML = m.stoves.map((st, i) => {
      const cfgT = (TH_CFG.stoves.find(c => c.heater === st.id) || {}).tend_btuh ?? st.tend;
      const opt = (v, t) => `<option value="${v}">${t}</option>`;
      return `<div class="st"><b>${esc(st.name)}</b><button class="btn" type="button" data-wood="${i}">Add wood</button><select data-i="${i}" aria-label="${esc(st.name)} feeding">${opt('schedule', 'Every ~3 h, banked overnight')}${LEVELS.map(([k, f]) => opt('tend:' + Math.round(cfgT * f), `Kept fed, ${k} (~${Math.round(cfgT * f / 1000)}k Btu/h)`)).join('')}${opt('out', 'Let it go out')}</select></div>`;
    }).join('');
    m.stoves.forEach((st, i) => { const sel = $('sim-stoves').querySelector(`select[data-i="${i}"]`); sel.value = st.mode === 'tend' ? 'tend:' + Math.round(st.tend) : st.mode; if (!sel.value) sel.selectedIndex = 0; });
  }
  $('sim-stoves')?.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-i]'); if (!sel) return; const st = ensureModel().stoves[+sel.dataset.i], [mode, lvl] = sel.value.split(':');
    if (lvl) st.tend = +lvl; TH.model.setMode(st, mode); if (TH.active) { thPaint(); glow(); }
  });
  $('sim-stoves')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-wood]'); if (!b) return; enterSim(); const st = TH.model.stoves[+b.dataset.wood];
    TH.model.addWood(st); toast(`${st.name}: an armful of wood on`); if (!TH.running) { thPaint(); glow(); }
  });

  // ---- controls
  $('sim-run').onclick = () => {
    enterSim(); const m = TH.model;
    if (m.t >= (TH_CFG.hours ?? 24) * 3600) m.reset();
    TH.running = !TH.running; TH.last = performance.now(); syncButtons(); thPaint(); glow();
  };
  $('sim-reset').onclick = () => { enterSim(); TH.model.reset(); TH.model.stoves.forEach(st => { const c = TH_CFG.stoves.find(c => c.heater === st.id) || {}; st.mode = c.mode || 'schedule'; st.tend = c.tend_btuh ?? st.tend; }); stoveControls(); TH.running = false; syncButtons(); thPaint(); glow(); };
  $('sim-speed').onchange = (e) => (TH.speed = +e.target.value);
  $('sim-floor').onclick = () => { TH.h = 3; syncButtons(); if (TH.active) thPaint(); };
  $('sim-ceil').onclick = () => { TH.h = 99; syncButtons(); if (TH.active) thPaint(); };
  if ($('sim-bg')) $('sim-bg').onclick = () => { const m = ensureModel(); m.background = !m.background; $('sim-bg').setAttribute('aria-pressed', m.background); if (TH.active) readout(); };

  // ---- stepping: as much simulated time per frame as the speed asks for, within a ~10 ms budget
  function thTick(now) {
    if (TH.running && TH.model) {
      const m = TH.model, end = (TH_CFG.hours ?? 24) * 3600;
      let want = Math.min(0.1, (now - TH.last) / 1000) * TH.speed; const t0 = performance.now();
      while (want > 0 && m.t < end && performance.now() - t0 < 10) { const s = Math.min(want, 30); m.step(s); want -= s; }
      if (m.t >= end) { TH.running = false; syncButtons(); }
      if (now - TH.painted > 140 || !TH.running) { TH.painted = now; thPaint(); glow(); }
    }
    TH.last = now; requestAnimationFrame(thTick);
  }
  requestAnimationFrame(thTick);
  syncButtons();
}
