// house-builder.js - turns a house-model/1.0 JSON into three.js meshes.
// Shared by the browser explorer and the Node export script.
// Plan frame: feet, x east, y north, z up. Output: meters, three.js Y-up (north = -Z),
// transforms baked into geometry so every mesh sits at identity (clean GLB/OBJ/STL).

export const PALETTE = {
  wall_exterior: 0x9a7b5c, wall_interior: 0xe9dcc4, screen_frame: 0x6f5a45, screen: 0x3b4a46,
  glass: 0xa9cfe0, floor_wood: 0xc79a62, floor_tile: 0xcfcac0, floor_brick: 0xa45a43,
  floor_concrete: 0xb3b0aa, floor_plywood: 0xd2b27a, floor_painted_plywood: 0xe4e0d6,
  floor_brick_wood: 0xb67a52, floor_deck: 0x9c7f5f, stair: 0xb88a55, roof: 0x5d6b6b,
  roof_end: 0x8c6f53, sheathing: 0x9a7650, hearth: 0x55524d, door: 0x7b3328, door_frame: 0x8a6a4e, cabinet: 0xece6da, pine: 0xd8b27a, fixture: 0x4b4743, chimney: 0x8d5f4b, post: 0x7a5a3c, brick: 0xa45a43,
  // heating: baseboard enclosures coloured by hot-water zone, propane wall furnaces (greyed when not working), the boiler
  hwbb: 0x4a82b8,
  wall_furnace: 0xcdbf9f, wall_furnace_off: 0x8f8b84, boiler: 0xf1f0ea,
};

export function buildHouse(THREE, house, opts = {}) {
  const o = Object.assign({ minWallFt: 0, includeGlass: true, includeScreens: true, includeRoof: true, materials: null }, opts);
  const F = house.meters_per_unit || 0.3048;
  const M = new THREE.Matrix4().makeScale(F, F, F).premultiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
  const levels = Object.fromEntries(house.levels.map(l => [l.id, l]));
  const mats = {};
  const mat = (key) => {
    if (key.startsWith('hwbb_') && !(key in PALETTE)) key = 'hwbb';
    if (o.materials) return o.materials(key);
    return mats[key] ||= new THREE.MeshStandardMaterial({ color: PALETTE[key] ?? 0x888888, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  };

  // ---------- geometry helpers (plan frame) ----------
  function merge(geoms) {
    const pos = [], nor = [];
    for (let g of geoms) {
      g = g.index ? g.toNonIndexed() : g;
      if (!g.attributes.normal) g.computeVertexNormals();
      pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return out;
  }
  // box in a wall's local frame (s along wall, t across, z up), then placed
  function wallBox(s0, s1, z0, z1, thick, ax, ay, ang, zBase) {
    const g = new THREE.BoxGeometry(s1 - s0, thick, z1 - z0);
    g.translate((s0 + s1) / 2, 0, (z0 + z1) / 2);
    g.rotateZ(ang); g.translate(ax, ay, zBase);
    return g;
  }
  // timber from 3D point A to B (plan feet, absolute z): w = width across (horizontal), h = depth (vertical plane)
  function beamAB(A, B, w, h) {
    const a = new THREE.Vector3(...A), bb = new THREE.Vector3(...B), d = bb.clone().sub(a), L = d.length();
    d.normalize();
    let side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 0, 1));
    if (side.length() < 1e-6) side.set(1, 0, 0); else side.normalize();
    const n = new THREE.Vector3().crossVectors(side, d).normalize();
    const g = new THREE.BoxGeometry(w, h, L);
    g.applyMatrix4(new THREE.Matrix4().makeBasis(side, n, d).setPosition(a.clone().add(bb).multiplyScalar(0.5)));
    return g;
  }
  // A door in an opening [s0, s1] (ft along the wall from a), closed. style 'screen': light frame, stiles + top/mid/kick
  // rails, screen panel. style 'house': jambs + head through the wall, a stile-and-rail leaf with a glazed upper half
  // (2 x 3 lites, like the red '81' door) over a solid lower panel. Returns { frame, leaf, glass } geometry lists.
  function doorParts(style, s0, s1, hd, t, ax, ay, ang, zb, top, glazing) {
    const B = (a0, a1, z0, z1, th) => wallBox(a0, a1, z0, z1, th, ax, ay, ang, zb);
    const frame = [], leaf = [], glass = [], jw = style === 'screen' ? 0.25 : 0.2, ft = style === 'screen' ? 0.35 : t + 0.08, inn = 0.02;
    // the opening is the LEAF width (a 3 ft door is a 3 ft leaf); jambs and head sit outside it, in the wall, but reach `inn`
    // past the wall's cut faces and the leaf stays clear of them, so no two faces coincide (z-fighting on phones)
    frame.push(B(s0 - jw, s0 + inn, 0, hd + 0.22, ft), B(s1 - inn, s1 + jw, 0, hd + 0.22, ft), B(s0 - jw, s1 + jw, hd - inn, hd + (style === 'screen' ? 0.3 : 0.22), ft));
    const a0 = s0 + inn + 0.015, a1 = s1 - inn - 0.015, lt = style === 'screen' ? 0.12 : 0.16, sw = style === 'screen' ? 0.22 : 0.33;
    leaf.push(B(a0, a0 + sw, 0.03, hd - 0.035, lt), B(a1 - sw, a1, 0.03, hd - 0.035, lt));                 // stiles
    if (style === 'screen') {
      for (const [r0, r1] of [[hd - 0.3, hd - 0.035], [2.8, 3.15], [0.03, 0.6]]) leaf.push(B(a0, a1, r0, r1, lt));
      glass.push(B(a0 + sw, a1 - sw, 0.6, hd - 0.3, 0.03));
      if (top && top - hd > 0.8) { // transom over the screen door, up to the wall's top rail
        frame.push(B(s0 - jw, s0 + inn, hd, top, ft), B(s1 - inn, s1 + jw, hd, top, ft));
        glass.push(B(a0, a1, hd + 0.3, top, 0.03));
      }
    } else if (glazing === 'full') { // full-height single glass pane in a stile-and-rail frame (deck door, gallery door)
      leaf.push(B(a0, a1, hd - 0.35, hd - 0.035, lt), B(a0, a1, 0.03, 0.75, lt));
      glass.push(B(a0 + sw, a1 - sw, 0.75, hd - 0.35, 0.04));
    } else { // standard: 3 x 3 lites over a raised lower panel
      const lock = 3.4, top = hd - 0.35, g0 = a0 + sw, g1 = a1 - sw, gz0 = lock + 0.1;
      leaf.push(B(a0, a1, top, hd - 0.035, lt), B(a0, a1, lock - 0.25, lock + 0.1, lt), B(a0, a1, 0.03, 0.75, lt));
      leaf.push(B(a0 + sw, a1 - sw, 0.75, lock - 0.25, lt * 0.6));
      for (const f of [1 / 3, 2 / 3]) {
        leaf.push(B(g0 + (g1 - g0) * f - 0.04, g0 + (g1 - g0) * f + 0.04, gz0, top, lt * 0.8));
        leaf.push(B(g0, g1, gz0 + (top - gz0) * f - 0.04, gz0 + (top - gz0) * f + 0.04, lt * 0.8));
      }
      glass.push(B(g0, g1, gz0, top, 0.04));
    }
    return { frame, leaf, glass };
  }
  const addDoor = (w, op, style, t, ax, ay, ang, zb, h) => {
    const hd = Math.min(op.head ?? 6.8, h - 0.4), d = doorParts(style, op.start, op.end, hd, t, ax, ay, ang, zb, style === 'screen' ? h - 0.5 : 0, op.glazing), id = `${w.id}-D${op.id}`;
    const ud = { kind: 'door', id, wall: w.id, rooms: w.rooms, door_style: style, width_ft: +(op.end - op.start).toFixed(2), height_ft: +hd.toFixed(2) };
    add(w.level, 'doors', id, merge([...d.frame, ...d.leaf]), style === 'screen' ? 'screen_frame' : 'door', ud);
    if (d.glass.length && o.includeGlass) add(w.level, 'doors', id + '-glass', merge(d.glass), style === 'screen' ? 'screen' : 'glass', { kind: 'door_glass', id, printable: false });
  };
  // operable window (hopper: hinged at the sill, top tilts into `opens_into`): casing in the opening plus a 2x2-lite sash,
  // tilted 30 deg when open. Its own mesh (kind 'window_sash') so the explorer can pick it and toggle it.
  const addSash = (w, op, t, ax, ay, ang, zb) => {
    const W = op.end - op.start, Ht = op.head - op.sill, nx = -Math.sin(ang), ny = Math.cos(ang);
    const room = (house.rooms || []).find(r => r.id === op.opens_into), mid = [ax + Math.cos(ang) * (op.start + W / 2), ay + Math.sin(ang) * (op.start + W / 2)];
    const side = room && pip([mid[0] - nx, mid[1] - ny], room.polygon) ? -1 : 1;            // +1: tilts toward the wall's left normal
    const box = (s0, s1, z0, z1, y0, y1) => { const g = new THREE.BoxGeometry(s1 - s0, y1 - y0, z1 - z0); g.translate((s0 + s1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); return g; };
    const local = (parts, open) => parts.map(g => { // local frame: s along the wall from a, y across (+ = left normal), z from the level floor
      if (open) { g.translate(0, 0, -op.sill); g.rotateX(side * Math.PI / 6); g.translate(0, 0, op.sill); }
      g.rotateZ(ang); g.translate(ax, ay, zb); return g; });
    const c = 0.06, yf = side * (t / 2 - 0.06);                                               // sash plane near the face it opens toward
    // the casing lines the opening a little inside the wall's cut faces, never on them (z-fighting); the sash sits clear of it
    const inn = 0.02, ty = t / 2 + 0.02;
    const casing = local([box(op.start - c, op.start + inn, op.sill, op.head, -ty, ty), box(op.end - inn, op.end + c, op.sill, op.head, -ty, ty),
      box(op.start - c, op.end + c, op.head - inn, op.head + c, -ty, ty), box(op.start - c, op.end + c, op.sill - c, op.sill + inn, -t / 2 - 0.04, t / 2 + 0.04)], false);
    const r = 0.11, b = 0.035, g = inn + 0.015, a0 = op.start + g, a1 = op.end - g, z0 = op.sill + g, z1 = op.head - g, sm = (a0 + a1) / 2, zm = (z0 + z1) / 2;
    const frame = [box(a0, a0 + r, z0, z1, yf - b, yf + b), box(a1 - r, a1, z0, z1, yf - b, yf + b), box(a0, a1, z0, z0 + r, yf - b, yf + b), box(a0, a1, z1 - r, z1, yf - b, yf + b),
      box(sm - 0.03, sm + 0.03, z0, z1, yf - b * 0.8, yf + b * 0.8), box(a0, a1, zm - 0.03, zm + 0.03, yf - b * 0.8, yf + b * 0.8)];
    const glass = [box(a0 + r, a1 - r, z0 + r, z1 - r, yf - 0.012, yf + 0.012)];
    const other = (house.rooms || []).find(r => r.level === w.level && pip([mid[0] - side * nx, mid[1] - side * ny], r.polygon));
    const id = `${w.id}-W${op.id}`, ud = { kind: 'window_sash', id, wall: w.id, op: op.id, operable: op.operable, open: op.open !== false, opens_into: op.opens_into, rooms: [other?.id, op.opens_into].filter(Boolean), width_ft: +W.toFixed(2), height_ft: +Ht.toFixed(2), sill_ft: op.sill };
    add(w.level, 'windows', id, merge([...casing, ...local(frame, op.open !== false)]), 'door_frame', ud);
    if (o.includeGlass) add(w.level, 'glass', id + '-glass', merge(local(glass, op.open !== false)), 'glass', { kind: 'glass', id, sash: id, printable: false }); // tapping the glass picks the window
  };
  // operable interior door (swing): jambs + head lining the opening and casing on both faces, plus a panelled leaf hinged at
  // op.hinge ('start' | 'end') that swings 90 deg into `opens_into` when open. kind 'door' with `operable`, so the explorer can
  // pick and toggle it.
  const addSwing = (w, op, t, ax, ay, ang, zb) => {
    const W = op.end - op.start, hd = op.head ?? 7.0, nx = -Math.sin(ang), ny = Math.cos(ang), open = op.open !== false;
    const room = (house.rooms || []).find(r => r.id === op.opens_into), mid = [ax + Math.cos(ang) * (op.start + W / 2), ay + Math.sin(ang) * (op.start + W / 2)];
    const side = room && pip([mid[0] - nx, mid[1] - ny], room.polygon) ? -1 : 1;               // +1: swings toward the wall's left normal
    const box = (s0, s1, z0, z1, y0, y1) => { const g = new THREE.BoxGeometry(s1 - s0, y1 - y0, z1 - z0); g.translate((s0 + s1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); return g; };
    const place = (g) => { g.rotateZ(ang); g.translate(ax, ay, zb); return g; };
    // no face of the frame lies on a wall face (z-fighting): the lining stands proud of both wall faces and a little into the
    // opening, and the casing sits on the lining's face
    const j = 0.06, c = 0.25, p = 0.015, ty = t / 2 + p, cy = ty + 0.04, inn = 0.02;          // lining, casing width, proud, casing face, reveal
    const frame = [box(op.start - j, op.start + inn, 0, hd, -ty, ty), box(op.end - inn, op.end + j, 0, hd, -ty, ty), box(op.start - j, op.end + j, hd - inn, hd + j, -ty, ty)];
    for (const y of [-1, 1]) frame.push(box(op.start - j - c, op.start - j, 0, hd + j + c, y * ty, y * cy), box(op.end + j, op.end + j + c, 0, hd + j + c, y * ty, y * cy), box(op.start - j - c, op.end + j + c, hd + j, hd + j + c, y * ty, y * cy));
    // leaf, built closed: in the opening near the face it swings toward; stiles, three rails, two recessed panels (clear of the
    // lining, closed or open)
    const lt = 0.14, yl = side * (t / 2 - lt / 2 - 0.035), a0 = op.start + inn + 0.015, a1 = op.end - inn - 0.015, sw = 0.36, z1 = hd - inn - 0.02, lock = 3.2;
    const leaf = [box(a0, a0 + sw, 0.04, z1, yl - lt / 2, yl + lt / 2), box(a1 - sw, a1, 0.04, z1, yl - lt / 2, yl + lt / 2),
      box(a0, a1, z1 - 0.4, z1, yl - lt / 2, yl + lt / 2), box(a0, a1, lock - 0.3, lock + 0.3, yl - lt / 2, yl + lt / 2), box(a0, a1, 0.04, 0.8, yl - lt / 2, yl + lt / 2),
      box(a0 + sw, a1 - sw, 0.8, lock - 0.3, yl - lt * 0.3, yl + lt * 0.3), box(a0 + sw, a1 - sw, lock + 0.3, z1 - 0.4, yl - lt * 0.3, yl + lt * 0.3)];
    if (open) { // rotate about the hinge edge (on the swing-side face) until the leaf stands square to the wall, in the room
      const sh = op.hinge === 'end' ? op.end : op.start, dir = op.hinge === 'end' ? -1 : 1, yh = side * t / 2;
      for (const g of leaf) { g.translate(-sh, -yh, 0); g.rotateZ(side * dir * Math.PI / 2); g.translate(sh, yh, 0); }
    }
    const other = (house.rooms || []).find(r => r.level === w.level && pip([mid[0] - side * nx, mid[1] - side * ny], r.polygon));
    const id = `${w.id}-D${op.id}`, ud = { kind: 'door', id, wall: w.id, op: op.id, operable: op.operable, open, opens_into: op.opens_into, hinge: op.hinge,
      rooms: [other?.id, op.opens_into].filter(Boolean), door_style: 'interior', width_ft: +W.toFixed(2), height_ft: +hd.toFixed(2) };
    add(w.level, 'doors', id, merge([...frame, ...leaf].map(place)), 'door_frame', ud);
  };
  // closed prism from planar convex polygon (3D points) extruded by vector v
  function prism(pts, v) {
    const n = pts.length, P = [];
    const tri = (a, b, c) => P.push(...a, ...b, ...c);
    const top = pts.map(p => [p[0] + v[0], p[1] + v[1], p[2] + v[2]]);
    for (let i = 1; i < n - 1; i++) { tri(pts[0], pts[i + 1], pts[i]); tri(top[0], top[i], top[i + 1]); }
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; tri(pts[i], pts[j], top[j]); tri(pts[i], top[j], top[i]); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.computeVertexNormals();
    return g;
  }
  const pip = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
  const centroid = (poly) => poly.reduce((a, p) => [a[0] + p[0] / poly.length, a[1] + p[1] / poly.length], [0, 0]);

  const GRADE = house.grade_z ?? -0.55; // finished ground, ft (L1 floor = 0)
  const root = new THREE.Group(); root.name = 'house';
  const groups = {};
  const grp = (level, cat) => {
    const key = level + '/' + cat;
    if (!groups[key]) {
      let lg = root.getObjectByName(level);
      if (!lg) { lg = new THREE.Group(); lg.name = level; lg.userData = { kind: 'level', level }; root.add(lg); }
      const g = new THREE.Group(); g.name = key; g.userData = { kind: 'category', level, category: cat };
      lg.add(g); groups[key] = g;
    }
    return groups[key];
  };
  const add = (level, cat, name, geom, matKey, userData) => {
    geom.applyMatrix4(M);
    geom.computeBoundingBox(); geom.computeBoundingSphere();
    const m = new THREE.Mesh(geom, mat(matKey));
    m.name = name; m.userData = Object.assign({ level, category: cat, material: matKey }, userData);
    grp(level, cat).add(m);
    return m;
  };

  // ---------- floors ----------
  for (const r of house.rooms) {
    const lv = levels[r.level];
    const shape = new THREE.Shape(r.polygon.map(p => new THREE.Vector2(p[0], p[1])));
    for (const h of house.floor_openings || []) {
      if (h.level === r.level && pip(centroid(h.polygon), r.polygon)) shape.holes.push(new THREE.Path(h.polygon.map(p => new THREE.Vector2(p[0], p[1]))));
    }
    const t = r.slab ?? lv.slab_thickness ?? 0.5;
    const g = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false });
    g.translate(0, 0, lv.elevation - t);
    add(r.level, 'floors', r.id, g, 'floor_' + (r.floor_finish || 'wood'), { kind: 'floor', id: r.id, room: r.id, name: r.name });
  }

  // ---------- walls ----------
  for (const w of house.walls) {
    const lv = levels[w.level];
    const [ax, ay] = w.a, [bx, by] = w.b;
    const L = Math.hypot(bx - ax, by - ay), ang = Math.atan2(by - ay, bx - ax);
    const EPS = 0.03, h = (w.height ?? lv.height) + 2 * EPS, z = lv.elevation + (w.base || 0) - EPS;
    if (w.kind === 'screen') {
      if (!o.includeScreens) continue;
      const pieces = [], panels = [], ps = 0.45;
      const ops = w.openings || [];
      const inDoor = (s) => ops.some(op => s > op.start + 0.01 && s < op.end - 0.01);
      const n = w.bays || Math.max(1, Math.round(L / 6));
      const posts = w.posts ?? Array.from({ length: n + 1 }, (_, i) => (L * i) / n); // explicit post positions (ft from a) win
      for (const s of posts) pieces.push(wallBox(s - ps / 2, s + ps / 2, 0, h, ps, ax, ay, ang, z));
      if (w.studs) for (let i = 0; i + 1 < posts.length; i++) { // short stud mid-bay between kick and rail
        const m = (posts[i] + posts[i + 1]) / 2;
        if (!inDoor(m)) pieces.push(wallBox(m - 0.14, m + 0.14, 0.6, 2.8, 0.25, ax, ay, ang, z));
      }
      pieces.push(wallBox(-ps / 2, L + ps / 2, h - 0.5, h, ps, ax, ay, ang, z));
      // rail at 3 ft and kick at floor, skipped across doors
      let cuts = [0, ...ops.flatMap(op => [op.start, op.end]), L];
      for (let i = 0; i < cuts.length; i += 2) if (cuts[i + 1] - cuts[i] > 0.05) {
        if (w.knee) { // solid board kneewall with a sill board on top
          pieces.push(wallBox(cuts[i], cuts[i + 1], 0, w.knee, 0.3, ax, ay, ang, z));
          pieces.push(wallBox(cuts[i], cuts[i + 1], w.knee, w.knee + 0.18, 0.5, ax, ay, ang, z));
        } else {
          pieces.push(wallBox(cuts[i], cuts[i + 1], 2.8, 3.2, 0.3, ax, ay, ang, z));
          pieces.push(wallBox(cuts[i], cuts[i + 1], 0, 0.6, 0.25, ax, ay, ang, z));
        }
        if (o.includeGlass) panels.push(wallBox(cuts[i], cuts[i + 1], w.knee || 0.6, h - 0.5, 0.04, ax, ay, ang, z));
      }
      for (const op of ops) if (op.type === 'door') addDoor(w, op, 'screen', 0.35, ax, ay, ang, z, h);   // Doors layer
      add(w.level, 'screens', w.id, merge(pieces), 'screen_frame', { kind: 'wall', wall_kind: 'screen', id: w.id, length_ft: +L.toFixed(2) });
      if (panels.length) add(w.level, 'glass', w.id + '-screen', merge(panels), 'screen', { kind: 'screen_panel', id: w.id, printable: false });
      continue;
    }
    const t = Math.max(w.thickness, o.minWallFt);
    const e = w.kind === 'exterior' ? t / 2 : 0;
    const ops = (w.openings || []).slice().sort((p, q) => p.start - q.start);
    const pieces = [], glass = [];
    let cur = -e;
    for (const op of ops) {
      if (op.start - cur > 0.01) pieces.push(wallBox(cur, op.start, 0, h, t, ax, ay, ang, z));
      if (op.sill > 0.01) pieces.push(wallBox(op.start, op.end, 0, op.sill, t, ax, ay, ang, z));
      if (op.head < h - 2 * EPS - 0.01) pieces.push(wallBox(op.start, op.end, op.head + EPS, h, t, ax, ay, ang, z)); // no 0.06 ft sliver when the opening reaches the top
      if (op.type === 'window' && op.operable) addSash(w, op, t, ax, ay, ang, z);
      else if (op.type === 'door' && op.operable) addSwing(w, op, t, ax, ay, ang, z);
      else if (op.type === 'window' && o.includeGlass) glass.push(wallBox(op.start, op.end, op.sill, op.head, 0.06, ax, ay, ang, z));
      cur = Math.max(cur, op.end);
    }
    if (L + e - cur > 0.01) pieces.push(wallBox(cur, L + e, 0, h, t, ax, ay, ang, z));
    if (w.kind === 'exterior') for (const op of ops) if (op.type === 'door' && !op.operable) addDoor(w, op, 'house', t, ax, ay, ang, z, h);   // Doors layer
    const cat = w.kind === 'exterior' ? 'walls_exterior' : 'walls_interior';
    add(w.level, cat, w.id, merge(pieces), 'wall_' + (w.kind === 'exterior' ? 'exterior' : 'interior'),
      { kind: 'wall', wall_kind: w.kind, id: w.id, length_ft: +L.toFixed(2), height_ft: h, thickness_ft: w.thickness, openings: ops.length, note: w.note });
    if (glass.length) add(w.level, 'glass', w.id + '-glass', merge(glass), 'glass', { kind: 'glass', id: w.id, printable: false });
  }

  // ---------- stairs ----------
  // Stringers + treads (+ risers when s.closed); exterior stairs start at grade. Run frame: u along the climb,
  // v across from the right-hand edge (looking up the stair). s.rails: [{side: 'L'|'R', style, h}].
  for (const s of house.stairs || []) {
    const z0 = s.exterior ? GRADE : levels[s.from].elevation, z1 = levels[s.to].elevation, n = s.risers || 13, rise = (z1 - z0) / n;
    const D = { '+x': [[1, 0], [0, 1], [s.x0, s.y0]], '-x': [[-1, 0], [0, -1], [s.x1, s.y1]], '+y': [[0, 1], [-1, 0], [s.x1, s.y0]], '-y': [[0, -1], [1, 0], [s.x0, s.y1]] }[s.up];
    const [[dx, dy], [lx, ly], [ox, oy]] = D, along = dx !== 0;
    const L = along ? s.x1 - s.x0 : s.y1 - s.y0, W = along ? s.y1 - s.y0 : s.x1 - s.x0;
    const P = (u, v, zz) => [ox + dx * u + lx * v, oy + dy * u + ly * v, zz];
    const vbox = (u, v, w, t, zA, zB) => { // upright piece: w along the run, t across
      const g = new THREE.BoxGeometry(along ? w : t, along ? t : w, zB - zA), [px, py] = P(u, v, 0);
      g.translate(px, py, (zA + zB) / 2); return g;
    };
    const parts = [], rails = [], tr = L / n, tt = 0.13;
    for (let i = 0; i < n; i++) {
      const zt = z0 + rise * (i + 1), um = (i + 0.5) * tr;
      if (s.closed === 'solid') parts.push(vbox(um, W / 2, tr, W, z0, zt));  // solid mass to the floor
      else if (s.closed) { // closed risers: tread + riser board per step, open underneath (stringers carry them)
        parts.push(vbox(um - 0.04, W / 2, tr + 0.08, W - 0.1, zt - tt, zt));
        parts.push(vbox(i * tr + 0.05, W / 2, 0.1, W - 0.1, zt - rise, zt - tt));
      }
      else parts.push(vbox(um - 0.04, W / 2, tr + 0.08, W - 0.1, zt - tt, zt));
    }
    if (s.closed !== 'solid') for (const v of [0.08, W - 0.08]) parts.push(beamAB(P(0, v, z0 + 0.3), P(L, v, z1 - 0.55), 0.16, 0.95));
    for (const r of s.rails || []) {
      const v = r.side === 'R' ? 0.06 : W - 0.06, h = r.h ?? 3.0, zr = (u) => z0 + rise + h + (z1 - z0 - rise) * (u / L);
      rails.push(beamAB(P(0, v, zr(0)), P(L, v, zr(L)), 0.18, 0.22));
      rails.push(vbox(0.15, v, 0.35, 0.35, z0, zr(0.15) + 0.25), vbox(L - 0.15, v, 0.35, 0.35, z1 - 0.3, zr(L - 0.15) + 0.25));
      if (r.mid) rails.push(beamAB(P(0, v, zr(0) - r.mid), P(L, v, zr(L) - r.mid), 0.12, 0.18)); // optional second sloped rail r.mid ft below
      if (r.style === 'balusters' || r.style === 'decorative') {
        const [bw, bt] = r.style === 'decorative' ? [0.45, 0.1] : [0.3, 0.12];
        const every = r.every || 1, drop = r.style === 'decorative' ? 0.9 : 0; // cut-out balusters hang down the stringer face
        for (let i = 1; i < n; i += every) { const um = (i + 0.5) * tr; rails.push(vbox(um, v, bw, bt, z0 + rise * (i + 1) - drop, zr(um))); }
      }
    }
    add(s.from, 'stairs', s.id, merge(parts), 'stair', { kind: 'stair', id: s.id, risers: n, rise_in: +(rise * 12).toFixed(1), run_in: +(tr * 12).toFixed(1) });
    if (rails.length) add(s.from, 'fixtures', s.id + '-rail', merge(rails), 'post', { kind: 'fixture', fixture: 'stair_rail', id: s.id + '-rail' });
  }

  // ---------- fixtures ----------
  for (const f of house.fixtures || []) {
    const z = levels[f.level].elevation;
    if (f.kind === 'door_leaf') { // a door leaf on its own (e.g. a screen door standing open), hinge -> free edge, Doors layer
      const [hx, hy] = f.hinge, [fx, fy] = f.free, L = Math.hypot(fx - hx, fy - hy), ang = Math.atan2(fy - hy, fx - hx);
      const d = doorParts(f.style || 'screen', -0.25, L + 0.25, f.head ?? 6.8, 0.12, hx, hy, ang, z);   // widen by the jamb so only the leaf spans hinge..free
      add(f.level, 'doors', f.id, merge(d.leaf), f.style === 'house' ? 'door' : 'screen_frame', { kind: 'door', id: f.id, door_style: f.style, open: true });
      if (d.glass.length && o.includeGlass) add(f.level, 'doors', f.id + '-glass', merge(d.glass), 'screen', { kind: 'door_glass', id: f.id, printable: false });
      continue;
    }
    if (f.kind === 'flue') { // round stovepipe along a polyline of [x, y, h] points, with a ball at each elbow
      const r = (f.diameter ?? 0.5) / 2, parts = [];
      for (let i = 0; i + 1 < f.points.length; i++) {
        const A = new THREE.Vector3(f.points[i][0], f.points[i][1], z + f.points[i][2]), Bp = new THREE.Vector3(f.points[i + 1][0], f.points[i + 1][1], z + f.points[i + 1][2]);
        const d = Bp.clone().sub(A), c = new THREE.CylinderGeometry(r, r, d.length(), 20, 1, true);
        c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
        c.translate((A.x + Bp.x) / 2, (A.y + Bp.y) / 2, (A.z + Bp.z) / 2); parts.push(c);
        if (i > 0) { const s = new THREE.SphereGeometry(r, 16, 10); s.translate(A.x, A.y, A.z); parts.push(s); }
      }
      add(f.level, 'fixtures', f.id, merge(parts), 'fixture', { kind: 'fixture', fixture: f.kind, id: f.id });
      continue;
    }
    if (f.kind === 'brace') { // straight timber between two 3D points [x, y, h above level]
      const A = new THREE.Vector3(f.a[0], f.a[1], z + f.a[2]), B = new THREE.Vector3(f.b[0], f.b[1], z + f.b[2]);
      const g = beamAB(A.toArray(), B.toArray(), f.width ?? 0.4, f.depth ?? f.width ?? 0.4);
      // timbers written in L1 coordinates but sitting wholly above the L2 floor (porch hoods, balcony header) belong to L2,
      // so they lift with it in the explode view
      const up = levels.L2 && f.level === 'L1' && Math.min(A.z, B.z) >= levels.L2.elevation - 0.01 ? 'L2' : f.level;
      add(f.layer || up, f.layer || 'fixtures', f.id, g, f.material || 'post', { kind: 'fixture', fixture: f.kind, id: f.id });
      continue;
    }
    if (f.kind === 'window_box') { // projecting window box: solid base = plant ledge, glazed front, head, end caps
      const [ax, ay] = f.a, [bx, by] = f.b, L = Math.hypot(bx - ax, by - ay), ang = Math.atan2(by - ay, bx - ax), [nx, ny] = f.out, d = f.depth;
      const at = (off) => [ax + nx * off, ay + ny * off], pcs = [], gl = [];
      const box = (s0, s1, z0, z1, off, th) => { const [px, py] = at(off); return wallBox(s0, s1, z0, z1, th, px, py, ang, z); };
      pcs.push(box(-0.2, L + 0.2, f.z0, f.sill - 0.15, d / 2, d));                    // base
      pcs.push(box(-0.35, L + 0.35, f.sill - 0.15, f.sill, (d + 0.3) / 2, d + 0.3));   // ledge board, projects past the face
      pcs.push(box(-0.2, L + 0.2, f.head, f.top, d / 2, d));                          // head
      pcs.push(box(-0.2, 0, f.sill, f.head, d / 2, d), box(L, L + 0.2, f.sill, f.head, d / 2, d));
      const cuts = [0, ...f.units.flat(), L], mid = (f.sill + f.head) / 2;
      for (let i = 0; i < cuts.length; i += 2) if (cuts[i + 1] - cuts[i] > 0.01) pcs.push(box(cuts[i], cuts[i + 1], f.sill, f.head, d - 0.1, 0.2));
      for (const [s0, s1] of f.units) {
        pcs.push(box(s0, s1, mid - 0.06, mid + 0.06, d - 0.1, 0.12));                 // meeting rail (double-hung)
        if (o.includeGlass) gl.push(box(s0, s1, f.sill, f.head, d - 0.1, 0.05));
      }
      add(f.level, 'fixtures', f.id, merge(pcs), 'wall_exterior', { kind: 'fixture', fixture: f.kind, id: f.id });
      if (gl.length) add(f.level, 'glass', f.id + '-glass', merge(gl), 'glass', { kind: 'glass', id: f.id, printable: false });
      continue;
    }
    if (f.kind === 'window') { // window in a wall the model can't cut (e.g. a roof gable end): casing + glass on both faces
      const [ax, ay] = f.a, [bx, by] = f.b, L = Math.hypot(bx - ax, by - ay), ang = Math.atan2(by - ay, bx - ax);
      const nx = -Math.sin(ang), ny = Math.cos(ang), t = f.thickness ?? 0.5, c = 0.25, pcs = [], gl = [];
      for (const side of [-1, 1]) {
        const off = side * (t / 2 + 0.04), px = ax + nx * off, py = ay + ny * off, bx2 = (s0, s1, z0, z1, th) => wallBox(s0, s1, z0, z1, th, px, py, ang, z);
        pcs.push(bx2(-c, 0, f.sill - c, f.head + c, 0.08), bx2(L, L + c, f.sill - c, f.head + c, 0.08), bx2(0, L, f.head, f.head + c, 0.08), bx2(0, L, f.sill - c, f.sill, 0.08));
        if (o.includeGlass) gl.push(bx2(0, L, f.sill, f.head, 0.03));
      }
      add(f.level, 'fixtures', f.id, merge(pcs), 'door_frame', { kind: 'fixture', fixture: f.kind, id: f.id });
      if (gl.length) add(f.level, 'glass', f.id + '-glass', merge(gl), 'glass', { kind: 'glass', id: f.id, printable: false });
      continue;
    }
    if (f.kind === 'shelves') { // built-in shelving / closet: a->b = back edge on the wall face, f.out = unit normal into the room
      const [ax, ay] = f.a, [bx, by] = f.b, L = Math.hypot(bx - ax, by - ay), ang = Math.atan2(by - ay, bx - ax), [nx, ny] = f.out;
      const d = f.depth ?? 1.0, H = f.height ?? 7.5, t = 0.06, zb = z + (f.z ?? 0), pcs = [];
      const box = (s0, s1, z0, z1, o0, o1) => wallBox(s0, s1, z0, z1, o1 - o0, ax + nx * (o0 + o1) / 2, ay + ny * (o0 + o1) / 2, ang, zb);
      const secs = f.sections || [{ w: L, shelves: f.shelves ?? 5 }], k = L / secs.reduce((a, c) => a + c.w, 0);
      const spans = f.spans || [], top = H - t;
      const [e0, e1] = f.top_extend || [0, 0];                                                    // top board carried past an end (over a door)
      pcs.push(box(0, t, 0, H, 0, d), box(L - t, L, 0, H, 0, d), box(-e0, L + e1, top, H, 0, d)); // ends + top
      for (const zz of spans) pcs.push(box(t, L - t, zz - t, zz, 0, d));                         // continuous shelves
      let s0 = 0;
      secs.forEach((c, i) => {
        const s1 = s0 + c.w * k, hi = Math.min(top, ...spans.filter(zz => zz > 0.5));
        if (i > 0) pcs.push(box(s0 - t / 2, s0 + t / 2, 0, H, 0, d));                             // divider
        const at = c.at || (c.shelves ? Array.from({ length: c.shelves }, (_, j) => 0.3 + j * (hi - 0.3) / c.shelves) : []);
        for (const zz of at) pcs.push(box(s0 + t / 2, s1 - t / 2, zz, zz + t, 0, d));
        for (const zz of c.rods || []) pcs.push(box(s0 + t / 2, s1 - t / 2, zz - 0.05, zz + 0.05, d / 2 - 0.05, d / 2 + 0.05));
        s0 = s1;
      });
      add(f.level, 'fixtures', f.id, merge(pcs), f.material || 'cabinet', { kind: 'fixture', fixture: f.label || f.kind, id: f.id });
      continue;
    }
    if (f.kind === 'panel') { // sloped board panel (roof sheathing); own material, since 'roof_end' follows the roof opacity slider
      add(f.layer || f.level, f.layer || 'fixtures', f.id, prism(f.pts, [0, 0, f.thickness ?? 0.06]), f.material || 'sheathing', { kind: 'fixture', fixture: f.kind, id: f.id });
      continue;
    }
    if (f.kind === 'deck') { // flat deck slab, polygon at level + z
      // extruded shape (handles concave outlines, so one piece = no seam lines from the outline pass)
      const sh = new THREE.Shape(f.polygon.map(p => new THREE.Vector2(p[0], p[1])));
      const g = new THREE.ExtrudeGeometry(sh, { depth: f.thickness ?? 0.4, bevelEnabled: false }); g.translate(0, 0, z + (f.z || 0));
      add(f.level, 'fixtures', f.id, g, f.material || 'post', { kind: 'fixture', fixture: f.kind, id: f.id });
      continue;
    }
    if (f.polygon) { // bay window
      const pts = f.polygon.map(p => [p[0], p[1], z]);
      add(f.level, 'fixtures', f.id, merge([prism(pts, [0, 0, f.sill]), prism(pts.map(p => [p[0], p[1], z + f.head]), [0, 0, 0.5])]), 'wall_exterior', { kind: 'fixture', fixture: f.kind, id: f.id });
      if (o.includeGlass) {
        const gl = [];
        // glass along the three outer faces
        for (let i = 0; i < f.polygon.length - 1; i++) {
          const [x0, y0] = f.polygon[i], [x1, y1] = f.polygon[i + 1];
          const L = Math.hypot(x1 - x0, y1 - y0), ang = Math.atan2(y1 - y0, x1 - x0);
          gl.push(wallBox(0, L, f.sill, f.head, 0.06, x0, y0, ang, z));
        }
        add(f.level, 'glass', f.id + '-glass', merge(gl), 'glass', { kind: 'glass', id: f.id, printable: false });
      }
      continue;
    }
    if (f.kind === 'railing') { // top rail + mid rail + posts every ~4 ft along a->b
      const [ax, ay] = f.a, [bx, by] = f.b, L = Math.hypot(bx - ax, by - ay), ang = Math.atan2(by - ay, bx - ax), hh = f.height ?? 3.3;
      const pcs = [wallBox(0, L, hh - 0.18, hh, f.cap ?? 0.3, ax, ay, ang, z)];
      if (f.balusters) { // bottom rail + upright slats at f.balusters spacing (f.bw wide along the rail)
        const bot = f.bottom ?? 0.25, sp = f.balusters, bw = f.bw ?? 0.3, nb = Math.max(1, Math.floor((L - 0.2) / sp) + 1), off = (L - (nb - 1) * sp) / 2;
        pcs.push(wallBox(0, L, bot, bot + 0.15, 0.2, ax, ay, ang, z));
        for (let i = 0; i < nb; i++) { const s = off + i * sp; pcs.push(wallBox(s - bw / 2, s + bw / 2, bot + 0.15, hh - 0.18, f.bt ?? 0.1, ax, ay, ang, z)); }
      } else pcs.push(wallBox(0, L, hh * 0.45, hh * 0.45 + 0.12, 0.12, ax, ay, ang, z));
      const pe = f.posts ?? 4, n = pe ? Math.max(1, Math.round(L / pe)) : 0;
      for (let i = 0; i <= n && pe; i++) { const s = L * i / n; pcs.push(wallBox(s - 0.15, s + 0.15, 0, hh, 0.3, ax, ay, ang, z)); }
      add(f.level, 'fixtures', f.id, merge(pcs), 'post', { kind: 'fixture', fixture: f.kind, id: f.id });
      continue;
    }
    if (f.kind === 'wood_stove' && f.legs) { // cast-iron body on four legs, long axis along y before rotation
      const [sx, sy, sz] = f.size, lh = f.legs, parts = [], box = (w, d, h, x, y, z0) => { const g = new THREE.BoxGeometry(w, d, h); g.translate(x, y, z0 + h / 2); return g; };
      parts.push(box(sx, sy, sz - lh, 0, 0, lh));                                                    // firebox
      parts.push(box(sx + 0.12, sy + 0.12, 0.08, 0, 0, sz - 0.08));                                  // top plate lip
      for (const [lx, ly] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) parts.push(box(0.12, 0.12, lh, lx * (sx / 2 - 0.1), ly * (sy / 2 - 0.12), 0));
      parts.push(box(sx * 0.85, 0.45, 0.06, 0, -sy / 2 - 0.2, lh - 0.06));                           // ash lip in front of the door
      const g = merge(parts); if (f.rotation_deg) g.rotateZ(f.rotation_deg * Math.PI / 180); g.translate(f.center[0], f.center[1], z);
      add(f.level, 'fixtures', f.id, g, 'fixture', { kind: 'fixture', fixture: f.kind, id: f.id, model: f.model });
      continue;
    }
    const [sx, sy, sz] = f.size;
    const zb = (f.kind === 'post' && f.level === 'L1' && f.z == null) ? GRADE : 0; // ground-level posts sit on grade
    const g = new THREE.BoxGeometry(sx, sy, sz - zb); g.translate(0, 0, (sz + zb) / 2);
    if (f.rotation_deg) g.rotateZ(f.rotation_deg * Math.PI / 180);
    g.translate(f.center[0], f.center[1], z + (f.z || 0));
    add(f.level, (f.kind === 'beam' || f.group === 'beams') ? 'beams' : 'fixtures', f.id, g, f.kind === 'chimney' ? 'chimney' : (f.kind === 'post' || f.kind === 'beam') ? 'post' : 'fixture', { kind: 'fixture', fixture: f.kind, id: f.id });
  }

  // ---------- heating: hot-water baseboard runs, propane wall furnaces, the boiler (zones.yml) ----------
  // a baseboard's a -> b is the room face of its wall and `out` points into the room; a cabinet's position is the middle of
  // its back at the wall face (z = its bottom above the floor). Everything stands 0.01 ft clear of the wall (no z-fighting).
  for (const h of house.heaters || []) {
    const z = levels[h.level]?.elevation ?? 0, ud = { kind: 'heater', heater: h.kind, id: h.id, room: h.room, zone: h.zone };
    if (h.kind === 'baseboard' && h.a && h.b) {
      const [ax, ay] = h.a, [bx, by] = h.b, [nx, ny] = h.out, L = Math.hypot(bx - ax, by - ay), D = 0.25, H = 0.62;
      const g = new THREE.BoxGeometry(L, D, H); g.rotateZ(Math.atan2(by - ay, bx - ax));
      g.translate((ax + bx) / 2 + nx * (D / 2 + 0.01), (ay + by) / 2 + ny * (D / 2 + 0.01), z + 0.1 + H / 2);
      add(h.level, 'heating', h.id, g, 'hwbb_' + h.zone, { ...ud, length_ft: +L.toFixed(1) });
    } else if (h.position && h.size) {
      const [w, ht, d] = h.size, [nx, ny] = h.out || [0, 1], [px, py, pz] = h.position;
      const g = new THREE.BoxGeometry(w, d, ht); g.rotateZ(Math.atan2(ny, nx) - Math.PI / 2);
      g.translate(px + nx * (d / 2 + 0.01), py + ny * (d / 2 + 0.01), z + pz + ht / 2);
      add(h.level, 'heating', h.id, g, h.kind === 'boiler' ? 'boiler' : h.working === false ? 'wall_furnace_off' : 'wall_furnace', ud);
    }
  }
  for (const zn of house.zones || []) { // zone thermostats: a small round dial on the wall (position = centre at the wall face)
    const t = zn.thermostat; if (!t?.position) continue;
    const [px, py, pz] = t.position, z = (levels[t.level]?.elevation ?? 0) + pz;
    const room = house.rooms.find(q => q.id === t.room), c = room ? centroid(room.polygon) : [px, py + 1];
    const d = Math.hypot(c[0] - px, c[1] - py) || 1, nx = (c[0] - px) / d, ny = (c[1] - py) / d, ax = Math.abs(nx) > Math.abs(ny);
    const n = ax ? [Math.sign(nx), 0] : [0, Math.sign(ny)];
    const g = new THREE.CylinderGeometry(0.17, 0.17, 0.1, 20); // axis along y = out of the wall
    g.rotateZ(Math.atan2(n[1], n[0]) - Math.PI / 2); g.translate(px + n[0] * 0.06, py + n[1] * 0.06, z);
    add(t.level, 'heating', 'TS-' + zn.id, g, 'boiler', { kind: 'heater', heater: 'thermostat', id: 'TS-' + zn.id, room: t.room, zone: zn.id });
  }

  // ---------- roofs ----------
  if (o.includeRoof) for (const r of house.roofs || []) {
    const [x0, y0, x1, y1] = r.rect || [0, 0, 0, 0], ov = r.overhang ?? 1, T = 0.45, parts = [], ends = [];
    let pitch = 0; const P = (facing, q) => parts.push({ facing, q });
    if (r.type === 'faces') { // explicit convex panels [{facing, pts:[[x,y,z]...]}]; pitch per panel from its normal
      for (const fc of r.faces) {
        const [p0, p1, p2] = fc.pts, u1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], u2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        const nx = u1[1] * u2[2] - u1[2] * u2[1], ny = u1[2] * u2[0] - u1[0] * u2[2], nz = u1[0] * u2[1] - u1[1] * u2[0];
        const q = nz < 0 ? fc.pts.slice().reverse() : fc.pts;
        parts.push({ facing: fc.facing, n: fc.n, q, pitch: Math.hypot(nx, ny) / Math.abs(nz) * 12 });
      }
      for (const e of r.ends || []) ends.push(prism(e.pts, e.v));
    } else if (r.type === 'bay') { // hipped lean-to over a bay: polygon [wall0, outer1, outer2, wall3]; hips run outer corner -> wall
      const [w0, o1, o2, w3] = r.polygon, lo = r.z_low, hi = r.z_high;
      const ux = w3[0] - w0[0], uy = w3[1] - w0[1], uu = ux * ux + uy * uy;
      const proj = (p) => { const t = ((p[0] - w0[0]) * ux + (p[1] - w0[1]) * uy) / uu; return [w0[0] + t * ux, w0[1] + t * uy]; };
      const D = proj(o1), C = proj(o2), run = Math.hypot(o1[0] - D[0], o1[1] - D[1]);
      const ccw = (q) => { let a = 0; for (let i = 0; i < q.length; i++) { const j = (i + 1) % q.length; a += q[i][0] * q[j][1] - q[j][0] * q[i][1]; } return a < 0 ? q.slice().reverse() : q; };
      const face = (dx, dy) => Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : (dy > 0 ? 'N' : 'S');
      pitch = (hi - lo) / run * 12;
      P(face(o1[0] - D[0], o1[1] - D[1]), ccw([[o1[0], o1[1], lo], [o2[0], o2[1], lo], [C[0], C[1], hi], [D[0], D[1], hi]]));
      P(face(o1[0] - o2[0], o1[1] - o2[1]), ccw([[w0[0], w0[1], lo], [o1[0], o1[1], lo], [D[0], D[1], hi]]));
      P(face(o2[0] - o1[0], o2[1] - o1[1]), ccw([[o2[0], o2[1], lo], [w3[0], w3[1], lo], [C[0], C[1], hi]]));
    } else if (r.type === 'gable') {
      const e = r.eave_z, top = e + r.rise;
      if (r.ridge_axis === 'x') {
        const ym = (y0 + y1) / 2, k = r.rise / (ym - y0), ez = e - ov * k; pitch = k * 12;
        P('S', [[x0 - ov, y0 - ov, ez], [x1 + ov, y0 - ov, ez], [x1 + ov, ym, top], [x0 - ov, ym, top]]);
        P('N', [[x0 - ov, ym, top], [x1 + ov, ym, top], [x1 + ov, y1 + ov, ez], [x0 - ov, y1 + ov, ez]]);
        for (const x of [x0, x1]) ends.push(prism([[x - 0.25, y0, e], [x - 0.25, y1, e], [x - 0.25, ym, top]], [0.5, 0, 0]));
      } else {
        const xm = (x0 + x1) / 2, k = r.rise / (xm - x0), ez = e - ov * k; pitch = k * 12;
        P('W', [[x0 - ov, y0 - ov, ez], [xm, y0 - ov, top], [xm, y1 + ov, top], [x0 - ov, y1 + ov, ez]]);
        P('E', [[xm, y0 - ov, top], [x1 + ov, y0 - ov, ez], [x1 + ov, y1 + ov, ez], [xm, y1 + ov, top]]);
        for (const y of [y0, y1]) ends.push(prism([[x0, y - 0.25, e], [xm, y - 0.25, top], [x1, y - 0.25, e]], [0, 0.5, 0]));
      }
    } else { // shed
      const lo = r.z_low, hi = r.z_high, hs = r.high_side;
      if (hs === 'N' || hs === 'S') {
        const span = y1 - y0, k = (hi - lo) / span; pitch = k * 12;
        const zAt = (y) => hs === 'N' ? lo + (y - y0) * k : hi - (y - y0) * k;
        const ol = r.overhang_low ?? ov, Y0 = hs === 'N' ? y0 - ol : y0, Y1 = hs === 'N' ? y1 : y1 + ol;
        P(hs === 'N' ? 'S' : 'N', [[x0 - ov, Y0, zAt(Y0)], [x1 + ov, Y0, zAt(Y0)], [x1 + ov, Y1, zAt(Y1)], [x0 - ov, Y1, zAt(Y1)]]);
        for (const x of [x0, x1]) ends.push(prism([[x - 0.25, y0, lo], [x - 0.25, y1, lo], [x - 0.25, y1, zAt(y1)], [x - 0.25, y0, zAt(y0)]].filter((p, i, a) => i < 2 || Math.abs(p[2] - lo) > 0.01), [0.5, 0, 0]));
      } else {
        const span = x1 - x0, k = (hi - lo) / span; pitch = k * 12;
        const zAt = (x) => hs === 'E' ? lo + (x - x0) * k : hi - (x - x0) * k;
        const ol = r.overhang_low ?? ov, X0 = hs === 'E' ? x0 - ol : x0, X1 = hs === 'E' ? x1 : x1 + ol;
        P(hs === 'E' ? 'W' : 'E', [[X0, y0 - ov, zAt(X0)], [X1, y0 - ov, zAt(X1)], [X1, y1 + ov, zAt(X1)], [X0, y1 + ov, zAt(X0)]]);
        for (const y of [y0, y1]) ends.push(prism([[x0, y - 0.25, lo], [x1, y - 0.25, lo], [x1, y - 0.25, zAt(x1)], [x0, y - 0.25, zAt(x0)]].filter((p, i) => i < 2 || Math.abs(p[2] - lo) > 0.01), [0, 0.5, 0]));
      }
    }
    for (const pnl of parts) {
      const area = polyArea3(pnl.q), c = pnl.q.reduce((a, p) => a.map((v, i) => v + p[i] / pnl.q.length), [0, 0, 0]);
      const [p0, p1, p2] = pnl.q, u1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], u2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
      let n = [u1[1] * u2[2] - u1[2] * u2[1], u1[2] * u2[0] - u1[0] * u2[2], u1[0] * u2[1] - u1[1] * u2[0]];
      const nl = Math.hypot(...n) * (n[2] < 0 ? -1 : 1); n = n.map(v => +(v / nl).toFixed(4));
      const L = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const flat01 = Math.abs(p1[2] - p0[2]) < 1e-6, eave = flat01 ? L(p0, p1) : L(p1, p2), slope = flat01 ? L(p1, p2) : L(p0, p1);
      add('roof', 'roof', `${r.id}-${pnl.facing}${pnl.n ? '-' + pnl.n : ''}`, prism(pnl.q, [0, 0, T]), 'roof', {
        kind: 'roof', id: `${r.id}-${pnl.facing}${pnl.n ? '-' + pnl.n : ''}`, roof: r.id, roof_name: r.name || r.id, roof_type: r.type, facing: pnl.facing,
        area_sqft: +area.toFixed(1), pitch_in12: +(pnl.pitch ?? pitch).toFixed(1), overhang_ft: ov, eave_ft: +eave.toFixed(2), slope_ft: +slope.toFixed(2), normal: n, label_pt: [+c[0].toFixed(2), +c[1].toFixed(2), +(c[2] + T).toFixed(2)],
      });
    }
    if (!r.open_ends && ends.length) add('roof', 'roof', r.id + '-ends', merge(ends), 'roof_end', { kind: 'roof_end', id: r.id }); // open_ends: porch roofs on posts
  }

  return { root, M, F };
}

// Plan-frame helpers the app also uses
export function polyArea3(q) { // area of a planar 3D polygon
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; x += a[1] * b[2] - a[2] * b[1]; y += a[2] * b[0] - a[0] * b[2]; z += a[0] * b[1] - a[1] * b[0]; }
  return Math.hypot(x, y, z) / 2;
}
export function pointInPoly(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export function labelPoint(poly) {
  // area centroid; if outside (L-shapes), fall back to the best interior grid sample
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length]; const c = x0 * y1 - x1 * y0; a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c; }
  const C = [cx / (3 * a), cy / (3 * a)];
  if (pointInPoly(C, poly)) return C;
  const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
  let best = C, bd = -1;
  for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
    const p = [Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * i / 20, Math.min(...ys) + (Math.max(...ys) - Math.min(...ys)) * j / 20];
    if (!pointInPoly(p, poly)) continue;
    let d = Infinity; for (let k = 0; k < poly.length; k++) { const [x0, y0] = poly[k], [x1, y1] = poly[(k + 1) % poly.length]; const L2 = (x1 - x0) ** 2 + (y1 - y0) ** 2; const t = Math.max(0, Math.min(1, ((p[0] - x0) * (x1 - x0) + (p[1] - y0) * (y1 - y0)) / L2)); d = Math.min(d, Math.hypot(p[0] - x0 - t * (x1 - x0), p[1] - y0 - t * (y1 - y0))); }
    if (d > bd) { bd = d; best = p; }
  }
  return best;
}
