// A small DOM for page tests (no dependencies): enough of Element, events, a canvas and an open shadow root to run the
// real Ledger module the way the shell mounts it (docs/plans/merge-apps.md section 10).
import fs from "node:fs";
import vm from "node:vm";

const VOID = new Set(["input", "br", "img", "hr", "meta"]);
const rel = (p) => new URL(p, import.meta.url);

export class Event {
  constructor(type, init = {}) { this.type = type; this.defaultPrevented = false; this.bubbles = true; Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  /** The real origin even when the event was retargeted to a shadow host (init.path, else the first dispatch target). */
  composedPath() { return this.path || [this._origin || this.target]; }
}

function makeStyle() {
  const s = {};
  Object.defineProperties(s, {
    setProperty: { value(k, v) { s[k] = String(v); } },
    getPropertyValue: { value(k) { return s[k] || ""; } },
    removeProperty: { value(k) { delete s[k]; } },
  });
  return s;
}

export class El {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {};
    this.listeners = {}; this._text = ""; this._value = ""; this.dataset = {}; this.style = makeStyle(); this.hidden = false; this.className = "";
    this.checked = false; this.disabled = false; this.tabIndex = -1; this._sel = 0; this.shadowRoot = null;
    if (this.tagName === "TEMPLATE") this.content = new El(doc, "#fragment");
    const self = this;
    this.classList = {
      _l() { return self.className.split(/\s+/).filter(Boolean); },
      add(c) { if (!this._l().includes(c)) self.className = [...this._l(), c].join(" "); },
      remove(c) { self.className = this._l().filter((x) => x !== c).join(" "); },
      contains(c) { return this._l().includes(c); },
      toggle(c, force) { const on = force === undefined ? !this.contains(c) : !!force; on ? this.add(c) : this.remove(c); return on; },
    };
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = v; }
  get type() { return this.attrs.type || (this.tagName === "INPUT" ? "text" : ""); }
  set type(v) { this.attrs.type = v; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = String(v); }
  get options() { return this.all().filter((c) => c.tagName === "OPTION"); }
  get value() {
    if (this.tagName === "SELECT") { const o = this.options[this._sel]; return o ? o.value : ""; }
    if (this.tagName === "OPTION") return this.attrs.value !== undefined ? this.attrs.value : this.textContent;
    return this._value;
  }
  set value(v) {
    if (this.tagName === "SELECT") { const i = this.options.findIndex((o) => o.value === String(v)); this._sel = i; return; }
    if (this.tagName === "OPTION") { this.attrs.value = String(v); return; }
    this._value = String(v);
  }
  get selectedIndex() { return this._sel; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  removeAttribute(k) { delete this.attrs[k]; if (k === "hidden") this.hidden = false; if (k.startsWith("data-")) delete this.dataset[k.slice(5)]; }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") { this._text += n; continue; }
      if (n.tagName === "#FRAGMENT") { const kids = [...n.children]; n.children = []; this._text += n._text; n._text = ""; kids.forEach((k) => { k.parentNode = null; this.append(k); }); continue; }
      if (n.parentNode) n.remove();
      n.parentNode = this; this.children.push(n);
    }
  }
  prepend(...nodes) { const old = this.children; this.children = []; this.append(...nodes); this.children.push(...old); }
  appendChild(n) { this.append(n); return n; }
  cloneNode(deep) {
    const c = new El(this.ownerDocument, this.tagName.toLowerCase());
    c.attrs = { ...this.attrs }; c.dataset = { ...this.dataset }; c.className = this.className; c._text = this._text; c._value = this._value; c.hidden = this.hidden;
    if (deep) for (const k of this.children) c.append(k.cloneNode(true));
    if (this.content && deep) c.content = this.content.cloneNode(true);
    return c;
  }
  attachShadow(init) {
    if (this.shadowRoot) throw new Error("already has a shadow root");
    const r = new El(this.ownerDocument, "#shadow-root"); r.host = this; r.mode = init && init.mode;
    this.shadowRoot = r; return r;
  }
  getElementById(id) { return this.all().find((e) => e.id === id) || null; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  dispatchEvent(e) {
    e.target = e.target || this; e._origin = e._origin || this;
    const up = (n) => n.parentNode || n.host || (n === this.ownerDocument.documentElement ? this.ownerDocument : null);
    for (let n = this; n && !e.stopped; n = e.bubbles ? up(n) : null) {
      e.currentTarget = n;
      for (const f of [...((n.listeners || {})[e.type] || [])]) f.call(n, e);
    }
    return !e.defaultPrevented;
  }
  click() { if (this.disabled) return; if (this.type === "checkbox") { this.checked = !this.checked; this.dispatchEvent(new Event("change")); } this.dispatchEvent(new Event("click")); }
  focus() { this.ownerDocument.activeElement = this; this.dispatchEvent(new Event("focus", { bubbles: false })); }
  select() {}
  get offsetWidth() { return 120; }
  get offsetHeight() { return 40; }
  get clientWidth() { return 800; }
  get clientHeight() { return 600; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; }
  getContext() { return this._ctx ||= makeCtx(); }
  setPointerCapture() {}
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    // Supports "tag", ".class", "#id", "[data-x]" and a descendant chain such as ".stabs button".
    const parts = sel.trim().split(/\s+/);
    const match = (e, p) => (p.startsWith(".") ? e.classList.contains(p.slice(1)) : p.startsWith("#") ? e.id === p.slice(1) : p.startsWith("[") ? e.attrs[p.slice(1, -1)] !== undefined || e.dataset[p.slice(6, -1)] !== undefined : e.tagName === p.toUpperCase());
    return this.all().filter((e) => {
      if (!match(e, parts[parts.length - 1])) return false;
      let a = e.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) { while (a && !match(a, parts[i])) a = a.parentNode; if (!a) return false; a = a.parentNode; }
      return true;
    });
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

export function makeCtx() {
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get(t, k) { if (k in t) return t[k]; if (k === "measureText") return () => ({ width: 40 }); return (...a) => { calls.push([k, ...a]); }; },
    set(t, k, v) { t[k] = v; return true; },
  });
  return ctx;
}

function parse(doc, html, root) {
  const stack = [root];
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { const t = m[5].replace(/\s+/g, " "); if (t.trim()) top._text += t; continue; }
    if (m[2] === undefined) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const e = new El(doc, tag);
    for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
      const v = a[2] === undefined ? "" : a[2];
      if (a[1] === "class") e.className = v; else if (a[1] === "hidden") e.hidden = true; else e.setAttribute(a[1], v);
    }
    if (e.attrs.value !== undefined && tag === "input") e._value = e.attrs.value;
    top.append(e);
    if (!VOID.has(tag) && !m[4]) stack.push(tag === "template" ? e.content : e);
  }
}

/** Fake timers: setTimeout/setInterval only run when the test calls tick(). */
function timers() {
  let now = 0, id = 0; const q = new Map();
  return {
    setTimeout(f, ms = 0) { q.set(++id, { f, at: now + ms }); return id; },
    clearTimeout(i) { q.delete(i); },
    setInterval(f, ms) { q.set(++id, { f, at: now + ms, every: ms }); return id; },
    clearInterval(i) { q.delete(i); },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [i, t] = due; now = t.at;
        if (t.every) t.at += t.every; else q.delete(i);
        t.f();
      }
      now = end;
    },
  };
}

// The module script in the order web.go joins it: each library in its own scope writing to api.ns, then app.js.
export const LIBS = ["style.js", "tracks.js", "radar.js", "list.js", "panels.js", "world.js", "appearance.js"];
export function moduleJS() {
  const wrap = (f) => "(function (window) {\n" + fs.readFileSync(rel(f), "utf8") + "\n})({ __app: api.ns });\n";
  return LIBS.map(wrap).join("") + fs.readFileSync(rel("app.js"), "utf8");
}

// Every function the Ledger module binds (the shell prefixes them with "ledger.").
export const BINDINGS = ["loadSettings", "saveSettings", "revealKey", "generateKey", "connect", "setRuleset", "getCharts", "getLayers", "getWowStatus", "getMap", "search", "getTrail",
  "getBounty", "copyTarget", "getView", "saveView", "testViewer", "getAppearance", "saveAppearance", "resetAppearance"];

/**
 * Mounts the real Ledger module into an open shadow root the way the shell does: the body markup in the root, the
 * page-wide key field script (page.Build) in the document, then function (root, api) { module JS }, then onShow when
 * shown. `api` maps each binding (without the "ledger." prefix) to a handler; every call is recorded in `calls` as
 * [name, ...args]. opts: { dark, hidden }.
 */
export async function boot(api = {}, opts = {}) {
  const doc = new El(null, "#document");
  doc.ownerDocument = doc; doc.documentElement = new El(doc, "html"); doc.body = new El(doc, "body");
  doc.documentElement.append(doc.body);
  const host = new El(doc, "div"); host.id = "mount-ledger"; host.className = "mount";
  doc.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  parse(doc, fs.readFileSync(rel("index.html"), "utf8"), root);
  doc.hidden = false;
  doc.getElementById = (id) => doc.body.getElementById(id);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.createElement = (t) => new El(doc, t);
  doc.createElementNS = (_ns, t) => new El(doc, t);
  doc.createTextNode = (t) => ({ textContent: t });
  const T = timers(), calls = [], errors = [], frames = [];
  const win = {
    document: doc, console, Date, Math, JSON, Promise, Map, Set, Intl, Number, String, Array, Object, Error, RegExp, isFinite, parseInt, parseFloat,
    setTimeout: T.setTimeout, clearTimeout: T.clearTimeout, setInterval: T.setInterval, clearInterval: T.clearInterval,
    requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
    matchMedia: () => ({ matches: !!opts.dark, addEventListener() {} }), devicePixelRatio: 1,
    Image: class { set src(v) { this._src = v; } },
    listeners: {},
    addEventListener(t, f) { (win.listeners[t] ||= []).push(f); },
    removeEventListener(t, f) { win.listeners[t] = (win.listeners[t] || []).filter((x) => x !== f); },
  };
  win.window = win; win.globalThis = win; doc.defaultView = win;
  doc.addEventListener = El.prototype.addEventListener.bind(doc); doc.listeners = {};
  doc.dispatchEvent = El.prototype.dispatchEvent.bind(doc);
  doc.parentNode = null;
  const ctx = vm.createContext(win);
  for (const n of BINDINGS) {
    win["ledger." + n] = async (...a) => {
      calls.push([n, ...a]);
      if (!(n in api)) throw new Error("test did not provide " + n);
      return typeof api[n] === "function" ? api[n](...a) : api[n];
    };
  }
  // The shell's api object (shell/web/shell.js makeApi), with a switch for shown.
  let shown = !opts.hidden;
  const handlers = Object.create(null), inbox = Object.create(null), onShow = [], onHide = [];
  const ns = (win.__apps = { ledger: {} }).ledger;
  const modApi = Object.freeze({
    id: "ledger", ns,
    $: (id) => root.getElementById(id),
    call(name, ...args) {
      const fn = win["ledger." + name];
      if (typeof fn !== "function") return Promise.reject(new Error("no binding ledger." + name));
      try { return Promise.resolve(fn(...args)); } catch (e) { return Promise.reject(e); }
    },
    on(ch, fn) { (handlers[ch] ||= []).push(fn); if (ch in inbox) { const v = inbox[ch]; delete inbox[ch]; fn(v); } },
    onShow(fn) { onShow.push(fn); },
    onHide(fn) { onHide.push(fn); },
    shown: () => shown,
  });
  // Errors in async handlers must fail the test, not vanish.
  process.on("unhandledRejection", (e) => errors.push(e));
  vm.runInContext(fs.readFileSync(rel("../../internal/ui/page/keyfield.js"), "utf8"), ctx, { filename: "keyfield.js" });
  const mount = vm.runInContext("(function (root, api) {\n\"use strict\";\n" + moduleJS() + "\n})", ctx, { filename: "ledger-module.js" });
  mount.call(undefined, root, modApi);
  if (shown) onShow.slice().forEach((f) => f());
  const page = {
    doc, win, root, host, ns, calls, errors, T, frames,
    $: (id) => { const e = root.getElementById(id); if (!e) throw new Error("no #" + id); return e; },
    /** Let every pending promise settle (the page chains several awaits). */
    async settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); if (errors.length) throw errors[0]; },
    frame() { const f = frames.splice(0); f.forEach((g) => g(Date.now())); },
    called: (n) => calls.filter((c) => c[0] === n),
    key(k, o = {}) { const e = new Event("keydown", { key: k, target: doc.body, ctrlKey: false, metaKey: false, altKey: false, ...o }); (win.listeners.keydown || []).forEach((f) => f(e)); return e; },
    /** What the shell's push delivers: a handler gets it now, else it waits (latest only). */
    push(ch, v) { if (handlers[ch] && handlers[ch].length) handlers[ch].slice().forEach((f) => f(v)); else inbox[ch] = v; },
    update(u) { page.push("update", u); },
    hide() { if (!shown) return; shown = false; host.style.display = "none"; onHide.slice().forEach((f) => f()); },
    show() { if (shown) return; shown = true; host.style.display = "block"; onShow.slice().forEach((f) => f()); },
    type(id, text) { const e = page.$(id); e.value = text; e.dispatchEvent(new Event("input")); },
    change(id, v) { const e = page.$(id); if (v !== undefined) e.value = v; e.dispatchEvent(new Event("change")); },
    pointer(type, x, y, extra = {}) { page.$("radar").dispatchEvent(new Event(type, { clientX: x, clientY: y, ...extra })); },
    rows: () => page.$("list").children,
  };
  return page;
}

/**
 * Boots a whole shell page that Go built (shell.Shell.Page with the real Ledger module): the shell's markup and
 * templates in the document, then every <script> run one by one like the browser does. `api` maps full binding names
 * ("shell.state", "ledger.getView") to handlers; calls are recorded with the full name.
 */
export async function bootShell({ html, api = {} }) {
  const bodyHTML = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>"));
  const scripts = [];
  const markup = bodyHTML.replace(/<script[^>]*>([\s\S]*?)<\/script>/g, (_, js) => { scripts.push(js); return ""; });
  const doc = new El(null, "#document");
  doc.ownerDocument = doc; doc.documentElement = new El(doc, "html"); doc.body = new El(doc, "body");
  doc.documentElement.append(doc.body);
  parse(doc, markup, doc.body);
  doc.hidden = false;
  doc.getElementById = (id) => doc.body.getElementById(id);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.createElement = (t) => new El(doc, t);
  doc.createElementNS = (_ns, t) => new El(doc, t);
  doc.addEventListener = El.prototype.addEventListener.bind(doc); doc.listeners = {};
  doc.dispatchEvent = El.prototype.dispatchEvent.bind(doc);
  doc.parentNode = null;
  const T = timers(), calls = [], errors = [], frames = [], logged = [];
  const win = {
    document: doc, Date, Math, JSON, Promise, Map, Set, Intl, Number, String, Array, Object, Error, RegExp, Symbol, isFinite, parseInt, parseFloat,
    console: { error: (...a) => logged.push(a.join(" ")), log() {}, warn: (...a) => logged.push(a.join(" ")) },
    setTimeout: T.setTimeout, clearTimeout: T.clearTimeout, setInterval: T.setInterval, clearInterval: T.clearInterval,
    requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
    matchMedia: () => ({ matches: false, addEventListener() {} }), devicePixelRatio: 1,
    Image: class { set src(v) { this._src = v; } },
    listeners: {},
    addEventListener(t, f) { (win.listeners[t] ||= []).push(f); },
    removeEventListener(t, f) { win.listeners[t] = (win.listeners[t] || []).filter((x) => x !== f); },
  };
  win.window = win; win.globalThis = win; doc.defaultView = win;
  for (const [n, h] of Object.entries(api)) {
    win[n] = async (...a) => {
      calls.push([n, ...a]);
      return typeof h === "function" ? h(...a) : structuredClone(h);
    };
  }
  const ctx = vm.createContext(win);
  const scriptErrors = [];
  scripts.forEach((js, i) => { try { vm.runInContext(js, ctx, { filename: "script" + i + ".js" }); } catch (e) { scriptErrors.push(String(e)); } });
  process.on("unhandledRejection", (e) => errors.push(e));
  const page = {
    doc, win, calls, errors, logged, scriptErrors, T, frames,
    async settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); if (errors.length) throw errors[0]; },
    /** Run the pending animation frames, then the idle work queued from them (the shell mounts the other apps there). */
    idle() { const f = frames.splice(0); f.forEach((g) => g(0)); T.tick(0); },
    /** Run JavaScript the way Go's Eval does. */
    eval(js) { vm.runInContext(js, ctx, { filename: "eval.js" }); },
    called: (n) => calls.filter((c) => c[0] === n),
    tile: (id) => doc.getElementById("tile-" + id),
    host: (id) => doc.getElementById("mount-" + id),
    root: (id) => page.host(id).shadowRoot,
    in: (id, el) => { const r = page.root(id); const e = r && r.getElementById(el); if (!e) throw new Error("no #" + el + " in " + id); return e; },
    shown: (id) => page.host(id).style.display === "block",
    selected: () => doc.getElementById("bar").children.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.getAttribute("data-app")),
    key(k, o = {}, target = doc.body) { const e = new Event("keydown", { key: k, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...o }); target.dispatchEvent(e); (win.listeners.keydown || []).forEach((f) => f(e)); return e; },
  };
  await page.settle();
  return page;
}
