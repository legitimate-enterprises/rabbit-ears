.DEFAULT_GOAL := help
.PHONY: help deps generate build dist run test test-unit test-integration test-race style format lint drift clean

PORT ?= 8477

help: ## Print this target list
	@grep -hE '^[a-z0-9-]+:.*##' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  %-18s %s\n", $$1, $$2}'

# Local and CI lint with this release, built here from source by the local
# Go toolchain, whatever golangci-lint is on the PATH.
GOLANGCI_LINT_VERSION := v2.16.0
GOLANGCI_LINT := build/tools/golangci-lint-$(GOLANGCI_LINT_VERSION)

deps: ## Require ffmpeg, download Go modules, generate API code
	@command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null \
		|| { echo "ffmpeg and ffprobe are required (README Building)" >&2; exit 1; }
	go mod download
	$(MAKE) --no-print-directory generate

$(GOLANGCI_LINT):
	GOBIN="$(CURDIR)/build/tools" go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION)
	mv build/tools/golangci-lint $@

generate: ## Regenerate api/api.gen.go from api/openapi.yaml
	go generate ./api

# Regenerating first means the handlers only compile if they implement the
# spec as it stands. The web client rides in the binary; a plain `go build`
# embeds whatever the last `make build` left, or nothing.
build: generate ## Generate from the spec, build the web client into the binary, compile into build/
	$(MAKE) --no-print-directory -C ../web build
	rsync -a --delete --exclude .gitignore ../web/dist/ internal/webui/site/
	go build -o build/rabbit-ears ./cmd/rabbit-ears

VERSION = $(shell sed -n 's/^  version: *//p' api/openapi.yaml | head -1)
DIST_PLATFORMS := darwin/arm64 linux/amd64 linux/arm64

# Without cgo every platform builds on any host. macOS ties a permission it
# granted the server, such as reading the media volume, to the binary's
# signature, and asks again for every unsigned build.
dist: build ## Release archives into build/dist/ (CODESIGN_P12 and CODESIGN_P12_PASSWORD_FILE sign the macOS binary)
	rm -rf build/dist build/stage
	mkdir -p build/dist
	@set -e; for p in $(DIST_PLATFORMS); do \
		os=$${p%/*}; arch=$${p#*/}; name=rabbit-ears-server-v$(VERSION)-$$os-$$arch; \
		mkdir -p build/stage/$$name; \
		CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags='-s -w' -o build/stage/$$name/rabbit-ears ./cmd/rabbit-ears; \
		if [ $$os = darwin ] && [ -n "$$CODESIGN_P12" ]; then \
			rcodesign sign --binary-identifier enterprises.legitimate.rabbit-ears.server \
				--p12-file "$$CODESIGN_P12" --p12-password-file "$$CODESIGN_P12_PASSWORD_FILE" \
				build/stage/$$name/rabbit-ears; \
		fi; \
		cp ../LICENSE build/stage/$$name/; \
		COPYFILE_DISABLE=1 tar -C build/stage -czf build/dist/$$name.tar.gz $$name; \
		echo "build/dist/$$name.tar.gz"; \
	done
	cd build/dist && shasum -a 256 *.tar.gz > SHA256SUMS

run: ## Run the server on PORT (default 8477)
	RABBIT_EARS_PORT=$(PORT) RABBIT_EARS_DEVELOPMENT=1 go run ./cmd/rabbit-ears

test: test-integration ## Every tier

test-unit: ## go test without the tests that need ffmpeg or fixtures/
	go test -short -timeout 30m ./...

# Every test, the unit tier included: `go test` has no way to run only the
# rest. httpapi alone outlasts go test's 10-minute default on a slow runner.
test-integration: ## go test with ffmpeg against fixtures/, fetched when missing
	../scripts/fetch-fixtures.sh
	go test -timeout 30m ./...

# Not a CI tier: the race detector instruments the SQLite driver, itself Go,
# so a package that queries much runs many times slower.
test-race: ## Every test under the race detector; a quarter of an hour on a fast Mac
	../scripts/fetch-fixtures.sh
	go test -race -timeout 45m ./...

style: ## gofmt in checking mode
	@out="$$(gofmt -l .)"; [ -z "$$out" ] || { echo "gofmt needed:"; echo "$$out"; exit 1; }

format: ## gofmt in place
	gofmt -w .

# GOOS reaches the files only the other system builds.
lint: drift $(GOLANGCI_LINT) ## golangci-lint for each supported system, and spec drift
	@for os in linux darwin; do \
		echo "golangci-lint ($$os)"; GOOS=$$os $(GOLANGCI_LINT) run ./... || exit 1; \
	done

drift: ## Fail if api/api.gen.go is stale against api/openapi.yaml
	@tmp="$$(mktemp -d)"; trap 'rm -rf "$$tmp"' EXIT; \
	sed "s|^output:.*|output: $$tmp/api.gen.go|" api/oapi-codegen.yaml > "$$tmp/config.yaml" && \
	(cd api && go tool oapi-codegen -config "$$tmp/config.yaml" openapi.yaml) && \
	cmp -s "$$tmp/api.gen.go" api/api.gen.go || { echo "api/api.gen.go is stale; run make generate" >&2; exit 1; }

clean: ## Remove build products and the embedded web client
	rm -rf build
	find internal/webui/site -mindepth 1 ! -name .gitignore -delete
