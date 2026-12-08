import copy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from build import inline_json, validate


class ModelTests(unittest.TestCase):
    def setUp(self):
        self.house = json.loads((ROOT / 'house.json').read_text())

    def test_sample_and_derived_area(self):
        original = copy.deepcopy(self.house)
        model = validate(self.house)
        self.assertEqual([r['area_sqft'] for r in model['rooms']], [192, 192])
        self.assertEqual(self.house, original)

    def test_bad_reference(self):
        self.house['walls'][0]['level'] = 'missing'
        with self.assertRaisesRegex(ValueError, 'unknown level'):
            validate(self.house)

    def test_opening_outside_wall(self):
        self.house['walls'][0]['openings'][0]['end'] = 999
        with self.assertRaisesRegex(ValueError, 'opening overlaps or lies outside'):
            validate(self.house)

    def test_zero_length_wall(self):
        self.house['walls'][0]['b'] = self.house['walls'][0]['a']
        with self.assertRaisesRegex(ValueError, 'zero length'):
            validate(self.house)

    def test_duplicate_ids(self):
        self.house['rooms'][1]['id'] = self.house['rooms'][0]['id']
        with self.assertRaisesRegex(ValueError, 'Duplicate id'):
            validate(self.house)

    def test_inline_script_escaping(self):
        self.assertNotIn('</script>', inline_json({'name': '</script>'}))

    def test_no_em_dashes_or_local_paths(self):
        for path in ROOT.rglob('*'):
            if not path.is_file() or any(part in {'.git', 'node_modules', 'dist', 'out', 'sim', '__pycache__'} for part in path.relative_to(ROOT).parts):
                continue
            if path.suffix == '.png':
                continue  # Browser-rendered demo screenshot, checked visually.
            text = path.read_text()
            self.assertNotIn('\u2014', text, str(path))
            self.assertNotRegex(text, r'/(?:Users|home)/', str(path))


if __name__ == '__main__':
    unittest.main()
