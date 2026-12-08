# Working on Home Twin

- This is a public template. Keep sample models fictional. Never commit real home layouts, addresses, photos, readings, credentials, or local paths.
- `house.json` is the editable model. `build.py` validates it and derives room areas. Keep IDs stable. Units: feet, plan x east, y north, z up.
- `house-builder.js` is shared by the browser and exporters. Thermal simulation is optional and uncalibrated.
- Use the Makefile as the main entrypoint: `make help`, `make install`, `make serve`. Run `make test`, `make build`, and `make export` after geometry changes. Generated files belong in ignored directories.
- Keep dependencies small, docs concise, and writing free of em dashes.
