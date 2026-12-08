import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

/*__BUILDER__*/

const FT = 0.3048;
function planBounds() {
  const points = HOUSE.rooms.flatMap(r => r.polygon), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x0, x1, y0, y1, x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: x1 - x0, depth: y1 - y0, span: Math.max(x1 - x0, y1 - y0, 10) };
}
const $ = (id) => document.getElementById(id);
let HOUSE = JSON.parse($('house-data').textContent);
HOUSE.sensors ||= []; HOUSE.readings ||= [];

// ------------------------------------------------------------ state
const S = {
  show: { L1: true, L2: true, roof: true, decking: false, doors: true, beams: false, heating: true }, glass: true, labels: false, roofLabels: false, measure: 'area', values: false, showSensors: false, edges: true,
  ext: 0.15, int: 0.3, roofOp: 0.25, explode: 0,
  cut: { h: { on: false, v: 5, flip: false }, x: { on: false, v: 50, flip: false }, y: { on: false, v: 30, flip: false } },
  heat: false, roomAware: false, setpoint: 68, span: 8, heatH: 0.1, timeIdx: 0, placing: false, walking: false, demo: false,
};
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

// ------------------------------------------------------------ renderer / scene
const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.localClippingEnabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.prepend(renderer.domElement);
const labelRenderer = new CSS2DRenderer({ element: $('labels') });

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.09; controls.screenSpacePanning = true;
controls.maxPolarAngle = Math.PI * 0.495;
// iOS: OrbitControls only captures the first touch, so a second finger lifted over the HUD (or a gesture the OS cancels)
// never reports pointerup and the controls stay stuck in pinch mode. Capture every touch on the canvas, forward stray
// ups/cancels from anywhere, and hard-reset once no fingers remain or the page loses focus.
// set/releasePointerCapture throw for a pointer the OS already dropped; inside OrbitControls that throw aborts pointerup
// before it resets its state, which is exactly the stuck-pinch symptom. Make both no-throw.
for (const k of ['setPointerCapture', 'releasePointerCapture']) { const f = renderer.domElement[k].bind(renderer.domElement); renderer.domElement[k] = (id) => { try { f(id); } catch (_) {} }; }
renderer.domElement.addEventListener('pointerdown', (e) => renderer.domElement.setPointerCapture(e.pointerId), true);
const tracked = (id) => controls._pointers && controls._pointers.includes(id);
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => { if (e.target !== renderer.domElement && tracked(e.pointerId)) controls._onPointerUp(e); }, true);
function resetControls() {
  if (!controls._pointers || !controls._pointers.length) return;
  for (const id of controls._pointers) renderer.domElement.releasePointerCapture(id);
  controls._pointers.length = 0; controls._pointerPositions = {}; controls.state = -1; // _STATE.NONE
  renderer.domElement.removeEventListener('pointermove', controls._onPointerMove);
  renderer.domElement.removeEventListener('pointerup', controls._onPointerUp);
}
addEventListener('touchend', (e) => { if (e.touches.length === 0) setTimeout(resetControls, 0); }, true);
addEventListener('touchcancel', () => setTimeout(resetControls, 0), true);
addEventListener('blur', resetControls); document.addEventListener('visibilitychange', resetControls);

scene.add(new THREE.HemisphereLight(0xf4f1ea, 0x6d6a60, 1.35));
const sun = new THREE.DirectionalLight(0xfff6e8, 1.6); sun.position.set(-18, 30, 14); scene.add(sun);
const fill = new THREE.DirectionalLight(0xdfe8ff, 0.45); fill.position.set(20, 12, -20); scene.add(fill);

// clipping: always three planes; a disabled plane is pushed far away so shaders never recompile
const planes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e5), new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e5), new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e5)];

// materials owned by the app so sliders can drive them
const MATS = {};
const matFor = (key) => {
  if (MATS[key]) return MATS[key];
  const color = PALETTE[key] ?? 0x888888;
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.88, metalness: 0, side: THREE.DoubleSide, clippingPlanes: planes, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  if (key === 'glass') Object.assign(m, { transparent: true, opacity: 0.22, depthWrite: false, roughness: 0.1 });
  if (key === 'screen') Object.assign(m, { transparent: true, opacity: 0.16, depthWrite: false });
  return (MATS[key] = m);
};
const edgeMats = { ext: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45, clippingPlanes: planes }), int: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.4, clippingPlanes: planes }), other: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.25, clippingPlanes: planes }) };

// ground
const groundMat = new THREE.MeshStandardMaterial({ roughness: 1 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400 * FT, 400 * FT), groundMat);
ground.rotation.x = -Math.PI / 2; scene.add(ground);
let grid = null;
const cutViz = new THREE.Group(); scene.add(cutViz);

// ------------------------------------------------------------ build
let model = null, levelGroups = {}, rooms = [], roomLabels = [], heat = {};
const levelById = () => Object.fromEntries(HOUSE.levels.map(l => [l.id, l]));
const toWorld = (x, y, z) => new THREE.Vector3(x * FT, z * FT, -y * FT);

// operable windows and doors: open/closed per id (wall id + -W/-D + opening id), remembered per viewer (house.json holds the
// default; the storage key predates the doors)
const WIN_KEY = 'home-twin-windows';
const opKey = (w, op) => `${w.id}-${op.type === 'door' ? 'D' : 'W'}${op.id}`;
const isOperable = (u) => u && (u.kind === 'window_sash' || (u.kind === 'door' && !!u.operable));
function applyWindowStates() {
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(WIN_KEY) || '{}'); } catch (e) {}
  for (const w of HOUSE.walls) for (const op of w.openings || []) if (op.operable) { const id = opKey(w, op); if (typeof saved[id] === 'boolean') op.open = saved[id]; }
}
function toggleWindow(id) {
  const w = HOUSE.walls.find(w => id.startsWith(w.id + '-')), op = w && (w.openings || []).find(o => o.operable && opKey(w, o) === id);
  if (!op) return;
  op.open = op.open === false; try { const saved = JSON.parse(localStorage.getItem(WIN_KEY) || '{}'); saved[id] = op.open; localStorage.setItem(WIN_KEY, JSON.stringify(saved)); } catch (e) {}
  build(); applyAll();
  let m = null; model.traverse(o => { if (o.isMesh && isOperable(o.userData) && o.userData.id === id) m = o; });
  if (m) select(m);
  toast(`${op.type === 'door' ? 'Door' : 'Window'} ${op.open ? 'opened' : 'closed'}`);
}
function build() {
  applyWindowStates();
  const bounds = planBounds();
  document.title = HOUSE.name || 'Home Twin';
  document.querySelector('h1').textContent = HOUSE.name || 'Home Twin';
  ground.position.set(bounds.x * FT, (HOUSE.grade_z ?? -0.55) * FT, -bounds.y * FT);
  for (const k of ['x', 'y']) {
    const el = $('cut-' + k); el.min = bounds[k + '0'] - 2; el.max = bounds[k + '1'] + 2;
    S.cut[k].v = Math.max(+el.min, Math.min(+el.max, S.cut[k].v)); el.value = S.cut[k].v;
    $('cut-' + k + '-o').textContent = S.cut[k].v + ' ft';
  }
  document.querySelectorAll('[data-lv]').forEach(el => { if (['L1', 'L2'].includes(el.dataset.lv)) el.hidden = !HOUSE.levels.some(l => l.id === el.dataset.lv); });
  updatePrintSize();
  if (model) { sensorWraps().forEach(w => w.traverse(o => o.element && o.element.remove())); scene.remove(model); model.traverse(o => { if (o.geometry) o.geometry.dispose(); }); roomLabels.forEach(l => l.element.remove()); }
  roomLabels = []; heat = {};
  const { root } = buildHouse(THREE, HOUSE, { materials: matFor });
  model = root; scene.add(model);
  levelGroups = {}; model.children.forEach(g => (levelGroups[g.name] = g));
  for (const k of ['L1', 'L2', 'roof', 'decking']) if (!levelGroups[k]) { const g = new THREE.Group(); g.name = k; model.add(g); levelGroups[k] = g; }
  // outlines
  model.traverse(o => {
    if (!o.isMesh || o.userData.printable === false) return;
    const cat = o.userData.category;
    const em = cat === 'walls_exterior' || cat === 'doors' ? edgeMats.ext : cat === 'walls_interior' || cat === 'screens' ? edgeMats.int : edgeMats.other;
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 28), em); e.userData.isEdge = true; e.raycast = () => {};
    o.add(e);
  });
  // room labels
  const lv = levelById();
  for (const r of HOUSE.rooms) {
    const [x, y] = labelPoint(r.polygon);
    const div = document.createElement('div'); div.className = 'rl';
    div.innerHTML = `<b class="n">${esc(r.name)}</b><span class="a">${Math.round(r.area_sqft)} ft²</span><span class="d">${esc(roomDims(r))}</span>`;
    const obj = new CSS2DObject(div); obj.position.copy(toWorld(x, y, lv[r.level].elevation + 0.3)); obj.userData.room = r.id; obj.userData.underL2 = underL2(r.level, x, y);
    levelGroups[r.level].add(obj); roomLabels.push(obj);
  }
  // roof panel labels (true sloped area, overhang included)
  let roofArea = 0;
  levelGroups.roof.traverse(o => {
    if (!o.isMesh || o.userData.kind !== 'roof') return;
    const u = o.userData, div = document.createElement('div'); div.className = 'rl roof';
    div.innerHTML = `<b class="n">${esc(u.roof_name)} · ${u.facing} · ${fmtPitch(u.pitch_in12)}</b><span class="a">${Math.round(u.area_sqft)} ft²</span><span class="d">${ftin(u.eave_ft)} × ${ftin(u.slope_ft)}</span>`;
    const obj = new CSS2DObject(div); obj.position.copy(toWorld(...u.label_pt)); obj.position.y += 0.15; obj.userData.isRoof = true; obj.userData.n = new THREE.Vector3(u.normal[0], u.normal[2], -u.normal[1]);
    div.addEventListener('click', () => select(o)); // the X-ray roof is too faint to pick, so its label is the way in
    levelGroups.roof.add(obj); roomLabels.push(obj); roofArea += u.area_sqft;
  });
  rooms = HOUSE.rooms;
  buildHeatSurfaces();
  rebuildSensors();
  const conditioned = HOUSE.rooms.filter(r => r.conditioned !== false && !/porch/i.test(r.name));
  $('stats').textContent = `${HOUSE.rooms.length} rooms · ${HOUSE.walls.length} walls · ${Math.round(conditioned.reduce((a, r) => a + r.area_sqft, 0)).toLocaleString()} ft² traced · roof ${Math.round(roofArea).toLocaleString()} ft²`;
  applyAll();
}

// ------------------------------------------------------------ heat map
const OK = { // sRGB <-> OKLab for even diverging ramps
  lin: c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), gam: c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055),
  fromHex(h) { const n = parseInt(h.replace('#', ''), 16); const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => OK.lin(v / 255));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; },
  toRgb([L, a, b]) { const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(v => Math.round(255 * Math.min(1, Math.max(0, OK.gam(v))))); },
};
let ramp = { cool: OK.fromHex('#1c5cab'), cool2: OK.fromHex('#5598e7'), mid: OK.fromHex('#f0efec'), warm2: OK.fromHex('#ec835a'), warm: OK.fromHex('#c23b3a') };
const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function colorFor(v) {
  const t = Math.max(-1, Math.min(1, (v - S.setpoint) / S.span));
  const lab = t < 0 ? (t > -0.5 ? lerp3(ramp.mid, ramp.cool2, -t * 2) : lerp3(ramp.cool2, ramp.cool, (-t - 0.5) * 2))
                    : (t < 0.5 ? lerp3(ramp.mid, ramp.warm2, t * 2) : lerp3(ramp.warm2, ramp.warm, (t - 0.5) * 2));
  return OK.toRgb(lab);
}
const PPF = 3; // heat-map pixels per foot
function buildHeatSurfaces() {
  const lv = levelById();
  for (const L of HOUSE.levels) {
    const rs = HOUSE.rooms.filter(r => r.level === L.id); if (!rs.length) continue;
    const xs = rs.flatMap(r => r.polygon.map(p => p[0])), ys = rs.flatMap(r => r.polygon.map(p => p[1]));
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const W = Math.ceil((x1 - x0) * PPF), H = Math.ceil((y1 - y0) * PPF);
    const idx = new Int16Array(W * H).fill(-1);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const p = [x0 + (i + 0.5) / PPF, y1 - (j + 0.5) / PPF];
      for (let k = 0; k < rs.length; k++) if (pointInPoly(p, rs[k].polygon)) { idx[j * W + i] = k; break; }
    }
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.LinearFilter;
    const geo = new THREE.PlaneGeometry(x1 - x0, y1 - y0); geo.translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
    geo.applyMatrix4(new THREE.Matrix4().makeScale(FT, FT, FT).premultiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)));
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.88, depthWrite: false, side: THREE.DoubleSide, clippingPlanes: planes, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mesh = new THREE.Mesh(geo, mat); mesh.name = 'heat-' + L.id; mesh.renderOrder = 2; mesh.raycast = () => {};
    levelGroups[L.id].add(mesh);
    heat[L.id] = { mesh, canvas, tex, idx, W, H, x0, y1, rooms: rs, elev: lv[L.id].elevation };
  }
}
let TIMES = [];
function indexTimes() {
  TIMES = [...new Set(HOUSE.readings.map(r => r.t))].sort((a, b) => Date.parse(a) - Date.parse(b));
  const t = $('time'); t.max = Math.max(0, TIMES.length - 1);
  S.timeIdx = Math.min(S.timeIdx, TIMES.length - 1); if (S.timeIdx < 0) S.timeIdx = TIMES.length - 1;
  t.value = S.timeIdx; $('time-grp').hidden = TIMES.length < 2;
}
let bySensor = new Map();
function indexReadings() {
  bySensor = new Map();
  for (const r of HOUSE.readings) { if (!bySensor.has(r.sensor)) bySensor.set(r.sensor, []); bySensor.get(r.sensor).push([Date.parse(r.t), +r.value]); }
  for (const a of bySensor.values()) a.sort((p, q) => p[0] - q[0]);
  indexTimes();
}
function valueOf(s) {
  const a = bySensor.get(s.id);
  if (a && a.length) {
    if (!TIMES.length) return a[a.length - 1][1];
    const t = Date.parse(TIMES[S.timeIdx]); let v = a[0][1];
    for (const [ti, vi] of a) { if (ti <= t) v = vi; else break; }
    return v;
  }
  return s.value != null ? +s.value : null;
}
function roomOf(level, x, y) { const r = HOUSE.rooms.find(r => r.level === level && pointInPoly([x, y], r.polygon)); return r ? r.id : null; }
function paintHeat() {
  for (const [lid, h] of Object.entries(heat)) {
    const ss = HOUSE.sensors.filter(s => s.level === lid).map(s => ({ s, v: valueOf(s) })).filter(o => o.v != null && isFinite(o.v));
    h.mesh.visible = S.heat && ss.length > 0;
    if (!h.mesh.visible) continue;
    h.mesh.position.y = (h.elev + S.heatH) * FT;
    const ctx = h.canvas.getContext('2d'), img = ctx.createImageData(h.W, h.H), d = img.data;
    const roomSensors = h.rooms.map(r => ss.filter(o => (o.s.room || roomOf(lid, o.s.position[0], o.s.position[1])) === r.id));
    for (let j = 0; j < h.H; j++) for (let i = 0; i < h.W; i++) {
      const k = h.idx[j * h.W + i]; if (k < 0) continue;
      const x = h.x0 + (i + 0.5) / PPF, y = h.y1 - (j + 0.5) / PPF;
      const pool = S.roomAware && roomSensors[k].length ? roomSensors[k] : ss;
      let num = 0, den = 0;
      for (const o of pool) { const dx = x - o.s.position[0], dy = y - o.s.position[1]; const w = 1 / Math.max(1, dx * dx + dy * dy); num += w * o.v; den += w; }
      const [r, g, b] = colorFor(num / den), p = (j * h.W + i) * 4;
      d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0); h.tex.needsUpdate = true;
  }
  // legend
  const stops = []; for (let i = 0; i <= 10; i++) { const v = S.setpoint - S.span + (2 * S.span * i) / 10; const [r, g, b] = colorFor(v); stops.push(`rgb(${r} ${g} ${b}) ${i * 10}%`); }
  $('legend-bar').style.background = `linear-gradient(90deg, ${stops.join(',')})`;
  const f = (v) => (Math.round(v * 10) / 10).toString();
  $('legend-ticks').innerHTML = `<span>≤${f(S.setpoint - S.span)}°</span><span>${f(S.setpoint)}° setpoint</span><span>≥${f(S.setpoint + S.span)}°</span>`;
  $('when').textContent = TIMES.length ? new Date(TIMES[S.timeIdx]).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Static values';
  updateSensorVisuals();
}

// ------------------------------------------------------------ sensors
const sensorGeo = new THREE.SphereGeometry(0.42 * FT * 1.0, 16, 12);
let sensorLabels = [];
function underL2(level, x, y) { return level === 'L1' && HOUSE.rooms.some(r => r.level === 'L2' && pointInPoly([x, y], r.polygon)); }
function labelVisible(l, extra) {
  for (let p = l.parent; p; p = p.parent) if (!p.visible) return false;
  l.getWorldPosition(tmp); if (!passesCuts(tmp)) return false;
  if (l.userData.isRoof) return extra && camera.position.clone().sub(tmp).dot(l.userData.n) > 0;
  if (l.userData.underL2 && S.show.L2 && S.explode < 9 && !(S.cut.h.on && S.cut.h.v < 9 + S.explode)) return false;
  if (S.show.roof && S.roofOp > 0.6 && S.explode < 9 && !(S.cut.h.on && S.cut.h.v < 17)) return false;
  if (S.walking) { const onL2 = camera.position.y > (9 + S.explode) * FT; if ((tmp.y > (8.5 + S.explode) * FT) !== onL2) return false; }
  return extra;
}
function rebuildSensors() {
  sensorLabels = [];
  for (const g of Object.values(levelGroups)) g.children.filter(c => c.userData.sensorWrap).forEach(c => { c.traverse(o => o.element && o.element.remove()); g.remove(c); });
  const lv = levelById();
  for (const s of HOUSE.sensors) {
    const L = lv[s.level]; if (!L) continue;
    const wrap = new THREE.Group(); wrap.userData.sensorWrap = true;
    const m = new THREE.Mesh(sensorGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, clippingPlanes: planes }));
    const [x, y, hgt] = s.position; m.position.copy(toWorld(x, y, L.elevation + (hgt ?? 4)));
    m.userData = { kind: 'sensor', id: s.id };
    const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([toWorld(x, y, L.elevation), m.position.clone()]), edgeMats.other); stem.raycast = () => {};
    const div = document.createElement('div'); div.className = 'sl';
    const lab = new CSS2DObject(div); lab.position.copy(m.position); lab.userData.sensor = s.id; lab.userData.underL2 = underL2(s.level, x, y); sensorLabels.push(lab);
    wrap.add(m, stem, lab); wrap.visible = S.showSensors; wrap.userData.sensor = s; wrap.userData.mesh = m; wrap.userData.label = div;
    levelGroups[s.level].add(wrap);
  }
  renderSensorTable();
  indexReadings();
  paintHeat();
}
function sensorWraps() { return Object.values(levelGroups).flatMap(g => g.children.filter(c => c.userData.sensorWrap)); }
function updateSensorVisuals() {
  for (const w of sensorWraps()) {
    const v = valueOf(w.userData.sensor);
    const [r, g, b] = v == null ? [140, 140, 140] : colorFor(v);
    w.userData.mesh.material.color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    w.userData.label.textContent = v == null ? '-' : v.toFixed(1) + '°';
  }
  renderSensorTable();
}
function renderSensorTable() {
  const tb = $('sensor-table').tBodies[0];
  if (!HOUSE.sensors.length) { tb.innerHTML = `<tr><td class="hint">No sensors yet. Place one on a floor, import a file, or load the demo.</td></tr>`; return; }
  tb.innerHTML = HOUSE.sensors.map(s => {
    const v = valueOf(s); const [r, g, b] = v == null ? [140, 140, 140] : colorFor(v);
    return `<tr data-sid="${esc(s.id)}"><td><span class="sw" style="background:rgb(${r} ${g} ${b})"></span>${esc(s.label || s.id)}</td><td class="hint">${esc(s.level)}</td><td class="v">${v == null ? '-' : v.toFixed(1) + ' °F'}</td></tr>`;
  }).join('');
}
$('sensor-table').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-sid]'); if (tr) { const w = sensorWraps().find(w => w.userData.sensor.id === tr.dataset.sid); if (w) select(w.userData.mesh); } });

function demoData() {
  const sensors = HOUSE.rooms.map(r => { const [x, y] = labelPoint(r.polygon); return { id: 'demo-' + r.id, label: r.name, level: r.level, room: r.id, position: [+x.toFixed(1), +y.toFixed(1), 4], quantity: 'temperature', unit: 'F', demo: true }; });
  const readings = []; const t0 = Date.parse('2025-01-01T00:00:00Z');
  for (let hh = 0; hh < 48; hh++) {
    const hr = hh % 24, t = new Date(t0 + hh * 3600e3), iso = t.toISOString().replace('.000Z', 'Z');
    for (const [i, s] of sensors.entries()) {
      const v = 66 - i + 2 * Math.sin((hr - 8) * Math.PI / 12) + Math.sin(hh * 1.7 + i) * 0.3;
      readings.push({ sensor: s.id, t: iso, value: +v.toFixed(1) });
    }
  }
  return { sensors, readings };
}
function setSensors(sensors, readings, demo) {
  HOUSE.sensors = sensors; HOUSE.readings = readings; S.demo = !!demo; S.timeIdx = -1;
  $('demo-badge').hidden = !S.demo; savePlaced(); rebuildSensors();
}
function savePlaced() { try { if (!S.demo) localStorage.setItem('home-twin-sensors', JSON.stringify({ sensors: HOUSE.sensors, readings: HOUSE.readings })); else localStorage.removeItem('home-twin-sensors'); } catch (e) {} }

// ------------------------------------------------------------ visibility, opacity, cuts
function applyAll() {
  for (const [k, g] of Object.entries(levelGroups)) g.visible = !!S.show[k];
  levelGroups.L2.position.y = S.explode * FT; levelGroups.roof.position.y = S.explode * 2 * FT; levelGroups.decking.position.y = S.explode * 2 * FT; // decking is roof framing: lifts with the roof
  model.traverse(o => {
    const c = o.userData.category; if (!o.isMesh) return;
    if (c === 'glass') o.visible = S.glass;
    if (c === 'walls_exterior') o.visible = S.ext > 0.01;
    if (c === 'walls_interior') o.visible = S.int > 0.01;
    if (c === 'roof') o.visible = S.roofOp > 0.01;
    if (c === 'heating') o.visible = !!S.show.heating; // Heating layer: baseboards, wall furnaces, boiler (zones.yml)
    if (c === 'beams') o.visible = !!S.show.beams; // Beams layer: timber frame, kept inside each level so it lifts with explode
    if (c === 'doors') o.visible = !!S.show.doors && (o.userData.kind !== 'door_glass' || S.glass); // Doors layer lives inside each level so it lifts with it
  });
  model.traverse(o => { if (o.userData.isEdge) o.visible = S.edges; });
  for (const [k, op] of [['wall_exterior', S.ext], ['wall_interior', S.int], ['roof', S.roofOp], ['roof_end', S.roofOp]]) {
    const m = matFor(k); m.opacity = op; m.transparent = op < 0.999; m.depthWrite = op >= 0.999; m.needsUpdate = true;
  }
  edgeMats.ext.opacity = S.ext < 0.999 ? 0.55 : 0.45; edgeMats.int.opacity = S.int < 0.999 ? 0.5 : 0.4;
  applyCuts();
  paintHeat();
}
function applyCuts() {
  const { h, x, y } = S.cut;
  planes[0].set(new THREE.Vector3(0, -1, 0), h.on ? h.v * FT : 1e5);
  planes[1].set(new THREE.Vector3(x.flip ? 1 : -1, 0, 0), x.on ? (x.flip ? -x.v * FT : x.v * FT) : 1e5);
  planes[2].set(new THREE.Vector3(0, 0, y.flip ? -1 : 1), y.on ? (y.flip ? -y.v * FT : y.v * FT) : 1e5);
  // faint sheets showing active cuts
  cutViz.clear();
  const accent = new THREE.Color(css('--accent') || '#2e6a5e');
  const sheet = (w, hgt) => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }))); g.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, hgt)), new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.6 }))); return g; };
  const b = planBounds();
  if (h.on) { const s = sheet((b.width + 4) * FT, (b.depth + 4) * FT); s.rotation.x = -Math.PI / 2; s.position.set(b.x * FT, h.v * FT, -b.y * FT); cutViz.add(s); }
  if (x.on) { const s = sheet((b.depth + 4) * FT, 32 * FT); s.rotation.y = Math.PI / 2; s.position.set(x.v * FT, 15 * FT, -b.y * FT); cutViz.add(s); }
  if (y.on) { const s = sheet((b.width + 4) * FT, 32 * FT); s.position.set(b.x * FT, 15 * FT, -y.v * FT); cutViz.add(s); }
}
const passesCuts = (p) => planes.every(pl => pl.distanceToPoint(p) >= -1e-4);

// ------------------------------------------------------------ camera
function homeCenter() {
  const b = planBounds();
  const bottom = Math.min(...HOUSE.levels.map(l => l.elevation));
  const top = Math.max(...HOUSE.levels.map(l => l.elevation + l.height));
  return toWorld(b.x, b.y, (bottom + top) / 2);
}
const CENTER = homeCenter();
function tweenCam(pos, target, ms = 650) {
  const p0 = camera.position.clone(), t0 = controls.target.clone(), start = performance.now();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const step = (now) => { const k = reduce ? 1 : Math.min(1, (now - start) / ms), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    camera.position.lerpVectors(p0, pos, e); controls.target.lerpVectors(t0, target, e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function overview() {
  setWalk(false);
  const b = planBounds(), d = b.span * (stage.clientWidth < 600 ? 2.1 : 1.4) * FT;
  CENTER.copy(homeCenter());
  tweenCam(CENTER.clone().add(new THREE.Vector3(-d * 0.6, d, d * 0.9)), CENTER);
}
function planView() { setWalk(false); const b = planBounds(), target = new THREE.Vector3(b.x * FT, 0, -b.y * FT); tweenCam(target.clone().add(new THREE.Vector3(0, b.span * (stage.clientWidth < 600 ? 2.7 : 1.8) * FT, 0.01)), target); }
function setWalk(on) {
  S.walking = on; $('cam-walk').setAttribute('aria-pressed', on);
  controls.minDistance = on ? 0.01 : 1; controls.maxDistance = on ? 0.6 : 120;
  controls.maxPolarAngle = on ? Math.PI * 0.9 : Math.PI * 0.495; controls.minPolarAngle = on ? Math.PI * 0.1 : 0;
  controls.enablePan = !on; controls.rotateSpeed = on ? -0.45 : 1;
  showMode(on ? 'Walking · drag to look · double-tap a floor to move · WASD' : '');
}
// ------------------------------------------------------------ orientation gizmo
// N/E/S/W are plan directions (rotated by coordinate_system.north_angle_deg); the accent tick on
// the ring is true north and the readout is a true bearing. Tap a direction to face it (keeps the tilt), tap it again to
// toggle level / 35° down, tap Top for straight down (keeps which way is up on screen), drag to orbit. Works in walk mode too
// (there the view turns about the eye instead of the orbit target).
const GZ_DIRS = [
  { k: 'N', v: new THREE.Vector3(0, 0, -1), c: '--ax-n' }, { k: 'S', v: new THREE.Vector3(0, 0, 1), c: '--ax-n', neg: true },
  { k: 'E', v: new THREE.Vector3(1, 0, 0), c: '--ax-e' }, { k: 'W', v: new THREE.Vector3(-1, 0, 0), c: '--ax-e', neg: true },
  { k: 'Top', v: new THREE.Vector3(0, 1, 0), c: '--ax-up' },
];
const gz = (() => {
  const svg = document.querySelector('#gizmo svg'), NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.appendChild(e); return e; };
  mk('circle', { class: 'bg', r: 48 });
  const ring = mk('path', { class: 'ring' }), tn = mk('path', { class: 'tn' }), tnl = mk('text', { class: 'tn-l' }); tnl.textContent = 'TN';
  const arms = mk('g', {}), balls = mk('g', {});
  for (const d of GZ_DIRS) {
    d.arm = mk('line', { class: 'arm' + (d.k === 'Top' ? ' top' : '') + (d.k === 'N' ? ' north' : ''), x1: 0, y1: 0 }, arms);
    d.g = mk('g', { class: 'ax' + (d.neg ? ' neg' : '') + (d.k === 'Top' ? ' top' : '') + (d.k === 'N' ? ' north' : '') }, balls); d.g.dataset.k = d.k;
    d.circle = mk('circle', { r: d.k === 'Top' ? 11.5 : 10 }, d.g);
    if (d.k === 'N') d.head = mk('path', { d: 'M19 0L-8 -13L-3 0L-8 13Z' }, d.g); // north is an arrowhead pointing outward
    d.text = mk('text', {}, d.g); d.text.textContent = d.k;
  }
  return { svg, R: 33, ring, tn, tnl, balls, last: '', anim: 0 };
})();
function gzColors() {
  for (const d of GZ_DIRS) { const c = css(d.c); d.arm.setAttribute('stroke', c); d.circle.setAttribute('stroke', c); if (!d.neg) d.circle.setAttribute('fill', c); if (d.head) { d.head.setAttribute('fill', c); d.head.setAttribute('stroke', c); } d.text.setAttribute('fill', d.neg ? c : css('--panel')); }
  gz.last = '';
}
const northAngle = () => (HOUSE?.coordinate_system?.north_angle_deg ?? 0) * Math.PI / 180;
const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const _gq = new THREE.Quaternion(), _gv = new THREE.Vector3();
function gzP(x, y, z) { _gv.set(x, y, z).applyQuaternion(_gq); return [_gv.x * gz.R, -_gv.y * gz.R, _gv.z]; }
function updateGizmo() {
  _gq.copy(camera.quaternion).invert();
  const key = _gq.toArray().map(n => n.toFixed(4)).join() + (S.walking ? 'w' : '');
  if (key === gz.last) return; gz.last = key;
  let d = '';
  for (let i = 0; i <= 64; i++) { const t = i / 64 * Math.PI * 2, [x, y] = gzP(Math.cos(t), 0, Math.sin(t)); d += (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2); }
  gz.ring.setAttribute('d', d);
  // true-north tick on the ring
  const a = northAngle(), tx = Math.sin(a), tz = -Math.cos(a), [ix, iy] = gzP(tx * 0.9, 0, tz * 0.9), [ox, oy, oz] = gzP(tx * 1.22, 0, tz * 1.22);
  let ux = ox - ix, uy = oy - iy; const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
  gz.tn.setAttribute('d', `M${ox.toFixed(2)} ${oy.toFixed(2)}L${(ix - uy * 2.6).toFixed(2)} ${(iy + ux * 2.6).toFixed(2)}L${(ix + uy * 2.6).toFixed(2)} ${(iy - ux * 2.6).toFixed(2)}Z`);
  const [lx, ly] = gzP(tx * 1.42, 0, tz * 1.42); gz.tnl.setAttribute('x', lx.toFixed(2)); gz.tnl.setAttribute('y', ly.toFixed(2));
  gz.tn.style.opacity = gz.tnl.style.opacity = oz < -0.05 ? 0.45 : 1;
  // facing: which handle is active, and the readout
  const f = controls.target.clone().sub(camera.position).normalize(), pitch = Math.asin(THREE.MathUtils.clamp(f.y, -1, 1)) * 180 / Math.PI;
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion), h = Math.abs(pitch) > 80 ? up : f; // straight down: use screen-up instead
  const plan = (Math.atan2(h.x, -h.z) * 180 / Math.PI + 360) % 360, bearing = (plan - a * 180 / Math.PI + 360) % 360;
  let on = pitch < -88 ? 'Top' : '';
  if (!on && Math.abs(pitch) < 80) for (const g of GZ_DIRS) if (g.k !== 'Top' && Math.abs(((Math.atan2(g.v.x, -g.v.z) * 180 / Math.PI - plan + 540) % 360) - 180) < 1) on = g.k;
  for (const g of GZ_DIRS) {
    const [x, y, z] = gzP(g.v.x, g.v.y, g.v.z), gap = g.head ? 3 : 11, s = Math.hypot(x, y) > 1e-3 ? 1 - gap / Math.max(gap, Math.hypot(x, y)) : 0;
    g.arm.setAttribute('x2', (x * s).toFixed(2)); g.arm.setAttribute('y2', (y * s).toFixed(2));
    g.g.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
    if (g.head) { // arrowhead along the projected north direction; a plain disc when north points at or away from the viewer
      const L = Math.hypot(x, y), arrow = L > 10; g.head.style.display = arrow ? '' : 'none'; g.circle.style.display = arrow ? 'none' : '';
      if (arrow) g.head.setAttribute('transform', `rotate(${(Math.atan2(y, x) * 180 / Math.PI).toFixed(1)})`);
    }
    g.g.classList.toggle('back', z < -0.05); g.g.classList.toggle('on', g.k === on); g.z = z;
  }
  for (const g of [...GZ_DIRS].sort((p, q) => p.z - q.z)) gz.balls.appendChild(g.g); // nearer handles on top
  const tilt = pitch < -88 ? 'plan' : Math.abs(pitch) < 1.5 ? 'level' : `${Math.round(Math.abs(pitch))}° ${pitch < 0 ? 'down' : 'up'}`;
  $('gz-read').textContent = `${pitch < -88 ? 'up ' : ''}${COMPASS16[Math.round(bearing / 22.5) % 16]} ${Math.round(bearing)}°T · ${tilt}`;
}
// spherical frame of the camera rig: in orbit mode the pivot is the target and `off` points target -> camera; in walk mode
// the pivot is the eye and `off` points eye -> target (so the view turns in place)
function rig() {
  const w = S.walking, pivot = (w ? camera.position : controls.target).clone();
  return { w, pivot, sph: new THREE.Spherical().setFromVector3((w ? controls.target : camera.position).clone().sub(pivot)) };
}
function applyRig(r, theta, phi) {
  const lo = Math.max(1e-4, controls.minPolarAngle), hi = controls.maxPolarAngle, p = r.w ? Math.PI - phi : phi; // walk limits act on the eye side
  const pc = THREE.MathUtils.clamp(p, lo, hi), off = new THREE.Vector3().setFromSphericalCoords(r.sph.radius, r.w ? Math.PI - pc : pc, theta);
  if (r.w) controls.target.copy(r.pivot).add(off); else camera.position.copy(r.pivot).add(off);
}
function gzSnap(k) {
  const r = rig(), { theta, phi } = r.sph; let t1 = theta, p1 = phi;
  if (k === 'Top') p1 = r.w ? Math.PI : 0;                      // straight down (walk: as far down as the walk limits allow)
  else {
    const v = GZ_DIRS.find(g => g.k === k).v, face = r.w ? v : v.clone().negate(); // orbit: camera sits opposite the facing direction
    t1 = Math.atan2(face.x, face.z);
    if (Math.abs(((t1 - theta) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI) < 0.02) { // already facing it: toggle level / tilted
      const level = Math.PI / 2, tilted = r.w ? Math.PI / 2 + 0.61 : Math.PI / 2 - 0.61;
      p1 = Math.abs(phi - level) < 0.05 ? tilted : level;
    } else if ((r.w ? Math.PI - phi : phi) < 0.05) p1 = r.w ? Math.PI / 2 + 0.61 : Math.PI / 2 - 0.61; // coming out of a plan view: tilt to 35°
  }
  const dt = ((t1 - theta) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI, start = performance.now(), id = ++gz.anim;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const step = (now) => {
    if (id !== gz.anim) return;
    const k2 = reduce ? 1 : Math.min(1, (now - start) / 450), e = k2 < 0.5 ? 2 * k2 * k2 : 1 - (-2 * k2 + 2) ** 2 / 2;
    applyRig(r, theta + dt * e, phi + (p1 - phi) * e); if (k2 < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
{ // drag on the gizmo to orbit, tap a handle to snap
  let drag = null;
  gz.svg.addEventListener('pointerdown', (e) => { gz.anim++; drag = { x: e.clientX, y: e.clientY, moved: false, k: e.target.closest('.ax')?.dataset.k }; try { gz.svg.setPointerCapture(e.pointerId); } catch (_) {} e.preventDefault(); });
  gz.svg.addEventListener('pointermove', (e) => {
    if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true; drag.x = e.clientX; drag.y = e.clientY;
    const r = rig(), s = r.w ? -1 : 1; applyRig(r, r.sph.theta - s * dx * 0.014, r.sph.phi - s * dy * 0.014);
  });
  const end = (e) => { if (drag && !drag.moved && drag.k) gzSnap(drag.k); drag = null; try { gz.svg.releasePointerCapture(e.pointerId); } catch (_) {} };
  gz.svg.addEventListener('pointerup', end); gz.svg.addEventListener('pointercancel', () => { drag = null; });
}
function walkTo(worldPoint) {
  const eye = worldPoint.clone(); eye.y += 5.25 * FT;
  const dir = eye.clone().sub(camera.position); dir.y = 0; if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1); dir.normalize();
  setWalk(true);
  tweenCam(eye.clone().addScaledVector(dir, -0.05), eye.clone().addScaledVector(dir, 0.25));
}
function showMode(t) { $('mode').hidden = !t; $('mode').textContent = t; }

// ------------------------------------------------------------ picking
const ray = new THREE.Raycaster(); const ndc = new THREE.Vector2();
let selected = null, selectedMat = null;
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObject(model, true);
  for (const h of hits) {
    let o = h.object, vis = true; for (let p = o; p; p = p.parent) if (!p.visible) { vis = false; break; }
    if (!vis || !o.isMesh || !passesCuts(h.point)) continue;
    const m = o.material; if (m.transparent && m.opacity < 0.35 && o.userData.kind !== 'sensor' && !o.userData.sash) continue;
    if (o.userData.sash) { let s = null; model.traverse(q => { if (q.isMesh && q.userData.kind === 'window_sash' && q.userData.id === o.userData.sash) s = q; }); if (s) return { ...h, object: s }; }
    return h;
  }
  return null;
}
let down = null, lastTap = { t: 0, x: 0, y: 0 };
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
  down = null;
  const now = performance.now(), dbl = now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24;
  lastTap = { t: now, x: e.clientX, y: e.clientY };
  const h = pick(e);
  if (dbl) { if (h && h.object.userData.kind === 'floor') walkTo(h.point); else if (h && isOperable(h.object.userData)) toggleWindow(h.object.userData.id); return; }
  if (S.placing && h && h.object.userData.kind === 'floor') return placeSensor(h);
  if (h) select(h.object); else deselect();
});
function select(o) {
  deselect(); selected = o;
  if (o.userData.kind !== 'sensor') { selectedMat = o.material; const m = o.material.clone(); m.emissive = new THREE.Color(css('--accent')); m.emissiveIntensity = 0.45; m.clippingPlanes = planes; m.opacity = Math.max(m.opacity, 0.85); o.material = m; }
  showInfo(o.userData);
}
function deselect() { if (selected && selectedMat) { selected.material.dispose(); selected.material = selectedMat; } selected = null; selectedMat = null; $('info').hidden = true; }
// room dimensions: the CubiCasa label's own numbers when present, else the traced extent
function roomDims(r) {
  const m = /(\d+)'(\d+)"?\s*x\s*(\d+)'(\d+)"?/.exec(r.plan_label || '');
  if (m) return `${m[1]}′${m[2]}″ × ${m[3]}′${m[4]}″`;
  const xs = r.polygon.map(p => p[0]), ys = r.polygon.map(p => p[1]);
  return `${ftin(Math.max(...xs) - Math.min(...xs))} × ${ftin(Math.max(...ys) - Math.min(...ys))}`;
}
const fmtPitch = (p) => `${(Math.round(p * 2) / 2).toString()}/12`;
const ftin = (f) => { const i = Math.round(f * 12); return `${Math.floor(i / 12)}′${i % 12}″`; };
function showInfo(u) {
  const box = $('info'); let html = '';
  const row = (k, v) => (v == null || v === '' ? '' : `<dt>${k}</dt><dd>${v}</dd>`);
  if (u.kind === 'floor') {
    const r = HOUSE.rooms.find(r => r.id === u.room);
    const xs = r.polygon.map(p => p[0]), ys = r.polygon.map(p => p[1]);
    const ss = HOUSE.sensors.filter(s => (s.room || roomOf(s.level, s.position[0], s.position[1])) === r.id);
    html = `<h2>${esc(r.name)}</h2><div class="sub">${esc(r.id)} · ${esc(r.level)}</div><dl>${row('Plan label', esc(r.plan_label))}${row('Likely use', esc(r.likely_use || ''))}${row('Area', r.area_sqft.toFixed(0) + ' ft²')}${row('Extent', `${ftin(Math.max(...xs) - Math.min(...xs))} × ${ftin(Math.max(...ys) - Math.min(...ys))}`)}${row('Floor', esc(r.floor_finish))}${row('Ceiling', esc([r.ceiling, r.ceiling_height ? ftin(r.ceiling_height) : ''].filter(Boolean).join(' · ')))}${row('Heated', r.conditioned === false ? 'no' : 'yes')}${ss.map(s => row(esc(s.label || s.id), (valueOf(s) ?? '-') + ' °F')).join('')}</dl>
      <div class="row"><button class="btn" id="i-walk" type="button">Stand here</button><button class="btn" id="i-iso" type="button">Isolate floor</button></div>`;
  } else if (u.kind === 'roof') {
    const sib = []; levelGroups.roof.traverse(o => { if (o.isMesh && o.userData.roof === u.roof && o.userData.kind === 'roof') sib.push(o.userData); });
    const tot = sib.reduce((a, p) => a + p.area_sqft, 0);
    let all = 0; levelGroups.roof.traverse(o => { if (o.isMesh && o.userData.kind === 'roof') all += o.userData.area_sqft; });
    html = `<h2>${esc(u.roof_name)} · ${esc(u.facing)} slope</h2><div class="sub">${esc(u.id)} · ${esc(u.roof_type)} roof</div><dl>${row('Panel area', u.area_sqft.toFixed(0) + ' ft²')}${row('Eave × slope', `${ftin(u.eave_ft)} × ${ftin(u.slope_ft)}`)}${row('Pitch', fmtPitch(u.pitch_in12))}${row('Overhang', ftin(u.overhang_ft))}${sib.length > 1 ? row('This roof', `${tot.toFixed(0)} ft² · ${sib.length} planes`) : ''}${row('All roofs', all.toFixed(0) + ' ft²')}</dl><p class="hint" style="margin-top:8px">Sloped surface area including overhang, from assumed pitch and eave heights.</p>`;
  } else if (u.kind === 'window_sash') {
    const into = HOUSE.rooms.find(r => r.id === u.opens_into);
    html = `<h2>Tilting window</h2><div class="sub">${esc(u.id)} · ${esc(u.level)}</div><dl>${row('State', u.open ? 'Open (tilted in)' : 'Closed')}${row('Between', esc((u.rooms || []).map(r => HOUSE.rooms.find(x => x.id === r)?.name || r).join(' · ')))}${row('Tilts into', esc(into?.name || u.opens_into || ''))}${row('Size', `${ftin(u.width_ft)} × ${ftin(u.height_ft)}`)}${row('Sill', ftin(u.sill_ft) + ' above the floor')}</dl>
      <div class="row"><button class="btn primary" id="i-win" type="button">${u.open ? 'Close it' : 'Open it'}</button></div><p class="hint" style="margin-top:8px">Hopper window, hinged at the sill. Double-tap it to toggle. Size and position are estimates.</p>`;
  } else if (u.kind === 'door' && u.operable) {
    const into = HOUSE.rooms.find(r => r.id === u.opens_into);
    html = `<h2>Door</h2><div class="sub">${esc(u.id)} · ${esc(u.level)}</div><dl>${row('State', u.open ? 'Open' : 'Closed')}${row('Between', esc((u.rooms || []).map(r => HOUSE.rooms.find(x => x.id === r)?.name || r).join(' · ')))}${row('Swings into', esc(into?.name || u.opens_into || ''))}${row('Size', `${ftin(u.width_ft)} × ${ftin(u.height_ft)}`)}</dl>
      <div class="row"><button class="btn primary" id="i-win" type="button">${u.open ? 'Close it' : 'Open it'}</button></div><p class="hint" style="margin-top:8px">Double-tap it to toggle. Swing and hinge side are estimates.</p>`;
  } else if (u.kind === 'wall') {
    const w = HOUSE.walls.find(w => w.id === u.id);
    html = `<h2>${esc(w.kind[0].toUpperCase() + w.kind.slice(1))} wall</h2><div class="sub">${esc(w.id)} · ${esc(w.level)}</div><dl>${row('Length', ftin(u.length_ft))}${row('Height', ftin(w.height))}${row('Thickness', (w.thickness * 12).toFixed(0) + '″')}${row('From', `(${w.a.join(', ')})`)}${row('To', `(${w.b.join(', ')})`)}${row('Openings', w.openings.map(o => `${o.type} ${ftin(o.end - o.start)}`).join(', ') || 'none')}${row('Note', esc(w.note || ''))}</dl>`;
  } else if (u.kind === 'heater') {
    const z = HOUSE.zones.find(z => z.id === u.zone), h = HOUSE.heaters.find(h => h.id === u.id) || { ...(z?.thermostat || {}), kind: 'thermostat', id: u.id, zone: u.zone }, rm = HOUSE.rooms.find(r => r.id === h.room);
    const title = { baseboard: 'Hot-water baseboard', space_heater: 'Propane wall furnace', boiler: 'Boiler', thermostat: 'Zone thermostat' }[h.kind] || h.kind;
    const btu = (n) => n ? n.toLocaleString() + ' Btu/h' : '';
    html = `<h2>${esc(title)}</h2><div class="sub">${esc(h.id)} · ${esc(h.level)}</div><dl>${row('Room', esc(rm?.name || h.room))}${row('Zone', esc(z ? z.name : ''))}${row('Length', u.length_ft ? ftin(u.length_ft) : '')}${row('Model', esc(h.model || ''))}${row('Input', btu(h.input_btuh))}${row('Output', btu(h.output_btuh))}${row('Working', h.working == null ? '' : h.working ? 'yes' : 'no')}${row('To resolve', esc(h.resolve || ''))}${row('Note', esc(h.note || ''))}</dl><p class="hint" style="margin-top:8px">Illustrative geometry. Verify positions, dimensions, and output against your own measurements.</p>`;
  } else if (u.kind === 'sensor') {
    const s = HOUSE.sensors.find(s => s.id === u.id); const v = valueOf(s);
    html = `<h2>${esc(s.label || s.id)}</h2><div class="sub">${esc(s.id)} · ${esc(s.level)}${s.demo ? ' · demo' : ''}</div><dl>${row('Room', esc(s.room || roomOf(s.level, s.position[0], s.position[1]) || '-'))}${row('Position', `x ${s.position[0]} · y ${s.position[1]} ft`)}${row('Reading', v == null ? '-' : v.toFixed(1) + ' °F')}${row('Readings', (bySensor.get(s.id) || []).length)}</dl>
      <div class="fields" style="margin-top:10px"><label class="field">Label<input id="i-label" value="${esc(s.label || '')}"></label><label class="field">°F now<input id="i-val" type="number" step="0.1" value="${v ?? ''}"></label><label class="field">Height ft<input id="i-h" type="number" step="0.5" value="${s.position[2] ?? 4}"></label></div>
      <div class="row"><button class="btn primary" id="i-save" type="button">Save</button><button class="btn" id="i-del" type="button">Delete</button></div>`;
  } else {
    html = `<h2>${esc((u.fixture || u.kind || 'Object').replace(/_/g, ' '))}</h2><div class="sub">${esc(u.id || '')} · ${esc(u.level || '')}</div><dl>${row('Type', esc(u.roof_type || u.fixture || u.kind))}${row('Risers', u.risers)}${row('Rise', u.rise_in ? u.rise_in + '″ each' : '')}</dl>`;
  }
  box.innerHTML = `<button class="btn ghost x" id="i-close" type="button" aria-label="Close">✕</button>` + html; box.hidden = false;
  $('i-close').onclick = deselect;
  if (u.kind === 'floor') {
    $('i-walk').onclick = () => { const r = HOUSE.rooms.find(r => r.id === u.room); const [x, y] = labelPoint(r.polygon); const p = toWorld(x, y, levelById()[r.level].elevation); p.y += levelGroups[r.level].position.y; walkTo(p); };
    $('i-iso').onclick = () => { for (const k of ['L1', 'L2', 'roof', 'decking']) S.show[k] = k === u.level; syncChips(); applyAll(); };
  }
  if (isOperable(u)) $('i-win').onclick = () => toggleWindow(u.id);
  if (u.kind === 'sensor') {
    $('i-save').onclick = () => { const s = HOUSE.sensors.find(s => s.id === u.id); s.label = $('i-label').value || s.id; s.position[2] = +$('i-h').value || 4; const nv = $('i-val').value;
      if (nv !== '') { if (bySensor.get(s.id)?.length) HOUSE.readings.push({ sensor: s.id, t: new Date().toISOString(), value: +nv }); else s.value = +nv; }
      savePlaced(); rebuildSensors(); deselect(); toast('Sensor saved'); };
    $('i-del').onclick = () => { HOUSE.sensors = HOUSE.sensors.filter(s => s.id !== u.id); HOUSE.readings = HOUSE.readings.filter(r => r.sensor !== u.id); savePlaced(); deselect(); rebuildSensors(); };
  }
}
function placeSensor(h) {
  const lvl = h.object.userData.level; const L = levelById()[lvl];
  const p = h.point.clone(); p.y -= levelGroups[lvl].position.y;
  const x = +(p.x / FT).toFixed(1), y = +(-p.z / FT).toFixed(1);
  if (S.demo) { HOUSE.sensors = []; HOUSE.readings = []; S.demo = false; $('demo-badge').hidden = true; }
  let n = 1; while (HOUSE.sensors.some(s => s.id === 's' + n)) n++;
  const s = { id: 's' + n, label: 'Sensor ' + n, level: lvl, room: roomOf(lvl, x, y), position: [x, y, 4], quantity: 'temperature', unit: 'F', value: S.setpoint };
  HOUSE.sensors.push(s); savePlaced(); rebuildSensors();
  const w = sensorWraps().find(w => w.userData.sensor.id === s.id); if (w) select(w.userData.mesh);
  void L;
}

// ------------------------------------------------------------ UI wiring
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (el.hidden = true), 2600); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const panes = { view: 'pane-view', cut: 'pane-cut', data: 'pane-data', export: 'pane-export' };
for (const k of Object.keys(panes)) $('tab-' + k).onclick = () => {
  for (const j of Object.keys(panes)) { $('tab-' + j).setAttribute('aria-selected', j === k); $(panes[j]).hidden = j !== k; }
  $('panel').classList.remove('collapsed'); $('grip').textContent = '▾'; try { localStorage.setItem('home-twin-tab', k); } catch (e) {}
  requestAnimationFrame(resize);
};
$('grip').onclick = () => { const c = $('panel').classList.toggle('collapsed'); $('grip').textContent = c ? '▴' : '▾'; requestAnimationFrame(resize); };
function syncChips() { document.querySelectorAll('#levels .chip').forEach(b => b.setAttribute('aria-pressed', !!S.show[b.dataset.lv])); }
document.querySelectorAll('#levels .chip').forEach(b => (b.onclick = () => { S.show[b.dataset.lv] = !S.show[b.dataset.lv]; syncChips(); applyAll(); }));
const toggle = (id, key, after) => ($(id).onclick = () => { S[key] = !S[key]; $(id).setAttribute('aria-pressed', S[key]); (after || applyAll)(); });
toggle('t-glass', 'glass', () => { applyAll(); savePrefs(); }); toggle('t-edges', 'edges', () => { applyAll(); savePrefs(); });
toggle('t-labels', 'labels', () => { applyPrefsToDom(); savePrefs(); });
toggle('t-roof-labels', 'roofLabels', savePrefs);
toggle('t-values', 'values', savePrefs);
toggle('t-sensors', 'showSensors', () => { sensorWraps().forEach(w => (w.visible = S.showSensors)); savePrefs(); });
document.querySelectorAll('#measure .chip').forEach(b => (b.onclick = () => { S.measure = b.dataset.m; applyPrefsToDom(); savePrefs(); }));
function applyPrefsToDom() {
  const el = $('labels');
  el.classList.toggle('show-names', S.labels); el.classList.toggle('m-area', S.measure === 'area'); el.classList.toggle('m-dims', S.measure === 'dims');
  document.querySelectorAll('#measure .chip').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === S.measure));
}
// prefs v2: names, measure mode and sensor values are independent; defaults are names off, values off, no measure
const PREF_KEYS = ['labels', 'roofLabels', 'measure', 'values', 'showSensors', 'heat', 'edges', 'glass'];
function savePrefs() { try { localStorage.setItem('home-twin-prefs5', JSON.stringify(Object.fromEntries(PREF_KEYS.map(k => [k, S[k]])))); } catch (e) {} }
function loadPrefs() {
  try { const p = JSON.parse(localStorage.getItem('home-twin-prefs5') || '{}'); for (const k of PREF_KEYS) if (typeof p[k] === typeof S[k]) S[k] = p[k]; } catch (e) {}
  if (!['none', 'area', 'dims'].includes(S.measure)) S.measure = 'none';
  const ids = { labels: 't-labels', roofLabels: 't-roof-labels', values: 't-values', showSensors: 't-sensors', heat: 't-heat', edges: 't-edges', glass: 't-glass' };
  for (const [k, id] of Object.entries(ids)) $(id).setAttribute('aria-pressed', S[k]);
  applyPrefsToDom(); sensorWraps().forEach(w => (w.visible = S.showSensors)); applyAll(); paintHeat();
}
toggle('t-heat', 'heat', () => { paintHeat(); savePrefs(); }); toggle('t-roomaware', 'roomAware', paintHeat);
const slide = (id, fn, fmt) => { const el = $(id), o = $(id + '-o'); el.oninput = () => { fn(+el.value); if (o) o.textContent = fmt(+el.value); }; };
slide('op-ext', v => { S.ext = v / 100; applyAll(); }, v => v + '%');
slide('op-int', v => { S.int = v / 100; applyAll(); }, v => v + '%');
slide('op-roof', v => { S.roofOp = v / 100; applyAll(); }, v => v + '%');
slide('explode', v => { S.explode = v; applyAll(); }, v => v + ' ft');
const setOp = (e, i, r) => { S.ext = e; S.int = i; S.roofOp = r; for (const [id, v] of [['op-ext', e], ['op-int', i], ['op-roof', r]]) { $(id).value = v * 100; $(id + '-o').textContent = Math.round(v * 100) + '%'; } applyAll(); };
$('xray').onclick = () => setOp(0.15, 0.3, 0.25); $('solid').onclick = () => setOp(1, 1, 1);
for (const k of ['h', 'x', 'y']) {
  const fmt = (v) => (k === 'h' ? v.toFixed(1) + ' ft' : v.toFixed(1) + ' ft');
  $('cut-' + k + '-on').onchange = (e) => { S.cut[k].on = e.target.checked; applyCuts(); };
  $('cut-' + k).oninput = (e) => { S.cut[k].v = +e.target.value; S.cut[k].on = true; $('cut-' + k + '-on').checked = true; $('cut-' + k + '-o').textContent = fmt(S.cut[k].v); applyCuts(); };
  const fl = $('cut-' + k + '-flip'); if (fl) fl.onclick = () => { S.cut[k].flip = !S.cut[k].flip; fl.setAttribute('aria-pressed', S.cut[k].flip); applyCuts(); };
}
document.querySelectorAll('[data-preset]').forEach(b => (b.onclick = () => { const v = +b.dataset.preset; S.cut.h = { on: v < 30, v, flip: false }; $('cut-h').value = v; $('cut-h-on').checked = v < 30; $('cut-h-o').textContent = v.toFixed(1) + ' ft'; if (v === 13.5) { S.show.L2 = true; } syncChips(); applyAll(); }));
$('cam-3d').onclick = overview; $('cam-plan').onclick = planView;
$('cam-walk').onclick = () => { if (S.walking) overview(); else { const r = HOUSE.rooms[0]; const [x, y] = labelPoint(r.polygon); walkTo(toWorld(x, y, levelById()[r.level].elevation)); } };
$('setpoint').oninput = (e) => { S.setpoint = +e.target.value || 68; paintHeat(); };
$('span').oninput = (e) => { S.span = Math.max(0.5, +e.target.value || 8); paintHeat(); };
$('heat-h').oninput = (e) => { S.heatH = Math.max(0, +e.target.value || 0); paintHeat(); };
$('time').oninput = (e) => { S.timeIdx = +e.target.value; paintHeat(); };
let playT = null;
$('play').onclick = () => { if (playT) { clearInterval(playT); playT = null; $('play').textContent = 'Play'; return; }
  $('play').textContent = 'Pause'; playT = setInterval(() => { S.timeIdx = (S.timeIdx + 1) % TIMES.length; $('time').value = S.timeIdx; paintHeat(); }, 350); };
$('place').onclick = () => { S.placing = !S.placing; $('place').setAttribute('aria-pressed', S.placing); $('place').textContent = S.placing ? 'Tap a floor…' : 'Place sensor'; showMode(S.placing ? 'Tap a floor to drop a sensor' : (S.walking ? 'Walking · drag to look · double-tap a floor to move · WASD' : '')); };
$('demo').onclick = () => { const d = demoData(); setSensors(d.sensors, d.readings, true); toast('Demo readings loaded'); };
$('clear-sensors').onclick = () => { setSensors([], [], false); toast('Sensors cleared'); };

// imports
let importTarget = 'data';
$('import-btn').onclick = () => { importTarget = 'data'; $('file').click(); };
$('import-model').onclick = () => { importTarget = 'model'; $('file').click(); };
$('file').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const text = await f.text();
  try {
    if (/\.csv$/i.test(f.name) || /^[^{[]/.test(text.trim())) return importCSV(text);
    const j = JSON.parse(text);
    if (j.walls && j.rooms) { HOUSE = j; HOUSE.sensors ||= []; HOUSE.readings ||= []; S.demo = false; $('demo-badge').hidden = true; deselect(); build(); toast(`Loaded ${j.rooms.length} rooms, ${j.walls.length} walls`); return; }
    if (importTarget === 'model') throw new Error('That JSON has no rooms and walls.');
    const sensors = j.sensors || (Array.isArray(j) && j[0]?.position ? j : null), readings = j.readings || (Array.isArray(j) && j[0]?.value != null ? j : null);
    mergeSensorData(sensors || [], readings || []);
  } catch (err) { toast('Could not read file: ' + err.message); }
};
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}
function importCSV(text) {
  const rows = parseCSV(text); const hdr = rows.shift().map(h => h.trim().toLowerCase());
  const col = (...names) => hdr.findIndex(h => names.includes(h));
  const ci = { id: col('sensor', 'sensor_id', 'id', 'name'), t: col('t', 'time', 'timestamp', 'datetime', 'date'), v: col('value', 'temp', 'temp_f', 'temperature', 'temperature_f'), x: col('x', 'x_ft'), y: col('y', 'y_ft'), h: col('h', 'z', 'height', 'h_ft'), lv: col('level', 'floor'), lab: col('label') };
  if (ci.id < 0) throw new Error('CSV needs a sensor (or sensor_id) column.');
  const sensors = [], readings = [];
  for (const r of rows) {
    const id = r[ci.id].trim();
    if (ci.x >= 0 && ci.y >= 0 && r[ci.x] !== '') { const level = ci.lv >= 0 ? r[ci.lv].trim() || 'L1' : 'L1'; const x = +r[ci.x], y = +r[ci.y];
      if (!sensors.some(s => s.id === id)) sensors.push({ id, label: ci.lab >= 0 ? r[ci.lab] : id, level, room: roomOf(level, x, y), position: [x, y, ci.h >= 0 && r[ci.h] !== '' ? +r[ci.h] : 4], quantity: 'temperature', unit: 'F' }); }
    if (ci.t >= 0 && ci.v >= 0 && r[ci.v] !== '') { const t = new Date(r[ci.t]); if (!isNaN(t)) readings.push({ sensor: id, t: t.toISOString(), value: +r[ci.v] }); }
  }
  mergeSensorData(sensors, readings);
}
function mergeSensorData(sensors, readings) {
  if (S.demo) { HOUSE.sensors = []; HOUSE.readings = []; }
  for (const s of sensors) { const i = HOUSE.sensors.findIndex(o => o.id === s.id); if (i >= 0) HOUSE.sensors[i] = { ...HOUSE.sensors[i], ...s }; else HOUSE.sensors.push(s); }
  HOUSE.readings.push(...readings);
  const missing = [...new Set(readings.map(r => r.sensor))].filter(id => !HOUSE.sensors.some(s => s.id === id));
  setSensors(HOUSE.sensors, HOUSE.readings, false);
  toast(`${sensors.length} sensors, ${readings.length} readings imported` + (missing.length ? ` · ${missing.length} sensor ids have no position yet` : ''));
}

// ------------------------------------------------------------ exports
const MIME = { json: 'application/json', csv: 'text/csv', zip: 'application/zip' };
function browserSave(filename, data) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([data], { type: MIME[filename.split('.').pop()] || 'application/octet-stream' }));
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1e4);
}
async function save(filename, data) {
  try {
    browserSave(filename, data);
    toast('Saved ' + filename);
  } catch (e) { if (e?.code !== 'declined') toast('Save failed: ' + (e?.message || e?.code || 'unknown')); }
}
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = crcT[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) { // store-only zip
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = f.data instanceof Uint8Array ? f.data : typeof f.data === 'string' ? enc.encode(f.data) : new Uint8Array(f.data), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 0, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    parts.push(new Uint8Array(lh.buffer), name, data); central.push(new Uint8Array(ch.buffer), name); off += 30 + name.length + data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
function exportModel() { const j = structuredClone(HOUSE); j.exported_at = new Date().toISOString(); return JSON.stringify(j, null, 1); }
const README = `Home Twin model\nUnits: meters. Blender: File > Import > glTF (or Wavefront OBJ, Forward -Z, Up Y).\nObjects are named by stable model IDs. Source of truth: house.json (feet, z-up).\n`;
function printGeometry(scope, scale, minMm) {
  const minWallFt = (minMm / 1000) * scale / FT;
  const { root } = buildHouse(THREE, HOUSE, { minWallFt, includeGlass: false });
  const out = [];
  const levels = scope === 'one' ? [['all', root]] : ['L1', 'L2', 'roof', 'decking'].map(k => [k, root.getObjectByName(k)]).filter(x => x[1]);
  for (const [name, g] of levels) {
    const pos = []; g.traverse(o => { if (o.isMesh && o.userData.printable !== false) { const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry; pos.push(...geo.attributes.position.array); } });
    if (!pos.length) continue;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2)); const k = 1000 / scale; geo.scale(k, k, k);
    geo.computeBoundingBox(); geo.translate(-geo.boundingBox.min.x, -geo.boundingBox.min.y, -geo.boundingBox.min.z); geo.computeVertexNormals(); geo.computeBoundingBox();
    out.push({ name, geo });
  }
  return out;
}
function updatePrintSize() {
  const scale = +$('p-scale').value, k = 1000 / scale;
  const b = planBounds(), L1w = b.width * FT * k, L1d = b.depth * FT * k;
  $('p-size').textContent = `First floor footprint about ${Math.round(L1w)} × ${Math.round(L1d)} mm at 1:${scale}. Glass and screen panels are left out; walls under the minimum are thickened.`;
}
$('p-scale').onchange = updatePrintSize; updatePrintSize();
document.querySelectorAll('[data-export]').forEach(b => (b.onclick = async () => {
  const kind = b.dataset.export; b.disabled = true;
  try {
    if (kind === 'json') await save('home-twin-house.json', exportModel());
    if (kind === 'csv') { const lines = ['sensor,t,value', ...HOUSE.readings.map(r => `${r.sensor},${r.t},${r.value}`)]; if (!HOUSE.readings.length) lines.push(...HOUSE.sensors.filter(s => s.value != null).map(s => `${s.id},${new Date().toISOString()},${s.value}`)); await save('home-twin-readings.csv', lines.join('\n')); }
    if (kind === 'glb' || kind === 'obj') {
      const { root } = buildHouse(THREE, HOUSE); const sc = new THREE.Scene(); sc.add(root);
      if (kind === 'glb') { const buf = await new GLTFExporter().parseAsync(sc, { binary: true }); await save('home-twin-house-glb.zip', zip([{ name: 'house.glb', data: new Uint8Array(buf) }, { name: 'README.txt', data: README }, { name: 'house.json', data: exportModel() }])); }
      else { const txt = new OBJExporter().parse(sc); await save('home-twin-house-obj.zip', zip([{ name: 'house.obj', data: txt }, { name: 'README.txt', data: README }])); }
    }
    if (kind === 'stl') {
      const scale = +$('p-scale').value, parts = printGeometry($('p-parts').value, scale, +$('p-wall').value || 0);
      const files = parts.map(p => ({ name: `house_${p.name}_1-${scale}.stl`, data: new Uint8Array(new STLExporter().parse(new THREE.Mesh(p.geo), { binary: true }).buffer) }));
      const sizes = parts.map(p => { const s = p.geo.boundingBox.getSize(new THREE.Vector3()); return `${p.name}: ${s.x.toFixed(0)} x ${s.y.toFixed(0)} x ${s.z.toFixed(0)} mm`; }).join('\n');
      files.push({ name: 'README.txt', data: `Scale 1:${scale}, millimeters, Z up. Min wall ${$('p-wall').value} mm.\n${sizes}\n` });
      await save(`home-twin-stl-1-${scale}.zip`, zip(files));
    }
  } catch (err) { toast('Export failed: ' + err.message); }
  b.disabled = false;
}));

// ------------------------------------------------------------ theme + loop
function themeColors() {
  scene.background = new THREE.Color(css('--sky'));
  groundMat.color.set(css('--ground'));
  if (grid) { scene.remove(grid); grid.geometry.dispose(); }
  grid = new THREE.GridHelper(200 * FT, 40, new THREE.Color(css('--grid')), new THREE.Color(css('--grid'))); grid.position.set(planBounds().x * FT, -0.53 * FT, -planBounds().y * FT); // between the ground (-0.55) and the L1 slab bottom (-0.5) scene.add(grid);
  const e = new THREE.Color(css('--edge')); Object.values(edgeMats).forEach(m => m.color.copy(e));
  ramp.mid = OK.fromHex(css('--neutral') || '#f0efec');
  if (model) { applyCuts(); paintHeat(); }
  gzColors();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeColors);
new MutationObserver(themeColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

const keys = new Set();
addEventListener('keydown', (e) => { if (e.target.closest('input,select,textarea')) return; keys.add(e.key.toLowerCase()); if (e.key === 'Escape') { if (S.walking) overview(); deselect(); } });
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
function resize() { const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px'; labelRenderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(stage);
const clock = new THREE.Clock(); const tmp = new THREE.Vector3();
function loop() {
  const dt = Math.min(0.05, clock.getDelta());
  if (S.walking && keys.size) {
    const fwd = controls.target.clone().sub(camera.position); fwd.y = 0; fwd.normalize(); const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0));
    const mv = new THREE.Vector3(); if (keys.has('w') || keys.has('arrowup')) mv.add(fwd); if (keys.has('s') || keys.has('arrowdown')) mv.sub(fwd); if (keys.has('d') || keys.has('arrowright')) mv.add(right); if (keys.has('a') || keys.has('arrowleft')) mv.sub(right);
    if (mv.lengthSq()) { mv.normalize().multiplyScalar(1.6 * dt); camera.position.add(mv); controls.target.add(mv); }
  }
  controls.update(); updateGizmo();
  // near plane follows the orbit distance: a fixed 5 cm near plane leaves too little depth precision far away (floors shimmer)
  const nearWant = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) * 0.02, 0.05, 1.5);
  if (Math.abs(nearWant - camera.near) > camera.near * 0.15) { camera.near = nearWant; camera.updateProjectionMatrix(); }
  const anyLabel = S.labels || S.measure !== 'none';
  for (const l of roomLabels) l.visible = labelVisible(l, l.userData.isRoof ? S.roofLabels : anyLabel); // roof panel names are their own layer
  for (const l of sensorLabels) l.visible = labelVisible(l, S.values);
  renderer.render(scene, camera); labelRenderer.render(scene, camera);
  requestAnimationFrame(loop);
}

/*__PLUGINS__*/ // build.py inlines optional add-ons here (thermal simulation); they may wrap the functions above
// ------------------------------------------------------------ boot
themeColors();
build();
try { const saved = JSON.parse(localStorage.getItem('home-twin-sensors') || 'null'); if (saved && saved.sensors?.length) setSensors(saved.sensors, saved.readings || [], false); else { const d = demoData(); setSensors(d.sensors, d.readings, true); } } catch (e) { const d = demoData(); setSensors(d.sensors, d.readings, true); }
loadPrefs();
try { const t = localStorage.getItem('home-twin-tab'); if (t && $('tab-' + t)) $('tab-' + t).click(); } catch (e) {}
if (matchMedia('(max-width: 860px)').matches) { $('panel').classList.add('collapsed'); $('grip').textContent = '▴'; requestAnimationFrame(resize); } // phones: start with the panel collapsed
resize();
const narrow0 = stage.clientWidth < 600;
const initialBounds = planBounds(), initialDistance = initialBounds.span * (narrow0 ? 2.1 : 1.4) * FT;
CENTER.copy(homeCenter());
camera.position.copy(CENTER).add(new THREE.Vector3(-initialDistance * 0.6, initialDistance, initialDistance * 0.9)); controls.target.copy(CENTER);
if (narrow0 && camera.aspect < 0.86) camera.position.sub(CENTER).multiplyScalar(0.86 / camera.aspect).add(CENTER); // taller (panel-collapsed) phone stage: back off so the house still fits the width
loop();
window.__house = { get house() { return HOUSE; }, scene, camera, controls };
