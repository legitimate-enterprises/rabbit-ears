# Codebase context for model routing

Written by `/jev-route init`; edit freely. `## General` facts go with every plan;
a `## <path>` section is sent only when a planned file is under that path.

## General

- screenshots/ images are written by `make screenshots` from the demo server; regenerate rather than edit by hand.

## server/internal/

- playback/decide.go is pure: probed tracks and the client's capability snapshot go in and an ordered fallback plan comes out, with no IO.
- replica/ defines what a device's local copy holds; changing it changes the sync schema, which follows SemVer and docs/deprecations.md.

## web/apps/

- client/src/player/capabilities.ts builds the snapshot that server/internal/playback/decide.go consumes; keep their shapes in step.
