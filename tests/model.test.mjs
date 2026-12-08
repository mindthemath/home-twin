import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {buildHouse} from '../house-builder.js';
import {thCreate, thRun} from '../thermal.mjs';

const load = name => JSON.parse(fs.readFileSync(new URL('../' + name, import.meta.url)));
const house = load('house.json'), cfg = load('thermal.json');

test('sample meshes include an operable door and hopper window with finite geometry', () => {
  const {root} = buildHouse(THREE, house);
  let count = 0;
  root.traverse(o => {
    if (!o.isMesh) return;
    count++;
    assert.ok([...o.geometry.attributes.position.array].every(Number.isFinite));
  });
  assert.ok(count > 10);
  assert.ok(root.getObjectByName('L1'));
  assert.ok(root.getObjectByName('roof'));
  const kinds = new Set();
  root.traverse(o => { if (o.isMesh) kinds.add(o.userData.kind); });
  assert.ok(kinds.has('door'));
  assert.ok(kinds.has('window_sash'));
});

test('thermal sample produces finite readings in both rooms', () => {
  const result = thRun(house, {...cfg, hours: 1}, {everyMin: 15});
  assert.equal(result.sensors.length, 2);
  assert.ok(result.readings.length >= 8);
  assert.ok(result.readings.every(r => Number.isFinite(r.value)));
});

test('simulation remains finite with the connecting door closed', () => {
  const closed = structuredClone(house);
  closed.walls.find(w => w.id === 'wall-divider').openings.find(o => o.type === 'door').open = false;
  const m = thCreate(closed, cfg);
  m.step(600);
  assert.ok([...m.T].every(Number.isFinite));
});

function temperatures(model, config) {
  const {readings} = thRun(model, {...config, hours: 6}, {everyMin: 360});
  return Object.fromEntries(readings.slice(-2).map(r => [r.sensor, r.value]));
}

test('the stove warms its own room and the adjoining room', () => {
  const heated = temperatures(house, cfg);
  const unheated = temperatures(house, {...cfg, stoves: []});
  assert.ok(heated['sim-example-a'] > unheated['sim-example-a'] + 4);
  assert.ok(heated['sim-example-b'] > unheated['sim-example-b'] + 2);
});

test('an open hopper passes heat even with the connecting door closed', () => {
  const model = structuredClone(house);
  const openings = model.walls.find(w => w.id === 'wall-divider').openings;
  openings.find(o => o.type === 'door').open = false;
  const open = temperatures(model, cfg);
  openings.find(o => o.operable === 'hopper').open = false;
  const closed = temperatures(model, cfg);
  assert.ok(open['sim-example-b'] > closed['sim-example-b'] + 0.2);
  assert.ok(open['sim-example-a'] < closed['sim-example-a']);
});
