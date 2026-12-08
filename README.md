# Home Twin

[![Home Twin demo with stove heat spreading between two rooms](docs/demo.png)](https://mindthemath.github.io/home-twin/)

A starter for modeling your home in the browser, exporting it to Blender or a 3D printer, and experimenting with heat flow.

The included 24 by 16 foot house is entirely fictional: two rooms separated by an operable door and a high operable hopper window, two exterior windows, a simple roof, and a working simulated wood stove. There are no real home plans, photos, sensor readings, or location data in this template.

**[Try the live demo](https://mindthemath.github.io/home-twin/)**

The demo deploys from `main` through GitHub Actions and publishes only `dist/`. The Pages workflow is restricted to this template repository so copies do not automatically publish personal models. To publish your own fictional demo, enable Pages with GitHub Actions in repository settings and explicitly change the workflow's repository guard. Never publish a real home model without reviewing its privacy implications.

## Start here

Use GitHub's **Use this template** button to create your own repository. **Make that repository private if you will model your real home.** A private repository does not make a deployed website private.

The **Makefile is the main entrypoint**. Run `make` or `make help` to list commands.

Requirements: Make, `uv` with Python 3.10+, Bun, and Node.js 18+. Only one JavaScript dependency is needed: three.js, pinned to 0.175.0.

```sh
make install
make serve
```

Open http://127.0.0.1:8181. The server binds to localhost, not your LAN. Stop it with Ctrl-C. No cloud account, API key, or telemetry is required. The build copies three.js locally, so the viewer needs no CDN or font service.

## Commands

| Command | What it does |
| --- | --- |
| `make help` | List available commands (also the default for `make`) |
| `make install` | Install pinned JavaScript dependencies |
| `make serve` | Build and serve the local demo |
| `make build` | Validate the model and generate `dist/` |
| `make test` | Run model, mesh, and simulation tests |
| `make export` | Build and write GLB/STL files to `out/` |
| `make sim` | Run the offline heat simulation and rebuild |

Build, serve, export, and simulation commands do not watch for changes. Keep the server running, run `make build` in another terminal after editing, and refresh the browser. Bun scripts remain available as secondary shortcuts.

## Make your first change

Edit `house.json`, then rebuild with `make build` and refresh the browser.

1. Rename `Room A` and `Room B` by changing each room's `name`.
2. Move the south window two feet west: on `wall-south`, change its `start` from 17 to 15 and `end` from 21 to 19.
3. Make Room B wider: change the east-edge x coordinates from 24 to 28 in its polygon, the east wall's endpoints, the north wall's starting point, the south wall's ending point, and the roof's rectangle. Room areas update automatically. The north window is measured from the north wall's starting point, so adjust its distances if you want it to stay in place.
4. Try opening or closing the connecting door by selecting it in the viewer. Double-click a floor to walk through the model.

This is a data-first tool, not a drawing editor. Editing rooms does not automatically move their walls or roofs. For a new home, choose a plan origin, trace room polygons, then add wall centerlines, openings, and roof rectangles. Start with one level and simple shapes. Measure heights instead of guessing when you can.

## Model conventions

- Source geometry uses feet. x goes east (plan right), y goes north (plan up), z goes up. Set `north_angle_deg` to describe plan north relative to true north.
- Levels use stable IDs `L1` and optionally `L2`. The current explorer supports up to two levels and has some second-floor visibility and section presets based on a 9 foot floor elevation.
- A room has an ID, level, name, and polygon of `[x,y]` points. `area_sqft` is derived at build time. Use non-self-intersecting polygons with no overlapping rooms on a level.
- Walls are centerlines `a` to `b`, with positive `thickness` and `height`. Exterior walls extend at corners to help close gaps.
- Openings use distances in feet from `a`, not world coordinates: `start`, `end`, `sill`, `head`. Give each opening an ID. For a swing door, set `operable`, `opens_into`, `hinge`, and `open` as in the example.
- A gable roof uses `rect: [x0,y0,x1,y1]`, `ridge_axis`, `eave_z`, `rise`, and `overhang`.
- Sensors use `position: [x,y,height_above_level_floor]`. Readings use `{sensor, t, value}` or CSV columns `sensor,t,value`, with ISO timestamps and Fahrenheit temperatures.
- Keep IDs stable so sensor associations and saved viewer state continue to work.

`build.py` catches common core-model errors, but is not a complete geometry checker. Detailed fixture types are implemented in `house-builder.js`. Add complexity gradually and verify it visually.

## Export

```sh
make export
```

Outputs go to ignored `out/`:

- `house.glb`: meters, Y-up. Import into Blender with File > Import > glTF 2.0.
- `house_L1_1-100.stl` and `house_roof_1-100.stl`: millimeters, Z-up, scale 1:100. Additional levels produce additional parts. Thin walls are thickened to a 1.2 mm minimum at print scale. Glass is omitted.

Browser export buttons also offer JSON, CSV, GLB, OBJ, and STL downloads. Inspect meshes in your slicer before printing. Exports are not guaranteed to be watertight or suitable for construction/CAD fabrication.

## Optional heat simulation

The Sensors tab has a live simulation with a synthetic cold-day scenario. Click **Run simulation** to start the stove's scheduled burns, or use **Add wood** and the feeding selector. Increase the speed to see the house warm up sooner. The stove glows with its output; sensor temperatures and the heat map show warmth moving from Room A into Room B.

Select the connecting door or high interior window to open or close it, or double-click it. Close the door while leaving the hopper open to explore heat transfer through the high opening. Close both to trap more warmth in the stove room. These controls rebuild the airflow model while preserving the current simulation state.

Edit `thermal.json` to change weather, envelope U-values, thermal mass, backup heating, and stove loads. The example sensors are located by room ID. The screenshot above shows the simulated state after the 12-hour example run, with the roof hidden for clarity.

```sh
make sim
```

This runs the same model offline, writes ignored `sim/example.json`, and rebuilds the viewer with synthetic readings. Delete that generated file after changing the house or scenario if you do not regenerate it. To omit the simulation entirely:

```sh
make build BUILD_FLAGS=--no-thermal
```

The solver uses a coarse grid with floor air, ceiling air, and thermal mass. It approximates conduction, radiation, and buoyant exchange through openings. Backup heat is an idealized uniform source, not individual modeled equipment. Airflow and envelope coefficients are estimates. Do not use results for equipment sizing, code compliance, fire safety, or energy guarantees. Compare against real measurements before drawing conclusions.

## Project layout

```text
Makefile            Main entrypoint: run make help
house.json          Editable fictional model
build.py            Validation, derived areas, local browser build
app.html / app.js   Three.js explorer and sensor UI
house-builder.js    Shared mesh builder for browser and exports
export.mjs          GLB and printable STL exports
thermal.json        Fictional simulation scenario
thermal.mjs         Shared heat-flow solver
thermal-ui.js       Optional browser simulation UI
sim.mjs             Offline simulation
AGENTS.md           Minimal guidance for coding agents
```

Run the model, mesh, and simulation tests:

```sh
make test
```

Generated `dist/`, `out/`, and `sim/` are ignored. Serve only `dist/`, never a repository that contains private files. The build embeds the complete selected model and optional simulation inputs in the page. Anything you deploy is readable by visitors.

The viewer stores preferences, sensor data, and door states in your browser's localStorage using `home-twin-` keys. Do not reuse an origin between unrelated private homes without clearing that state. Files imported in the browser stay local unless you explicitly export or publish them.

## Privacy and sharing

This template starts with fresh Git history and reusable code only. Keep real plans, photos, geospatial files, addresses, network configuration, and sensor histories in private repositories or ignored `private/`, `local/`, and `photos/` folders. `.gitignore` is a convenience, not a security boundary. Never commit secrets or sensitive data, even temporarily: deleting a file later does not remove it from Git history.

MIT licensed. three.js is MIT licensed separately; its license is copied into the local build.
