// Node export: house.glb (meters, Blender-ready) + per-level print STLs (1:100, mm, Z-up)
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { buildHouse } from './house-builder.js';

// minimal FileReader for GLTFExporter in Node
globalThis.FileReader = class { readAsArrayBuffer(b) { b.arrayBuffer().then(r => { this.result = r; this.onloadend && this.onloadend(); }); } readAsDataURL(b) { b.arrayBuffer().then(r => { this.result = 'data:application/octet-stream;base64,' + Buffer.from(r).toString('base64'); this.onloadend && this.onloadend(); }); } };

// Build first to validate input and derive room areas.
const house = JSON.parse(readFileSync('dist/house.json', 'utf8'));
mkdirSync('out', { recursive: true });

// GLB
{
  const { root } = buildHouse(THREE, house);
  const scene = new THREE.Scene(); scene.add(root);
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
  writeFileSync('out/house.glb', Buffer.from(glb));
  let n = 0; root.traverse(o => o.isMesh && n++);
  console.log('glb meshes', n, (glb.byteLength / 1024).toFixed(0) + 'KB');
}

// print STLs
const SCALE = 100, minWallMm = 1.2;
const minWallFt = (minWallMm / 1000) * SCALE / 0.3048;
const { root } = buildHouse(THREE, house, { minWallFt, includeGlass: false, includeScreens: true });
for (const lvl of [...house.levels.map(l => l.id), 'roof', 'decking']) {
  const g = root.getObjectByName(lvl);
  if (!g) continue;
  const geoms = [];
  g.traverse(o => { if (o.isMesh && o.userData.printable !== false) geoms.push(o.geometry.clone()); });
  const merged = new THREE.BufferGeometry();
  const pos = geoms.flatMap(x => Array.from((x.index ? x.toNonIndexed() : x).attributes.position.array));
  if (!pos.length) continue;
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // meters Y-up -> mm Z-up at 1:SCALE
  merged.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  merged.scale(1000 / SCALE, 1000 / SCALE, 1000 / SCALE);
  merged.computeBoundingBox();
  merged.translate(0, 0, -merged.boundingBox.min.z);
  merged.computeVertexNormals(); merged.computeBoundingBox();
  const mesh = new THREE.Mesh(merged);
  const stl = new STLExporter().parse(mesh, { binary: true });
  writeFileSync(`out/house_${lvl}_1-${SCALE}.stl`, Buffer.from(stl.buffer));
  const s = merged.boundingBox.getSize(new THREE.Vector3());
  console.log(lvl, 'STL size mm', s.x.toFixed(0), s.y.toFixed(0), s.z.toFixed(0));
}
