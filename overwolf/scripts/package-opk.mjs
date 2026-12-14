// Zips dist/app into release/crimson-ledger-overwolf-<version>.opk (an OPK is a zip with manifest.json at the root).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(root, "dist", "app");
const version = readFileSync(join(root, "..", "VERSION"), "utf8").trim();
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

const files = {};
for (const f of walk(app).sort()) files[relative(app, f).split("\\").join("/")] = new Uint8Array(readFileSync(f));
if (!files["manifest.json"]) throw new Error("dist/app/manifest.json missing: run npm run build first");
// Fixed mtime: the same input gives the same bytes.
const opk = zipSync(files, { level: 9, mtime: new Date("2020-01-01T00:00:00Z") });

const outDir = join(root, "release");
mkdirSync(outDir, { recursive: true });
const name = `crimson-ledger-overwolf-${version}.opk`;
writeFileSync(join(outDir, name), opk);
const sha = createHash("sha256").update(opk).digest("hex");
writeFileSync(join(outDir, `${name}.sha256`), `${sha}  ${name}\n`);
console.log(`${name}  ${(opk.length / 1048576).toFixed(1)} MiB  sha256 ${sha}`);
