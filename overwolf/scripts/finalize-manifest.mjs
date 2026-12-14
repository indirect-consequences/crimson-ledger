// Stamps dist/app/manifest.json with the repo VERSION (single source of truth, same as the Go binaries).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = readFileSync(join(root, "..", "VERSION"), "utf8").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`VERSION ${JSON.stringify(version)} is not x.y.z`);
const p = join(root, "dist", "app", "manifest.json");
const m = JSON.parse(readFileSync(p, "utf8"));
m.meta.version = version;
writeFileSync(p, JSON.stringify(m, null, 2) + "\n");
console.log(`manifest version ${version}`);
