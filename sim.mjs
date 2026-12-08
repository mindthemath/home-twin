// Optional offline synthetic scenario. Run make sim, then rebuild the viewer.
import fs from 'node:fs';
import {thRun} from './thermal.mjs';

const house = JSON.parse(fs.readFileSync(new URL('./dist/house.json', import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(new URL('./thermal.json', import.meta.url)));
const result = thRun(house, cfg, {everyMin: 15});
fs.mkdirSync(new URL('./sim/', import.meta.url), {recursive: true});
fs.writeFileSync(new URL('./sim/example.json', import.meta.url), JSON.stringify(result));
console.log(`Simulated ${cfg.hours} hours, ${result.sensors.length} sensors, ${result.readings.length} synthetic readings.`);
