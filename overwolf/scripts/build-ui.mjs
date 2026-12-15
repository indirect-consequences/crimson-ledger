// Assembles the Go app's pages for the Overwolf window, byte for byte the same sources the Go shell embeds
// (shell/web, viewer/web, logger/web, internal/ui/page/keyfield.*), so the two apps cannot drift apart.
// Mirrors shell.BuildPage and viewer/web.moduleJS: each module becomes one classic script that registers
// function (root, api) with window.__shell; the DOM template for its shadow root is created by the same script.
// Output: public/ui/* (copied into the OPK by vite). Overwolf pages cannot hold inline scripts (CSP), hence files.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "..");
const out = join(root, "public", "ui");
mkdirSync(out, { recursive: true });
const read = (...p) => readFileSync(join(repo, ...p), "utf8");

const keyfieldJS = read("internal", "ui", "page", "keyfield.js");
const keyfieldCSS = read("internal", "ui", "page", "keyfield.css");

// The shell: bar markup is built into desktop.html; its stylesheet and runtime are served as they are.
writeFileSync(join(out, "shell.css"), read("shell", "web", "shell.css"));
writeFileSync(join(out, "shell.js"), read("shell", "web", "shell.js"));
writeFileSync(join(out, "keyfield.js"), keyfieldJS);

// Same order and scoping as viewer/web/web.go moduleJS: every library gets a window whose __app is api.ns.
const LIBS = ["style.js", "tracks.js", "radar.js", "list.js", "panels.js", "world.js", "appearance.js"];
function ledgerJS() {
  let js = "";
  for (const f of LIBS) js += "(function (window) {\n" + read("viewer", "web", f) + "\n})({ __app: api.ns });\n";
  return js + read("viewer", "web", "app.js");
}

const modules = [
  { id: "scout", body: read("logger", "web", "index.html"), css: read("logger", "web", "app.css") + keyfieldCSS, js: read("logger", "web", "app.js") },
  { id: "ledger", body: read("viewer", "web", "index.html"), css: keyfieldCSS + "\n" + read("viewer", "web", "app.css"), js: ledgerJS() },
];

for (const m of modules) {
  const lower = m.body.toLowerCase();
  for (const tag of ["<template", "</template", "<script", "<style"]) if (lower.includes(tag)) throw new Error(`${m.id}: body must not contain ${tag}`);
  const q = JSON.stringify(m.id);
  const script =
    `(function () {\n` +
    `  var d = new DOMParser().parseFromString(${JSON.stringify(`<!doctype html><body><template id="tpl-${m.id}">${m.body}</template>`)}, "text/html");\n` +
    `  document.body.append(document.importNode(d.querySelector("template"), true));\n` +
    `})();\n` +
    `window.__shell.style(${q}, ${JSON.stringify(m.css)});\n` +
    `window.__shell.register(${q}, function (root, api) {\n"use strict";\n${m.js}\n});\n`;
  writeFileSync(join(out, `${m.id}.js`), script);
}

cpSync(join(repo, "logger", "module", "tile.png"), join(out, "scout.png"));
cpSync(join(repo, "viewer", "module", "tile.png"), join(out, "ledger.png"));
console.log("build-ui: wrote public/ui (shell, keyfield, scout, ledger)");
