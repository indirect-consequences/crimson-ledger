// Fails the build when the built app would be rejected by Overwolf or breaks a project rule.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(root, "dist", "app");
const errors = [];
const err = (m) => errors.push(m);

const m = JSON.parse(readFileSync(join(app, "manifest.json"), "utf8"));
const version = readFileSync(join(root, "..", "VERSION"), "utf8").trim();
if (m.manifest_version !== 1) err("manifest_version must be 1");
if (m.type !== "WebApp") err('type must be "WebApp"');
for (const k of ["name", "author", "version", "minimum-overwolf-version", "description", "icon"]) if (!m.meta?.[k]) err(`meta.${k} missing`);
if ((m.meta?.description ?? "").length > 180) err("meta.description over 180 characters");
if (m.meta?.version !== version) err(`meta.version ${m.meta?.version} != VERSION ${version}`);
if ((m.meta?.dock_button_title ?? "").length > 18) err("dock_button_title over 18 characters");
for (const k of ["icon", "icon_gray", "launcher_icon", "window_icon"]) {
  const f = m.meta?.[k];
  if (f && !existsSync(join(app, f))) err(`meta.${k} file ${f} missing`);
}
if (existsSync(join(app, m.meta?.icon ?? "x")) && statSync(join(app, m.meta.icon)).size > 30 * 1024) err("icon over 30 KB");
const perms = m.permissions ?? [];
for (const p of perms) if (!["FileSystem"].includes(p)) err(`unexpected permission ${p}: least privilege, add it to the allow list in check-manifest.mjs on purpose`);
if (!m.data?.windows?.[m.data?.start_window]) err("start_window is not a declared window");
for (const [name, w] of Object.entries(m.data?.windows ?? {})) if (!existsSync(join(app, w.file))) err(`window ${name}: ${w.file} missing from the build`);

// Project rules over shipped JS/HTML: no eval, no remote scripts, every page has a CSP.
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
for (const f of walk(app)) {
  if (f.endsWith(".html")) {
    const html = readFileSync(f, "utf8");
    if (!/Content-Security-Policy/i.test(html)) err(`${f}: no CSP meta tag`);
    if (/<script[^>]+src="https?:/i.test(html)) err(`${f}: remote script`);
    if (/<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(html)) err(`${f}: inline script`);
  }
  if (f.endsWith(".js") && /\beval\s*\(|new Function\s*\(/.test(readFileSync(f, "utf8"))) err(`${f}: eval or new Function in shipped code`);
}
if (errors.length) { console.error("check-manifest FAILED:\n - " + errors.join("\n - ")); process.exit(1); }
console.log("check-manifest OK");
