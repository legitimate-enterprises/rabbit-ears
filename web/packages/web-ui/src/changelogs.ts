// The root changelog-*.json files, which the build bundles: what changed for users, by day.
import type { Entry } from "@rabbit-ears/core/changelog";
import server from "../../../../changelog-server.json";
import web from "../../../../changelog-web.json";

export const serverChangelog: Entry[] = server;
export const webChangelog: Entry[] = web;
