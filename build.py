"""Build a local-only viewer from house.json. Requires Python 3.10+ and bun install."""
import argparse
import copy
import json
import math
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parent


def validate(house):
    """Check the core model and derive room areas without changing the source."""
    h = copy.deepcopy(house)

    def require(ok, message):
        if not ok:
            raise ValueError(message)

    def number(value):
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

    def point(value, size=2):
        return isinstance(value, list) and len(value) == size and all(number(v) for v in value)

    require(h.get('schema') == 'house-model/1.0', 'schema must be house-model/1.0')
    require(h.get('meters_per_unit') == 0.3048, 'The explorer currently requires feet (meters_per_unit: 0.3048)')
    for key in ('levels', 'rooms', 'walls'):
        require(isinstance(h.get(key), list) and h[key], f'{key} must be a nonempty list')
    for key in ('roofs', 'stairs', 'floor_openings', 'fixtures', 'heaters', 'zones', 'passive', 'sensors', 'readings'):
        h.setdefault(key, [])
        require(isinstance(h[key], list), f'{key} must be a list')
    ids = set()
    for key in ('levels', 'rooms', 'walls', 'roofs', 'stairs', 'floor_openings', 'fixtures', 'heaters', 'zones', 'sensors'):
        for obj in h[key]:
            ident = obj.get('id')
            require(isinstance(ident, str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]*', ident), f'{key}: use a stable alphanumeric id')
            require(ident not in ids, f'Duplicate id: {ident}')
            ids.add(ident)
    levels = {v['id']: v for v in h['levels']}
    require(set(levels) <= {'L1', 'L2'} and 'L1' in levels, 'The current viewer supports L1 and optional L2')
    for level in levels.values():
        require(number(level.get('elevation')) and number(level.get('height')) and level['height'] > 4.5, f"{level['id']}: elevation and height (>4.5 ft) are required")
    rooms = {r['id']: r for r in h['rooms']}
    for key in ('rooms', 'walls', 'stairs', 'floor_openings', 'fixtures', 'heaters', 'sensors'):
        for obj in h[key]:
            require(obj.get('level') in levels, f"{obj['id']}: unknown level")
            if obj.get('room'):
                require(obj['room'] in rooms, f"{obj['id']}: unknown room")
    for room in rooms.values():
        poly = room.get('polygon')
        require(isinstance(poly, list) and len(poly) >= 3 and all(point(p) for p in poly), f"{room['id']}: polygon needs at least three [x,y] points")
        area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1]))) / 2
        require(area > 0, f"{room['id']}: polygon has zero area")
        room['area_sqft'] = round(area, 2)
    for wall in h['walls']:
        prefix = wall['id']
        require(point(wall.get('a')) and point(wall.get('b')), f'{prefix}: a and b must be [x,y] points')
        length = math.dist(wall['a'], wall['b'])
        require(length > 0, f'{prefix}: wall has zero length')
        require(wall.get('kind') in ('interior', 'exterior', 'screen'), f'{prefix}: invalid wall kind')
        require(number(wall.get('thickness')) and wall['thickness'] > 0, f'{prefix}: thickness must be positive')
        wall.setdefault('height', levels[wall['level']]['height'])
        require(number(wall['height']) and wall['height'] > 0, f'{prefix}: height must be positive')
        end = 0
        opening_ids = set()
        for op in sorted(wall.get('openings', []), key=lambda o: o.get('start', -1)):
            require(op.get('id') and op['id'] not in opening_ids, f'{prefix}: openings need unique ids')
            opening_ids.add(op['id'])
            require(op.get('type') in ('window', 'door', 'opening'), f'{prefix}: invalid opening type')
            require(all(number(op.get(k)) for k in ('start', 'end', 'sill', 'head')), f'{prefix}: opening needs numeric start, end, sill, head')
            require(end <= op['start'] < op['end'] <= length, f'{prefix}: opening overlaps or lies outside wall')
            require(0 <= op['sill'] < op['head'] <= wall['height'], f'{prefix}: opening heights lie outside wall')
            if op.get('operable'):
                require(op.get('opens_into') in rooms, f'{prefix}: opens_into must name a room')
            end = op['end']
    for sensor in h['sensors']:
        require(point(sensor.get('position'), 3), f"{sensor['id']}: position must be [x,y,height_above_floor]")
    return h


def inline_json(value):
    return json.dumps(value, separators=(',', ':'), allow_nan=False).replace('</', '<\\/')


def build(model_path=ROOT / 'house.json', thermal=True):
    house = validate(json.loads(Path(model_path).read_text()))
    vendor = ROOT / 'node_modules/three'
    if not (vendor / 'build/three.module.js').is_file():
        raise ValueError('Missing three.js. Run bun install first.')
    app = (ROOT / 'app.js').read_text()
    builder = re.sub(r'^export ', '', (ROOT / 'house-builder.js').read_text(), flags=re.M)
    app = app.replace('/*__BUILDER__*/', builder)
    plugins = ''
    if thermal:
        cfg = json.loads((ROOT / 'thermal.json').read_text())
        source = (ROOT / 'thermal.mjs').read_text()
        names = re.findall(r'^export (?:function|const) (\w+)', source, flags=re.M)
        source = re.sub(r'^export ', '', source, flags=re.M)
        ui = (ROOT / 'thermal-ui.js').read_text().replace('/*__THERMAL_CFG__*/null', inline_json(cfg))
        demo = ROOT / 'sim/example.json'
        ui = ui.replace('/*__THERMAL_DEMO__*/null', inline_json(json.loads(demo.read_text())) if demo.exists() else 'null')
        plugins = 'const THERMAL = (() => {\n' + source + '\nreturn { ' + ', '.join(names) + ' };\n})();\n' + ui
    app = app.replace('/*__PLUGINS__*/', plugins)
    html = (ROOT / 'app.html').read_text().replace('__HOUSE_JSON__', inline_json(house)).replace('__APP_JS__', app)
    dist = ROOT / 'dist'
    dist.mkdir(exist_ok=True)
    (dist / 'index.html').write_text(html)
    (dist / 'house.json').write_text(json.dumps(house, indent=2) + '\n')
    (dist / 'check.mjs').write_text(app)
    for subdir in ('build', 'examples/jsm'):
        shutil.copytree(vendor / subdir, dist / 'vendor/three' / subdir, dirs_exist_ok=True)
    shutil.copyfile(vendor / 'LICENSE', dist / 'vendor/three/LICENSE')
    print(f'Built dist/index.html: {len(house["rooms"])} rooms, {len(house["walls"])} walls')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-thermal', action='store_true', help='omit the simulation UI')
    args = parser.parse_args()
    try:
        build(thermal=not args.no_thermal)
    except (ValueError, KeyError, TypeError) as exc:
        parser.exit(1, f'Model/build error: {exc}\n')
