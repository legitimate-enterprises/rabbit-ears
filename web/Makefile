# Node comes from the PATH (nvm users: select an LTS first).
.DEFAULT_GOAL := help
.PHONY: help deps generate build run test test-unit test-e2e test-e2e-chrome test-e2e-firefox test-e2e-webkit style lint format clean core-pack screenshots screenshots-web screenshots-server

help: ## Print this target list
	@grep -hE '^[a-z0-9-]+:.*##' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  %-18s %s\n", $$1, $$2}'

deps: ## Install npm packages from the lockfile, generate the API client
	npm ci
	$(MAKE) --no-print-directory generate

generate: ## Regenerate packages/core/src/schema.gen.ts from the server's OpenAPI spec
	npm run generate

# The server's build runs this one where only the server's deps ran.
node_modules: package-lock.json
	npm ci

build: node_modules ## Bundle the client into dist/ and the admin into dist/admin/
	npm run build

run: ## Client and admin Vite dev servers on 5173 (admin under /admin/), proxying /api to the server
	npm run dev

test: test-unit test-e2e ## Every tier

test-unit: ## Vitest: core in Node, web-ui and the apps in jsdom
	npm run unit

# Only the e2e targets use the browsers, so they install them; chrome is the
# system's Google Chrome. On a CI runner their system libraries are installed
# too, which takes root.
test-e2e: ## Playwright against a real server over fixtures/; browsers and fixtures are fetched when missing
	npx playwright install $(if $(CI),--with-deps) firefox webkit
	../scripts/fetch-fixtures.sh
	npx playwright test

# One browser's project alone, on a fresh server of its own; CI runs each as
# a job of its own.
test-e2e-chrome: ## test-e2e in Google Chrome only
	../scripts/fetch-fixtures.sh
	npx playwright test --project=chrome --no-deps

test-e2e-firefox: ## test-e2e's client specs in Firefox only
	npx playwright install $(if $(CI),--with-deps) firefox
	../scripts/fetch-fixtures.sh
	npx playwright test --project=firefox --no-deps

test-e2e-webkit: ## test-e2e's client specs in WebKit only
	npx playwright install $(if $(CI),--with-deps) webkit
	../scripts/fetch-fixtures.sh
	npx playwright test --project=webkit --no-deps

# The checkout's client and admin apps in Google Chrome over the demo server's
# data; see playwright.screenshots.config.ts.
SHOTS := npx playwright test -c playwright.screenshots.config.ts

screenshots: node_modules ## Web client and admin store screenshots into ../screenshots/
	$(SHOTS)

screenshots-web: node_modules ## Web client store screenshots into ../screenshots/web/
	$(SHOTS) --project web

screenshots-server: node_modules ## Admin page screenshots into ../screenshots/server/
	$(SHOTS) --project server

style: ## Prettier in checking mode
	npm run style

format: ## Prettier in place
	npm run format

lint: ## API client drift and core version against the spec, ESLint, then type checking; cheapest first
	npm run -s drift
	npm run lint
	npm run typecheck

core-pack: node_modules ## The core package as build/rabbit-ears-core-<version>.tgz, as a release attaches it
	npm run -s pack-core

clean: ## Remove build products and node_modules
	rm -rf dist build packages/core/dist node_modules
