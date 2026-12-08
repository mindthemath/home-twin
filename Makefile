.DEFAULT_GOAL := help
.PHONY: help install build serve test export sim

BUILD_FLAGS ?=

help:
	@printf '%s\n' \
	  'make install  Install pinned JavaScript dependencies' \
	  'make serve    Build and serve locally on 127.0.0.1:8181' \
	  'make build    Validate the model and build dist/' \
	  'make test     Run model, mesh, and simulation tests' \
	  'make export   Build and export GLB/STL files to out/' \
	  'make sim      Run the offline simulation and rebuild' \
	  'make build BUILD_FLAGS=--no-thermal  Build without simulation'

install:
	bun install --frozen-lockfile

build:
	uv run --no-project python build.py $(BUILD_FLAGS)

serve: build
	uv run --no-project python -m http.server 8181 --bind 127.0.0.1 --directory dist

test:
	uv run --no-project python -m unittest discover -s tests
	node --test tests/*.test.mjs

export: build
	node export.mjs

sim: build
	node sim.mjs
	$(MAKE) build
