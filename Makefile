.PHONY: build serve test export sim

build:
	uv run --no-project python build.py

serve: build
	uv run --no-project python -m http.server 8181 --bind 127.0.0.1 --directory dist

test:
	uv run --no-project python -m unittest discover -s tests
	node --test tests/*.test.mjs

export: build
	node export.mjs

sim: build
	node sim.mjs
	uv run --no-project python build.py
