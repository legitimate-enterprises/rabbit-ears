// Fails unless @rabbit-ears/core's version is the server's, as server/api/openapi.yaml states
// it: the core package is published with each server release under the server's version.
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const core = JSON.parse(read("../packages/core/package.json")).version;
const server = /^info:\n(?:[ \t].*\n)*?[ ]{2}version: *(\S+)/m.exec(
  read("../../server/api/openapi.yaml"),
)?.[1];
if (core !== server) {
  console.error(
    `packages/core/package.json is ${core}, server/api/openapi.yaml is ${server}: make them equal`,
  );
  process.exit(1);
}
