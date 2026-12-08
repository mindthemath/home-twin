// thermal.mjs - coarse zonal-grid thermal model. Heat moves by conduction,
// radiation from the stoves to nearby surfaces, and buoyancy (warm air rises and spreads along ceilings; doorways and
// stairwells exchange air between spaces). Shared by the browser (live simulation, inlined by build.py) and Node
// (sim.mjs, offline runs), so both give the same numbers.
//
// Doorways and cased openings between rooms also carry a buoyant two-way flow (warm air out over the top, cool air back
// along the floor), sized by the standard doorway formula and spread over the near part of each room.
//
// Units: plan feet, °F, Btu, seconds (conductances in Btu/(s·°F)). Each 2 ft plan cell of each conditioned level has
// three nodes: floor-level air (0 to `split` ft), ceiling-level air (`split` ft up to the ceiling or roof underside) and a
// lumped mass node (floor, slab, furniture, wall surfaces). Porches are outdoors.
//
// Everything is driven by house.json (rooms, walls + openings, levels, floor_openings, roofs, heaters/fixtures) plus
// thermal.json (envelope U-values, air-mixing coefficients, weather and the stove schedule).

export const TH_RHOCP = 0.018; // volumetric heat capacity of air, Btu/(ft³·°F)

function thPip(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// segment p->q against a->b: returns distance along a->b of the crossing, or null
function thCross(p, q, a, b) {
  const rx = q[0] - p[0], ry = q[1] - p[1], sx = b[0] - a[0], sy = b[1] - a[1], d = rx * sy - ry * sx;
  if (Math.abs(d) < 1e-9) return null;
  const t = ((a[0] - p[0]) * sy - (a[1] - p[1]) * sx) / d, u = ((a[0] - p[0]) * ry - (a[1] - p[1]) * rx) / d;
  return t >= 0 && t <= 1 && u >= -1e-6 && u <= 1 + 1e-6 ? u * Math.hypot(sx, sy) : null;
}
const thOverlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// lowest roof underside above (x, y), absolute z; Infinity if no roof covers the point
function thRoofZ(house, x, y) {
  let z = Infinity;
  for (const r of house.roofs || []) {
    if (r.type === 'faces') {
      for (const f of r.faces) {
        const P = f.pts; if (!thPip([x, y], P.map(p => [p[0], p[1]]))) continue;
        const [a, b, c] = P, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (Math.abs(n[2]) > 1e-9) z = Math.min(z, a[2] - (n[0] * (x - a[0]) + n[1] * (y - a[1])) / n[2]);
      }
      continue;
    }
    if (!r.rect) continue;
    const [x0, y0, x1, y1] = r.rect; if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    if (r.type === 'gable') {
      const e = r.eave_z, rise = r.rise;
      z = Math.min(z, r.ridge_axis === 'x' ? e + rise * (1 - Math.abs(y - (y0 + y1) / 2) / ((y1 - y0) / 2)) : e + rise * (1 - Math.abs(x - (x0 + x1) / 2) / ((x1 - x0) / 2)));
    } else if (r.type === 'shed') {
      const lo = r.z_low, hi = r.z_high, s = r.high_side;
      const f = s === 'N' ? (y - y0) / (y1 - y0) : s === 'S' ? (y1 - y) / (y1 - y0) : s === 'E' ? (x - x0) / (x1 - x0) : (x1 - x) / (x1 - x0);
      z = Math.min(z, lo + (hi - lo) * f);
    }
  }
  return z;
}

// solar position (deg): altitude and azimuth clockwise from true north
function thSun(dayOfYear, solarHour, latDeg) {
  const R = Math.PI / 180, dec = 23.44 * Math.sin(R * (360 / 365) * (284 + dayOfYear)), H = 15 * (solarHour - 12);
  const sa = Math.sin(R * latDeg) * Math.sin(R * dec) + Math.cos(R * latDeg) * Math.cos(R * dec) * Math.cos(R * H);
  const alt = Math.asin(Math.max(-1, Math.min(1, sa))) / R;
  const az = (Math.atan2(Math.sin(R * H), Math.cos(R * H) * Math.sin(R * latDeg) - Math.tan(R * dec) * Math.cos(R * latDeg)) / R + 180 + 360) % 360;
  return { alt, az };
}

export function thCreate(house, cfg) {
  const dx = cfg.dx_ft ?? 2, A = dx * dx, split = cfg.air.split_ft ?? 4.5, lim = 0.12;
  const levels = [...house.levels].sort((a, b) => a.elevation - b.elevation);
  const simRooms = house.rooms.filter(r => r.conditioned !== false && !/porch/i.test(r.name));
  const xs = simRooms.flatMap(r => r.polygon.map(p => p[0])), ys = simRooms.flatMap(r => r.polygon.map(p => p[1]));
  const X0 = Math.floor(Math.min(...xs)), Y0 = Math.floor(Math.min(...ys));
  const NX = Math.ceil((Math.max(...xs) - X0) / dx), NY = Math.ceil((Math.max(...ys) - Y0) / dx), NC = NX * NY;
  const ctr = (c) => [X0 + ((c % NX) + 0.5) * dx, Y0 + (Math.floor(c / NX) + 0.5) * dx];

  // ---- time: clock hour at t = 0 from the ISO start (local time as written)
  function thHour(s) { const [h, m] = String(s).split(':').map(Number); return h + (m || 0) / 60; }
  const startM = /T(\d\d):(\d\d)/.exec(cfg.start), startHour = startM ? +startM[1] + +startM[2] / 60 : 0;

  // ---- active cells per level
  const grid = levels.map(() => new Int32Array(NC).fill(-1)), cells = [];
  levels.forEach((L, li) => {
    const rs = simRooms.filter(r => r.level === L.id), holes = (house.floor_openings || []).filter(o => o.level === L.id);
    for (let c = 0; c < NC; c++) {
      const p = ctr(c), room = rs.find(r => thPip(p, r.polygon)), hole = holes.some(o => thPip(p, o.polygon));
      if (!room && !hole) continue;
      grid[li][c] = cells.length; cells.push({ li, c, x: p[0], y: p[1], room: room ? room.id : null, roomObj: room, hole });
    }
  });
  const upperOf = (cell) => (cell.li + 1 < levels.length ? grid[cell.li + 1][cell.c] : -1), lowerOf = (cell) => (cell.li > 0 ? grid[cell.li - 1][cell.c] : -1);
  for (const cell of cells) { // ceiling height above the cell's own floor
    const L = levels[cell.li];
    if (upperOf(cell) >= 0 || cell.li === levels.length - 1 || cell.roomObj?.ceiling === 'flat') cell.ceil = cell.roomObj?.ceiling_height ?? L.height;
    else { const rz = thRoofZ(house, cell.x, cell.y) - L.elevation - 0.6; cell.ceil = isFinite(rz) ? Math.min(18, Math.max(L.height, rz)) : L.height; }
  }

  // ---- nodes: 3 per cell (0 floor air, 1 ceiling air, 2 mass)
  const N = cells.length * 3, Cap = new Float64Array(N), UAout = new Float64Array(N), UAgnd = new Float64Array(N), src = new Float64Array(N), base = new Float64Array(N);
  cells.forEach((cell, a) => {
    const hl = split, hh = Math.max(0.5, cell.ceil - split), mpf = cfg.mass.per_ft2[levels[cell.li].id] ?? 3;
    Cap[3 * a] = TH_RHOCP * A * hl; Cap[3 * a + 1] = TH_RHOCP * A * hh; Cap[3 * a + 2] = mpf * A;
    const inf = TH_RHOCP * cfg.envelope.ach / 3600; UAout[3 * a] += inf * A * hl; UAout[3 * a + 1] += inf * A * hh;
    cell.hh = hh;
  });

  // ---- links: static (conduction), floor-air / ceiling-air horizontal mixing, buoyant vertical exchange
  const L_a = [], L_b = [], L_g = [], L_t = [];
  const link = (a, b, g, t) => { L_a.push(a); L_b.push(b); L_g.push(g); L_t.push(t); };
  const E = cfg.envelope, H = (u) => u / 3600; // U in Btu/(h·ft²·°F) -> per second
  const wallsOf = levels.map(L => house.walls.filter(w => w.level === L.id));
  // solid parts of a wall at distance s along it (heights above the wall's level floor), minus door/opening holes
  function crossing(li, p, q) {
    const out = [];
    for (const w of wallsOf[li]) {
      const s = thCross(p, q, w.a, w.b); if (s == null) continue;
      const z0 = w.base || 0, z1 = z0 + w.height, holes = [], wins = [], doors = [], ops = [];
      for (const o of w.openings || []) if (s >= o.start && s <= o.end) {
        if (o.type === 'door' && o.operable && o.open === false) { doors.push([o.sill, o.head]); continue; } // a closed door: solid
        if (o.type !== 'window') ops.push(o);
        if (o.type === 'window' && o.operable && o.open !== false) holes.push([o.head - 0.45 * (o.head - o.sill), o.head]); // tilted-open hopper: air gets through the top ~45%
        else if (o.type === 'window') wins.push([o.sill, o.head]);
        else { holes.push([o.sill, o.head]); if (o.type === 'door') doors.push([o.sill, o.head]); }
      }
      out.push({ w, z0, z1, holes, wins, doors, ops });
    }
    return out;
  }
  const solidIn = (cr, z0, z1) => { let s = thOverlap(z0, z1, cr.z0, cr.z1); for (const [h0, h1] of cr.holes) s -= thOverlap(z0, z1, Math.max(h0, cr.z0), Math.min(h1, cr.z1)); return Math.max(0, s); };
  const openFrac = (crs, z0, z1) => { let f = 1; for (const cr of crs) f *= 1 - Math.min(1, solidIn(cr, z0, z1) / Math.max(1e-6, z1 - z0)); return f; };
  const northA = (house.coordinate_system?.north_angle_deg ?? 0);
  const solar = []; // {node, mass, area, az}
  const doorways = new Map(); // wall id + opening -> {w, o, pairs: [[cell on the a-b left, cell on the right]]}
  const edges = new Map();    // tall (cathedral) room -> upper-level room across an open edge: {pairs: [[tall cell, upper cell]], K}

  cells.forEach((cell, a) => {
    const L = levels[cell.li], p = [cell.x, cell.y];
    const lo = 3 * a, hi = 3 * a + 1, ms = 3 * a + 2;
    // within the cell: buoyant overturning between floor and ceiling air; air <-> mass by convection
    link(lo, hi, A, 3);
    const hm = H(cfg.mass.h) * A * cfg.mass.surface_mult;
    link(lo, ms, hm * 0.6, 0); link(hi, ms, hm * 0.4, 0);
    if (cell.li === 0) UAgnd[ms] += H(E.u_ground) * A;
    // vertical between levels
    const up = upperOf(cell);
    if (up >= 0) { if (cells[up].hole || cell.hole) link(hi, 3 * up, A, 4); else link(hi, 3 * up, H(E.u_floor_between) * A, 0); }
    else UAout[hi] += H(E.u_roof) * A;                               // roof / attic above
    if (cell.li > 0 && lowerOf(cell) < 0) UAout[ms] += H(E.u_floor_exposed) * A; // overhang: floor over outdoors
    // horizontal neighbours (+x, +y) and envelope faces (all four sides)
    const i = cell.c % NX, j = Math.floor(cell.c / NX);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj, inGrid = ni >= 0 && nj >= 0 && ni < NX && nj < NY, nc = nj * NX + ni;
      const b = inGrid ? grid[cell.li][nc] : -1, q = [cell.x + di * dx, cell.y + dj * dx], crs = crossing(cell.li, p, q);
      if (b >= 0) {
        if (di < 0 || dj < 0) continue; // each interior pair once
        const nb = cells[b], top = Math.min(cell.ceil, nb.ceil);
        const fl = openFrac(crs, 0, split), fh = openFrac(crs, split, top);
        if (fl > 0) link(lo, 3 * b, TH_RHOCP * dx * split * fl / dx, 1);
        if (fh > 0) link(hi, 3 * b + 1, TH_RHOCP * dx * (top - split) * fh / dx, 2);
        if (crs.length) { // conduction through the solid part of an interior wall (or a closed door)
          if (fl < 1) link(lo, 3 * b, H(E.u_interior ?? 0.35) * dx * split * (1 - fl), 0);
          if (fh < 1) link(hi, 3 * b + 1, H(E.u_interior ?? 0.35) * dx * (top - split) * (1 - fh), 0);
        }
        for (const cr of crs) for (const o of cr.ops) { // a doorway or cased opening between two cells: remember the pair, by side
          const key = cr.w.id + ':' + o.start, w = cr.w, left = (w.b[0] - w.a[0]) * (cell.y - w.a[1]) - (w.b[1] - w.a[1]) * (cell.x - w.a[0]) > 0;
          if (!doorways.has(key)) doorways.set(key, { w, o, pairs: [] });
          doorways.get(key).pairs.push(left ? [a, b] : [b, a]);
        }
        // a tall (cathedral) cell beside a lower ceiling that is the next floor up: the part above that floor faces the
        // upper level's air across the edge (open banister) unless an upper-level wall is in the way
        for (const [t, o] of [[cell, nb], [nb, cell]]) {
          const ti = t === cell ? a : b, ou = upperOf(o), dz = levels[t.li + 1] ? levels[t.li + 1].elevation - levels[t.li].elevation : 0;
          if (!dz || ou < 0 || t.ceil <= dz + 0.3 || upperOf(t) >= 0) continue;
          const eh = Math.min(t.ceil, dz + levels[t.li + 1].height) - dz; // height of the edge above the upper floor
          const f2 = openFrac(crossing(t.li + 1, [t.x, t.y], [o.x, o.y]), 0, eh); // open share of that height (upper-level walls)
          const gl = thOverlap(dz, t.ceil, dz, dz + split) * f2, gh = thOverlap(dz, t.ceil, dz + split, dz + levels[t.li + 1].height) * f2;
          if (gl > 0) link(3 * ti + 1, 3 * ou, TH_RHOCP * dx * gl / dx, 2);
          if (gh > 0) link(3 * ti + 1, 3 * ou + 1, TH_RHOCP * dx * gh / dx, 2);
          if (f2 > 0 && eh > 1) { const key = 'edge:' + t.room + '>' + cells[ou].room; if (!edges.has(key)) edges.set(key, { id: key, pairs: [], K: 0 }); const ed = edges.get(key); ed.pairs.push([ti, ou]); ed.K += dx * f2 * Math.pow(eh, 1.5); }
        }
        continue;
      }
      // envelope face: per layer, window / door / wall areas from the wall crossed (gable infill above a wall = wall)
      const face = (z0, z1) => {
        let win = 0, door = 0;
        for (const cr of crs) { for (const [h0, h1] of cr.wins) win += thOverlap(z0, z1, h0, h1); for (const [h0, h1] of cr.doors) door += thOverlap(z0, z1, h0, h1); }
        win = Math.min(win, z1 - z0); door = Math.min(door, z1 - z0 - win);
        return { win: win * dx, door: door * dx, wall: (z1 - z0 - win - door) * dx };
      };
      const az = (((Math.atan2(di, dj) * 180) / Math.PI - northA) + 360) % 360; // outward normal, true bearing
      for (const [node, z0, z1] of [[lo, 0, split], [hi, split, cell.ceil]]) {
        const f = face(z0, z1); UAout[node] += H(E.u_window) * f.win + H(E.u_door) * f.door + H(E.u_wall) * f.wall;
        if (f.win > 0) solar.push({ node, mass: ms, area: f.win, az });
      }
    }
  });

  // stoves: radiant share onto mass nodes in the same room within reach, convective share into the ceiling air above
  const stoves = [];
  for (const sc of cfg.stoves || []) {
    const ht = (house.heaters || []).find(h => h.id === sc.heater), fx = ht && (house.fixtures || []).find(f => f.id === ht.fixture);
    if (!fx) continue;
    const li = levels.findIndex(L => L.id === fx.level), [sx, sy] = fx.center;
    let best = -1, bd = 1e9; cells.forEach((cl, k) => { if (cl.li !== li) return; const d = Math.hypot(cl.x - sx, cl.y - sy); if (d < bd) { bd = d; best = k; } });
    if (best < 0) continue;
    const room = cells[best].room, rad = [], conv = [];
    // radiant share: the room's surfaces, nearer ones more (1/(d+3)); stays in the stove's room
    let rs = 0; cells.forEach((cl, k) => { if (cl.li !== li || cl.room !== room) return; const d = Math.hypot(cl.x - sx, cl.y - sy); if (d > (sc.reach_ft ?? 30)) return; const w = 1 / (d + 3); rad.push([3 * k + 2, w]); rs += w; });
    rad.forEach(r => (r[1] /= rs));
    // convective share: the plume rises to the ceiling and spreads along it as a warm jet within minutes -- far faster
    // than the grid's mixing can carry it -- so it lands in the ceiling air of the connected open space, fading with the
    // distance walked along open ceiling (doorway heads and solid walls stop it): weight exp(-d / spread_ft)
    const Lsp = sc.spread_ft ?? 9, dist = new Map([[3 * best + 1, 0]]), queue = [3 * best + 1], adj = new Map();
    for (let k = 0; k < L_a.length; k++) {
      if (L_t[k] !== 2 || L_a[k] % 3 !== 1 || L_b[k] % 3 !== 1 || cells[(L_a[k] - 1) / 3].li !== cells[(L_b[k] - 1) / 3].li) continue;
      const ca = cells[(L_a[k] - 1) / 3], open = L_g[k] / (TH_RHOCP * Math.max(0.5, Math.min(ca.ceil, cells[(L_b[k] - 1) / 3].ceil) - split));
      if (open < 0.5) continue;
      for (const [u, v] of [[L_a[k], L_b[k]], [L_b[k], L_a[k]]]) { if (!adj.has(u)) adj.set(u, []); adj.get(u).push(v); }
    }
    while (queue.length) { const u = queue.shift(), du = dist.get(u); if (du >= Lsp * 3) continue; for (const v of adj.get(u) || []) if (!dist.has(v)) { dist.set(v, du + dx); queue.push(v); } }
    let cs = 0; for (const [n, d] of dist) { const w = Math.exp(-d / Lsp); conv.push([n, w]); cs += w; }
    conv.forEach(r => (r[1] /= cs));
    // load times: [day, "HH:MM"] relative to the start date
    const loads = (sc.loads || []).map(ld => ({ ...ld, t0: ((ld.day || 0) * 24 + thHour(ld.at) - startHour) * 3600 }));
    // mode: 'schedule' (the configured loads), 'tend' (someone keeps it fed around tend_btuh: reloads whenever the fire falls
    // below ~85% of that, at most every 40 min) or 'out' (no new loads; what is burning finishes)
    stoves.push({ id: sc.heater, fixture: fx.id, name: sc.name || sc.heater, x: sx, y: sy, level: fx.level, radiant: sc.radiant ?? 0.5, rad, conv,
      loads, sched: loads, mode: sc.mode || 'schedule', tend: sc.tend_btuh ?? 25000, max: sc.max_btuh ?? 50000, q: 0, lastLoad: -1e9 });
  }

  // ---- doorway exchange: buoyant counterflow through each interior doorway / cased opening. With the two sides at
  // different temperatures, warm air leaves over the top and cool air returns along the floor:
  //   Q = Cd/3 · W · H^1.5 · sqrt(g · ΔT / T)   (ft³/s; ΔT between the sides' near-field air, T absolute; K = W · H^1.5)
  // modelled as a closed loop warm-ceiling -> cool-ceiling -> cool-floor -> warm-floor -> warm-ceiling, each leg an inflow at
  // the upstream layer's mean temperature (exactly energy-conserving). Each side's layers are its cells near the opening,
  // weighted exp(-d / door_spread_ft) by distance walked through open air (the gravity current fans out into the room).
  //
  // Stairwells (each floor opening over a stair) get the same loop, warm air up the hole into the upper floor's ceiling
  // air, cool air down the stairs into the lower floor's floor air, sized by the full-scale stairwell measurements of
  // Peppes, Santamouris & Asimakopoulos (Building and Environment 36, 2001, tracer gas, two-storey house, 3-4 m² openings):
  //   Q = C · A/2 · sqrt(g · H) · (ΔT/T)^0.3,   C = 0.1469 (on half the opening each way), H = 0.3 m (their floor, ~1 ft)
  // which reproduces their table (e.g. 0.17 m³/s through 4 m² at 6 °C),
  // with ΔT between the floors' air near the stair (their ΔT is the two floors' mean temperatures). Only while the lower
  // floor is warmer; the other way round the air is stably stratified and only the small `w_stable` link is left.
  const A_ = cfg.air, Ls = A_.door_spread_ft ?? 8, Cd = A_.door_cd ?? 0.6, Cs = A_.stair_c ?? 0.1469, exch = [];
  if (Cd > 0 || Cs > 0) {
    const adjOf = (type) => { const m = new Map(); for (let k = 0; k < L_a.length; k++) if (L_t[k] === type) for (const [u, v] of [[L_a[k], L_b[k]], [L_b[k], L_a[k]]]) { if (!m.has(u)) m.set(u, []); m.get(u).push(v); } return m; };
    const adj = { 0: adjOf(1), 1: adjOf(2) };
    const elems = [];
    if (Cd > 0) for (const { w, o, pairs } of doorways.values()) {
      const top = Math.min(o.head, (w.base || 0) + w.height, ...pairs.flat().map(c => cells[c].ceil)), H = top - o.sill;
      if (H < 1 || top < split + 0.3 || o.sill > split - 0.3) continue; // needs both layers
      elems.push({ id: w.id, at: o.start, K: (o.end - o.start) * Math.pow(H, 1.5), pairs });
    }
    // the open edge from a cathedral ceiling to the upper floor (banister): warm air off the top into the upper hall, cool air
    // from the upper floor spilling back down into the tall room
    if (Cd > 0) for (const ed of edges.values()) elems.push({ id: ed.id, K: ed.K, pairs: ed.pairs });
    if (Cs > 0) for (const o of house.floor_openings || []) { // [cell below, hole cell] pairs: left = the lower floor
      const li = levels.findIndex(L => L.id === o.level), pairs = [];
      cells.forEach((cl, k) => { if (cl.li === li && cl.hole && thPip([cl.x, cl.y], o.polygon)) { const lo = lowerOf(cl); if (lo >= 0) pairs.push([lo, k]); } });
      let area = 0; o.polygon.forEach((p, i) => { const q = o.polygon[(i + 1) % o.polygon.length]; area += p[0] * q[1] - q[0] * p[1]; });
      if (pairs.length) elems.push({ id: o.id, stair: true, area: Math.abs(area) / 2, pairs, Ls: A_.stair_spread_ft ?? 10 });
    }
    for (const { id, at, K, pairs, stair, area, Ls: Le = Ls } of elems) {
      const cut = new Set(pairs.map(([p, q]) => p + ',' + q).concat(pairs.map(([p, q]) => q + ',' + p)));
      const side = (seeds, layer) => { // weighted node set over one side's layer (a stair's sides stay on their own floor)
        const li = cells[seeds[0]].li, dist = new Map(seeds.map(c => [3 * c + layer, 0])), queue = [...dist.keys()];
        while (queue.length) { const u = queue.shift(), du = dist.get(u); if (du >= Le * 2.5) continue; for (const v of adj[layer].get(u) || []) if (!dist.has(v) && !cut.has(((u / 3) | 0) + ',' + ((v / 3) | 0)) && (!stair || cells[(v / 3) | 0].li === li)) { dist.set(v, du + dx); queue.push(v); } }
        const n = [...dist.keys()], wt = n.map(k => Math.exp(-dist.get(k) / Le)), sw = wt.reduce((x, y) => x + y, 0);
        return { n: Int32Array.from(n), w: Float64Array.from(wt.map(x => x / sw)) };
      };
      const L0 = [...new Set(pairs.map(p => p[0]))], R0 = [...new Set(pairs.map(p => p[1]))];
      const e = { id, at, K, stair: !!stair, area, sets: [side(L0, 0), side(L0, 1), side(R0, 0), side(R0, 1)], q: 0 }; // [left lo, left hi, right lo, right hi]
      e.vmax = Math.min(...e.sets.map(st => Math.min(...Array.from(st.n, (k, i) => Cap[k] / TH_RHOCP / st.w[i])))); // ft³ a leg may move per update
      exch.push(e);
    }
  }
  const exMean = new Float64Array(4);
  function exchange(T, dts) {
    for (const e of exch) {
      for (let s = 0; s < 4; s++) { const st = e.sets[s]; let v = 0; for (let i = 0; i < st.n.length; i++) v += st.w[i] * T[st.n[i]]; exMean[s] = v; }
      const dT = (exMean[0] + exMean[1] - exMean[2] - exMean[3]) / 2, Tm = (exMean[0] + exMean[1] + exMean[2] + exMean[3]) / 4 + 459.67;
      let q = e.stair ? (dT > 0 ? (Cs / 2) * e.area * Math.sqrt(32.2 * 0.98) * Math.pow(dT / Tm, 0.3) : 0) // left = lower floor
        : (Cd / 3) * e.K * Math.sqrt((32.2 * Math.abs(dT)) / Tm);
      q = Math.min(q, (0.35 * e.vmax) / dts); e.q = dT >= 0 ? q : -q; e.heat = 0; // + : left side warmer, its warm air flows right
      if (q < 1e-6) continue;
      const [wl, wh, cl, ch] = dT >= 0 ? [0, 1, 2, 3] : [2, 3, 0, 1], k = q * dts;
      e.heat = 3600 * TH_RHOCP * q * (exMean[wh] - exMean[cl]); // Btu/h carried to the cooler side
      for (const [from, to] of [[wh, ch], [ch, cl], [cl, wl], [wl, wh]]) { // loop legs, all from the means taken before the update
        const st = e.sets[to], Tin = exMean[from];
        for (let i = 0; i < st.n.length; i++) { const n = st.n[i]; T[n] += (TH_RHOCP * k * st.w[i] * (Tin - T[n])) / Cap[n]; }
      }
    }
  }

  // ---- box fans: a forced closed loop. The jet carries Q (ft³/s) forward through the floor air (or the ceiling air, for a
  // fan up high) along the fan's axis until a wall stops it or it runs out of throw; the same Q comes back the other way
  // through the other layer and is drawn in at the fan. The 2 ft grid can't resolve a jet, so this stands in for it. Each
  // station along the path is a weighted set of cells across the jet, widening with distance and never reached through a
  // wall; each leg is an inflow at the upstream set's mean temperature, like the doorway loops, so energy is conserved
  // exactly. A real jet also drags in the air around it (a free jet's flow grows by roughly a third of its diameter's worth
  // per diameter travelled) and stirs the room it crosses, so each station also trades `entrain_per_ft` x Q per foot with
  // the air around it, both layers, out to a few feet past the jet (never through a wall). Substepped so no node turns
  // over more than ~40% of its air per update.
  const FC = cfg.fans || {}, openL = new Map(); // same-level neighbour pair -> [open share of the floor layer, of the ceiling layer]
  for (let k = 0; k < L_a.length; k++) {
    const t = L_t[k]; if (t !== 1 && t !== 2) continue;
    const ca = (L_a[k] / 3) | 0, cb = (L_b[k] / 3) | 0; if (cells[ca].li !== cells[cb].li) continue;
    const key = Math.min(ca, cb) + ',' + Math.max(ca, cb), o = openL.get(key) || [0, 0];
    o[t - 1] = L_g[k] / (TH_RHOCP * (t === 1 ? split : Math.max(1e-6, Math.min(cells[ca].ceil, cells[cb].ceil) - split)));
    openL.set(key, o);
  }
  const cellAtLi = (li, x, y) => { const i = Math.floor((x - X0) / dx), j = Math.floor((y - Y0) / dx); return i < 0 || j < 0 || i >= NX || j >= NY ? -1 : grid[li][j * NX + i]; };
  const ij = (c) => [cells[c].c % NX, (cells[c].c / NX) | 0];
  function pass(a, b, jl) { // can the jet (layer jl) cross from cell a to cell b, with room for the return in the other layer?
    if (a === b) return true;
    const [ia, ja] = ij(a), [ib, jb] = ij(b), di = Math.abs(ia - ib), dj = Math.abs(ja - jb);
    if (di + dj === 1) { const o = openL.get(Math.min(a, b) + ',' + Math.max(a, b)) || [0, 0]; return o[jl] >= 0.5 && o[1 - jl] >= 0.15; }
    if (di === 1 && dj === 1) for (const mid of [grid[cells[a].li][jb * NX + ia], grid[cells[a].li][ja * NX + ib]]) if (mid >= 0 && pass(a, mid, jl) && pass(mid, b, jl)) return true;
    return false;
  }
  const fanLoops = [];
  // a fan aimed up a stair (or down one, from the top) sends its jet along the run to the other floor: `stair_carry` of it
  // (a guess: much of a jet aimed up a stair hits the treads and turns back) goes on along the same heading on that floor,
  // arriving in its floor air; the rest turns back at the foot (or head) of the stair. The return comes back the same way.
  const UP = { '+x': [1, 0], '-x': [-1, 0], '+y': [0, 1], '-y': [0, -1] };
  const stairAt = (x, y) => (house.stairs || []).find(st => !st.exterior && x >= Math.min(st.x0, st.x1) && x <= Math.max(st.x0, st.x1) && y >= Math.min(st.y0, st.y1) && y <= Math.max(st.y0, st.y1));
  function buildFan(f) {
    const li = levels.findIndex(L => L.id === f.level), sp = Math.max(0, Math.min(3, Math.round(f.speed || 0)));
    const Q = (FC.cfm || [0, 1100, 1500, 2000])[sp] / 60, thr = (FC.throw_ft || [0, 14, 20, 26])[sp], jl = f.high ? 1 : 0, carry = FC.stair_carry ?? 0.5;
    const a = ((f.deg || 0) * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a), c0 = li < 0 ? -1 : cellAtLi(li, f.x, f.y);
    const out = { id: f.id, level: f.level, x: f.x, y: f.y, deg: f.deg || 0, speed: sp, high: !!f.high, cfm: Q * 60, reach: 0, stop: c0 < 0 ? 'outside' : 'throw', end: [f.x, f.y], climb: null };
    if (c0 < 0 || !Q) return out;
    // walk the axis until a wall (or the edge of the heated space) stops it, following a stair to the other floor once
    let cur = c0, cli = li, lay = jl, s = 0.25, climb = null; const axis = [[0, c0]];
    for (; s <= thr; s += 0.25) {
      const px = f.x + ux * s, py = f.y + uy * s, c = cellAtLi(cli, px, py);
      if (climb && climb.s1 == null && !(c >= 0 && (climb.dz > 0 ? cells[c].hole : upperOf(cells[c]) >= 0 && cells[upperOf(cells[c])].hole))) climb.s1 = s; // off the stair
      if (c === cur) continue;
      if (c < 0 || !pass(cur, c, lay)) { out.stop = 'wall'; break; }
      cur = c; axis.push([s, c]);
      if (climb) continue;
      const st = stairAt(px, py), dir = st && UP[st.up], al = dir ? ux * dir[0] + uy * dir[1] : 0, up = upperOf(cells[c]);
      let to = -1, dz = 0;
      if (al >= 0.5 && up >= 0 && cells[up].hole) { to = up; dz = levels[cli + 1].elevation - levels[cli].elevation; }  // up the stair from its foot
      else if (al <= -0.5 && cells[c].hole && lowerOf(cells[c]) >= 0) { to = lowerOf(cells[c]); dz = levels[cli - 1].elevation - levels[cli].elevation; } // down it from the top
      if (to < 0) continue;
      climb = { s0: s, s1: null, dz, level: levels[cells[to].li].id, k: 0 }; cur = to; cli = cells[to].li; lay = 0; axis.push([s, to]);
    }
    const reach = Math.max(0.5, Math.min(s, thr) - 0.25); out.reach = reach; out.end = [f.x + ux * reach, f.y + uy * reach];
    if (climb) { if (climb.s1 == null) climb.s1 = reach; out.climb = { s0: climb.s0, s1: climb.s1, dz: climb.dz, level: climb.level, carry }; }
    const hw = (sc) => (FC.half_width_ft ?? 0.9) + (FC.spread ?? 0.11) * Math.max(0, sc);
    const slice = (sc, w0) => { // cells across the jet at distance sc along it, weighted by distance from the axis point, on that point's floor
      const px = f.x + ux * sc, py = f.y + uy * sc; let seed = c0; for (const [sa, c] of axis) if (sa <= sc) seed = c;
      const sl = cells[seed].li, sj = sl === li ? jl : 0, seen = new Set([seed]), q = [seed], n = [], w = [];
      while (q.length) {
        const c = q.shift(), cl = cells[c], rx = cl.x - px, ry = cl.y - py, lon = rx * ux + ry * uy, lat = ry * ux - rx * uy;
        const wt = Math.exp(-(lat * lat) / (w0 * w0) - (lon * lon) / (dx * dx)); if (wt < 0.08 && c !== seed) continue;
        n.push(c); w.push(Math.max(wt, 0.08));
        const [i, j] = ij(c);
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue; const nb = grid[sl][nj * NX + ni]; if (nb < 0 || seen.has(nb) || !pass(c, nb, sj)) continue; seen.add(nb); q.push(nb); }
      }
      const sw = w.reduce((x, y) => x + y, 0); return { n, w: w.map(x => x / sw), jl: sj };
    };
    const st = [slice(-0.5, 1.5)]; for (let sc = 1; sc <= Math.max(1, reach - 0.5); sc += dx) st.push(slice(sc, hw(sc)));
    const set = (sl, layer) => ({ n: Int32Array.from(sl.n, c => 3 * c + layer), w: Float64Array.from(sl.w) });
    const J = st.map(sl => set(sl, sl.jl)), R = st.map(sl => set(sl, 1 - sl.jl)), legs = [];
    let kc = st.findIndex((sl, k) => k > 0 && cells[sl.n[0]].li !== li); if (kc < 0) kc = st.length; // first station on the other floor
    const qAt = (k) => (k >= kc ? Q * carry : Q), last = st.length - 1;
    for (let k = 0; k < last; k++) legs.push([J[k], J[k + 1], qAt(k + 1)]);   // the jet, forward
    if (kc <= last) legs.push([J[kc - 1], R[kc - 1], Q * (1 - carry)]);       // the part that doesn't make it up (or down) the stair turns back
    legs.push([J[last], R[last], qAt(last)]);                                 // turns at the far end
    for (let k = last; k > 0; k--) legs.push([R[k], R[k - 1], qAt(k)]);      // comes back through the other layer
    legs.push([R[0], J[0], Q]);                                               // and is drawn into the fan
    const ent = FC.entrain_per_ft ?? 0.15;
    if (ent > 0) st.forEach((sl, k) => { // entrainment: the jet at this station trades air with its surroundings, both ways
      const sc = k === 0 ? -0.5 : 1 + (k - 1) * dx, r = 2 * hw(sc) + (FC.stir_ft ?? 3), amb = slice(sc, r), qe = qAt(k) * ent * dx, j = sl.jl;
      const A = { n: Int32Array.from([...amb.n.map(c => 3 * c + j), ...amb.n.map(c => 3 * c + 1 - j)]), w: Float64Array.from([...amb.w.map(x => 0.65 * x), ...amb.w.map(x => 0.35 * x)]) };
      legs.push([A, J[k], qe], [J[k], A, qe]);
    });
    const inflow = new Map(); for (const [, to, q] of legs) for (let i = 0; i < to.n.length; i++) inflow.set(to.n[i], (inflow.get(to.n[i]) || 0) + q * to.w[i]);
    let rmax = 0; for (const [n, q] of inflow) rmax = Math.max(rmax, (q * TH_RHOCP) / Cap[n]); // per second, the busiest node
    fanLoops.push({ Q, legs, rmax, mean: new Float64Array(legs.length), nodes: Int32Array.from(inflow.keys()) });
    out.stations = st.length;
    return out;
  }
  const fD = new Float64Array(N);
  function fanFlow(T, dts) {
    for (const F of fanLoops) {
      const nsub = Math.max(1, Math.ceil((F.rmax * dts) / 0.4)), h = dts / nsub, L = F.legs;
      for (let s = 0; s < nsub; s++) {
        for (let i = 0; i < L.length; i++) { const from = L[i][0]; let v = 0; for (let j = 0; j < from.n.length; j++) v += from.w[j] * T[from.n[j]]; F.mean[i] = v; }
        for (let i = 0; i < L.length; i++) { const to = L[i][1], Tin = F.mean[i], k = TH_RHOCP * L[i][2] * h; for (let j = 0; j < to.n.length; j++) { const n = to.n[j]; fD[n] += k * to.w[j] * (Tin - T[n]); } }
        for (const n of F.nodes) { T[n] += fD[n] / Cap[n]; fD[n] = 0; } // all legs from the same state: a node in several sets stays exact
      }
    }
  }

  // ---- weather
  const startDate = new Date(cfg.start), doy0 = Math.floor((Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()) - Date.UTC(startDate.getUTCFullYear(), 0, 0)) / 864e5);
  const W = cfg.weather, Sol = cfg.solar || {};
  const outdoor = (t) => { const h = startHour + t / 3600; return W.mean_f - W.swing_f * Math.cos((2 * Math.PI * (h - W.coldest_hour)) / 24); };
  const stoveQ = (s, t) => { let q = 0; for (const ld of s.loads) { if (t - ld.t0 > ld.tau_h * 6 * 3600) continue; const u = (t - ld.t0) / 3600; if (u <= 0) continue; q += ld.peak_btuh * (1 - Math.exp(-u / ((ld.ramp_min ?? 25) / 60))) * Math.exp(-u / ld.tau_h); } return q; };

  // ---- typed arrays for the hot loop
  const NL = L_a.length, la = Int32Array.from(L_a), lb = Int32Array.from(L_b), lg = Float64Array.from(L_g), lt = Uint8Array.from(L_t);
  const lcap = new Float64Array(NL); for (let k = 0; k < NL; k++) lcap[k] = lim * Math.min(Cap[la[k]], Cap[lb[k]]);
  const T = new Float64Array(N), dQ = new Float64Array(N), EX_EVERY = 5;
  // background heat: a stand-in for the boiler + baseboards until they are modelled -- holds each cell's floor air at a
  // setback with a smooth proportional ramp (full output 1 °F below the setpoint)
  const BG = cfg.background || null, bgMax = BG ? (BG.max_btuh_per_ft2 * A) / 3600 : 0;
  const m = {
    t: 0, T, cells, levels, background: !!(BG && BG.on !== false), bgQ: 0, grid, NX, NY, X0, Y0, dx, split, stoves, start: cfg.start,
    info: { cells: cells.length, nodes: N, links: NL, doorways: exch.filter(e => !e.stair).length, stairs: exch.filter(e => e.stair).length }, doorways: exch.filter(e => !e.stair), stairs: exch.filter(e => e.stair), fans: [],
    // place the box fans ([{id, level, x, y, deg (plan, counter-clockwise from +x), speed 0-3, high}]); cheap, no grid rebuild
    setFans(list) { fanLoops.length = 0; this.fans = (list || []).map(buildFan); this.info.fans = fanLoops.length; return this.fans; },
    diag: { UAout, UAgnd, Cap, src, fanLoops, la, lb, lg, lt },
    // one armful of wood now: output ramps over ~25 min, then burns down (time constant ~3 h)
    addWood(st, t = this.t, peak = st.tend) { st.loads = [...st.loads, { t0: t, peak_btuh: peak, tau_h: 3, ramp_min: 25, manual: true }]; st.lastLoad = t; this._sol = -1; },
    setMode(st, mode) { st.mode = mode; if (mode === 'schedule') st.loads = [...st.sched.filter(ld => ld.t0 > this.t), ...st.loads.filter(ld => ld.t0 <= this.t)]; this._sol = -1; },
    // carry the run over from a model of the same house grid (e.g. after a window was opened or closed)
    adopt(prev) {
      if (!prev || prev.T.length !== T.length) return false;
      T.set(prev.T); this.t = prev.t; this.background = prev.background; this._sol = -1;
      for (const st of stoves) { const o = prev.stoves.find(p => p.id === st.id); if (o) Object.assign(st, { loads: o.loads, mode: o.mode, tend: o.tend, lastLoad: o.lastLoad, q: o.q }); }
      return true;
    },
    _ex: 0,
    reset() { this.t = 0; for (const st of stoves) { st.loads = st.sched; st.lastLoad = -1e9; st.q = 0; } T.fill(cfg.initial_f); for (let n = 0; n < N; n += 3) T[n + 2] = cfg.initial_mass_f ?? cfg.initial_f; this._sol = -1; },
    outdoor() { return outdoor(this.t); },
    date() { return new Date(startDate.getTime() + this.t * 1000); },
    step(seconds) {
      const dt = cfg.dt_s ?? 1, n = Math.max(1, Math.round(seconds / dt)), Tg = cfg.ground_f;
      for (let s = 0; s < n; s++) {
        const t = this.t, To = outdoor(t);
        if (this._sol < 0 || t - this._sol >= 60) { // stoves and sun update once a sim-minute
          this._sol = t; src.fill(0);
          for (const st of stoves) {
            const live = st.mode === 'schedule' ? st.loads : st.loads.filter(ld => ld.t0 <= t || ld.manual); // tend/out: drop future scheduled loads
            if (live !== st.loads) st.loads = live;
            if (st.mode === 'tend' && t - st.lastLoad > 2400 && stoveQ(st, t) < st.tend * 0.85) this.addWood(st, t, st.tend * 0.6);
            st.q = Math.min(st.max, stoveQ(st, t)); const qs = st.q / 3600; for (const [k, w] of st.rad) src[k] += qs * st.radiant * w; for (const [k, w] of st.conv) src[k] += qs * (1 - st.radiant) * w; }
          if (Sol.lat != null) {
            const h = startHour + t / 3600, sun = thSun(doy0 + Math.floor(h / 24), (h % 24) + (Sol.solar_offset_h ?? 0), Sol.lat);
            this.sun = sun;
            if (sun.alt > 1) {
              const am = 1 / Math.sin((sun.alt * Math.PI) / 180), dni = 1100 * Math.pow(0.7, Math.pow(am, 0.678)) * 0.317 * (Sol.clear ?? 0.8); // Btu/(h·ft²)
              const diff = 0.12 * dni * 0.5, cA = Math.cos((sun.alt * Math.PI) / 180);
              for (const w of solar) { const inc = Math.max(0, cA * Math.cos(((sun.az - w.az) * Math.PI) / 180)); const q = (Sol.shgc ?? 0.5) * w.area * (dni * inc + diff) / 3600; src[w.mass] += 0.8 * q; src[w.node] += 0.2 * q; }
            }
          }
        }
        dQ.fill(0);
        for (let k = 0; k < NL; k++) {
          const a = la[k], b = lb[k], d = T[b] - T[a]; let g = lg[k];
          switch (lt[k]) {
            case 1: g *= A_.d_lo + A_.d_dt * Math.sqrt(Math.abs(d)); break;           // floor-level air mixing
            case 2: g *= A_.d_hi + A_.d_dt * Math.sqrt(Math.abs(d)); break;           // ceiling-level air (warm jets spread faster)
            case 3: g *= TH_RHOCP * (d < 0 ? A_.w_unstable + A_.w_dt * Math.sqrt(-d) : A_.w_stable); break; // a = lower air: warmer below overturns
            case 4: g *= TH_RHOCP * (Cs > 0 ? A_.w_stable * 4 : d < 0 ? 0.1 + A_.w_dt * Math.sqrt(-d) : A_.w_stable * 4); break; // across a stair hole (the stairwell loop carries the buoyant flow)
          }
          if (g * dt > lcap[k]) g = lcap[k] / dt;
          const f = g * d; dQ[a] += f; dQ[b] -= f;
        }
        if (BG && this.background) { let tot = 0; for (let n2 = 0; n2 < N; n2 += 3) { const u = BG.setpoint_f - T[n2]; if (u > 0) { const q = bgMax * Math.min(1, u); dQ[n2] += q; tot += q; } } this.bgQ = tot * 3600; } else this.bgQ = 0;
        for (let n2 = 0; n2 < N; n2++) T[n2] += ((dQ[n2] + UAout[n2] * (To - T[n2]) + UAgnd[n2] * (Tg - T[n2]) + src[n2]) * dt) / Cap[n2];
        this.t += dt;
        if (exch.length && ++this._ex >= EX_EVERY) { this._ex = 0; exchange(T, EX_EVERY * dt); } // doorway flows: slower, so every few steps
        if (fanLoops.length) fanFlow(T, dt);
      }
    },
    cellAt(levelId, x, y) {
      const li = levels.findIndex(L => L.id === levelId); if (li < 0) return -1;
      const i = Math.floor((x - X0) / dx), j = Math.floor((y - Y0) / dx); if (i < 0 || j < 0 || i >= NX || j >= NY) return -1;
      return grid[li][j * NX + i];
    },
    // air temperature at height h above the level's floor (linear between the two layer centres)
    at(cellIdx, h) {
      const cl = cells[cellIdx], zl = split / 2, zh = split + cl.hh / 2, lo = T[3 * cellIdx], hi = T[3 * cellIdx + 1];
      if (h <= zl) return lo; if (h >= zh) return hi; return lo + ((hi - lo) * (h - zl)) / (zh - zl);
    },
    sample(levelId, x, y, h) { const k = this.cellAt(levelId, x, y); return k < 0 ? null : this.at(k, h); },
  };
  m.reset(); m.setFans(FC.placed);
  return m;
}

// sensors for the simulation demo: thermal.json `sensors` ({id, label, room | x,y, h}); a room-only entry sits at the
// active cell nearest the room's centroid
export function thSensors(house, cfg, model) {
  return (cfg.sensors || []).map(s => {
    const room = house.rooms.find(r => r.id === s.room), level = s.level || room?.level;
    let x = s.x, y = s.y;
    if (x == null && room) {
      const P = room.polygon; let cx = 0, cy = 0; for (const p of P) { cx += p[0]; cy += p[1]; } cx /= P.length; cy /= P.length;
      let best = null, bd = 1e9;
      for (const cl of model.cells) if (cl.room === room.id) { const d = Math.hypot(cl.x - cx, cl.y - cy); if (d < bd) { bd = d; best = cl; } }
      if (best) { x = best.x; y = best.y; }
    }
    return { id: 'sim-' + s.id, label: s.label, level, room: s.room || null, position: [+(+x).toFixed(1), +(+y).toFixed(1), s.h ?? 4], quantity: 'temperature', unit: 'F', demo: true };
  });
}

// offline run: {sensors, readings, meta} sampled every `everyMin` minutes
export function thRun(house, cfg, { everyMin = 15, onProgress } = {}) {
  const m = thCreate(house, cfg), sensors = thSensors(house, cfg, m), readings = [], stoveLog = [], every = everyMin * 60;
  const total = (cfg.hours ?? 24) * 3600;
  for (let t = 0; t <= total; t += every) {
    if (t > 0) m.step(every);
    const iso = m.date().toISOString().replace('.000Z', 'Z');
    for (const s of sensors) { const v = m.sample(s.level, s.position[0], s.position[1], s.position[2]); if (v != null) readings.push({ sensor: s.id, t: iso, value: +v.toFixed(1) }); }
    stoveLog.push({ t: iso, outdoor_f: +m.outdoor().toFixed(1), background_btuh: Math.round(m.bgQ), stoves: Object.fromEntries(m.stoves.map(st => [st.id, Math.round(st.q)])) });
    if (onProgress) onProgress(t / total);
  }
  return { sensors, readings, meta: { model: 'thermal.mjs zonal grid', start: cfg.start, hours: cfg.hours, every_min: everyMin, info: m.info, log: stoveLog } };
}
