import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {buildHouse} from '../house-builder.js';
import {thCreate, thRun} from '../thermal.mjs';

const load = name => JSON.parse(fs.readFileSync(new URL('../' + name, import.meta.url)));
const house = load('house.json'), cfg = load('thermal.json');

test('sample mesh positions are finite, including its operable door', () => {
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
});

test('thermal sample produces finite readings in both rooms', () => {
  const result = thRun(house, {...cfg, hours: 1}, {everyMin: 15});
  assert.equal(result.sensors.length, 2);
  assert.ok(result.readings.length >= 8);
  assert.ok(result.readings.every(r => Number.isFinite(r.value)));
});

test('simulation remains finite with the connecting door closed', () => {
  const closed = structuredClone(house);
  closed.walls.find(w => w.id === 'wall-divider').openings[0].open = false;
  const m = thCreate(closed, cfg);
  m.step(600);
  assert.ok([...m.T].every(Number.isFinite));
});
