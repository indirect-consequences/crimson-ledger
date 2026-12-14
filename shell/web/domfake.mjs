// A small DOM for the shell page tests (no dependencies), in the style of viewer/web/domfake.mjs, plus what the shell
// needs: <template> content, cloneNode, attachShadow (open roots with getElementById), style.setProperty and
// separate <script> elements run one by one (a syntax error in one must not stop the others).
import fs from "node:fs";
import vm from "node:vm";

const VOID = new Set(["input", "br", "img", "hr", "meta"]);
const rel = (p) => new URL(p, import.meta.url);

export class Event {
  constructor(type, init = {}) { this.type = type; this.defaultPrevented = false; this.bubbles = true; Object.assign(this, init); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

function makeStyle() {
  const props = {};
  return {
    setProperty(k, v) { props[k] = String(v); },
    getPropertyValue(k) { return props[k] || ""; },
    removeProperty(k) { delete props[k]; },
  };
}

export class El {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {};
    this.listeners = {}; this._text = ""; this._value = ""; this.dataset = {}; this.style = makeStyle(); this.hidden = false; this.className = "";
    this.tabIndex = -1; this.shadowRoot = null;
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
  set id(v) { this.attrs.id = String(v); }
  get type() { return this.attrs.type || (this.tagName === "INPUT" ? "text" : ""); }
  set type(v) { this.attrs.type = v; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = String(v); }
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "hidden") this.hidden = true; if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  hasAttribute(k) { return this.attrs[k] !== undefined; }
  removeAttribute(k) { delete this.attrs[k]; if (k === "hidden") this.hidden = false; if (k.startsWith("data-")) delete this.dataset[k.slice(5)]; }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") { this._text += n; continue; }
      if (n.tagName === "#FRAGMENT") { const kids = [...n.children]; n.children = []; this._text += n._text; n._text = ""; kids.forEach((k) => { k.parentNode = null; this.append(k); }); continue; }
      if (n.parentNode) n.remove();
      n.parentNode = this; this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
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
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  dispatchEvent(e) {
    e.target = e.target || this;
    const up = (n) => n.parentNode || n.host || (n === this.ownerDocument.documentElement ? this.ownerDocument : null);
    for (let n = this; n && !e.stopped; n = e.bubbles ? up(n) : null) {
      e.currentTarget = n;
      for (const f of [...((n.listeners || {})[e.type] || [])]) f.call(n, e);
    }
    return !e.defaultPrevented;
  }
  click() { if (this.disabled) return; this.dispatchEvent(new Event("click")); }
  focus() { this.ownerDocument.activeElement = this; this.dispatchEvent(new Event("focus", { bubbles: false })); }
  /** Children only: like the real DOM, a lookup never enters a shadow root. */
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    const p = sel.trim();
    const match = (e) => (p.startsWith(".") ? e.classList.contains(p.slice(1)) : p.startsWith("#") ? e.id === p.slice(1) : p.startsWith("[") ? e.attrs[p.slice(1, -1)] !== undefined : e.tagName === p.toUpperCase());
    return this.all().filter(match);
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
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
    tick(ms = 0) {
      const end = now + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [i, t] = due; now = t.at; q.delete(i); t.f();
      }
      now = end;
    },
  };
}

export const FIXTURE = fs.readFileSync(rel("testdata/page.html"), "utf8");

export const APPS = [
  { id: "scout", title: "Crimson Scout", accent: "#c2410c", icon: "M4 4h16v16H4z", order: 0, status: "ok" },
  { id: "ledger", title: "Crimson Ledger", accent: "#b91c1c", icon: "M4 4h16v16H4z", order: 1, status: "warn" },
];

/**
 * Boots a whole shell page (default: the fixture Go built from the fake modules). `state` is what shell.state returns;
 * `api` maps binding names ("scout.ping") to handlers. Every binding call is recorded in `calls`.
 */
export async function boot({ state = { apps: APPS, selected: "scout" }, api = {}, html = FIXTURE } = {}) {
  const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>"));
  const scripts = [];
  const markup = body.replace(/<script[^>]*>([\s\S]*?)<\/script>/g, (_, js) => { scripts.push(js); return ""; });
  const doc = new El(null, "#document");
  doc.ownerDocument = doc; doc.documentElement = new El(doc, "html"); doc.body = new El(doc, "body");
  doc.documentElement.append(doc.body);
  parse(doc, markup, doc.body);
  doc.getElementById = (id) => doc.body.getElementById(id);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.createElement = (t) => new El(doc, t);
  doc.createElementNS = (ns, t) => { const e = new El(doc, t); e.ns = ns; return e; };
  doc.addEventListener = El.prototype.addEventListener.bind(doc); doc.listeners = {};
  doc.dispatchEvent = El.prototype.dispatchEvent.bind(doc);
  doc.parentNode = null;
  const T = timers(), calls = [], errors = [], frames = [], logged = [];
  const win = {
    document: doc, Date, Math, JSON, Promise, Map, Set, Number, String, Array, Object, Error, RegExp, Symbol,
    console: { error: (...a) => logged.push(a.join(" ")), log() {}, warn: (...a) => logged.push(a.join(" ")) },
    setTimeout: T.setTimeout, clearTimeout: T.clearTimeout,
    requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
    listeners: {}, // window events (the shared key field listens for blur)
  };
  win.addEventListener = El.prototype.addEventListener.bind(win);
  win.removeEventListener = El.prototype.removeEventListener.bind(win);
  win.window = win; doc.defaultView = win;
  const record = (n, h) => async (...a) => {
    calls.push([n, ...a]);
    if (h === undefined) throw new Error("test did not provide " + n);
    return typeof h === "function" ? h(...a) : h;
  };
  const all = { "shell.state": () => structuredClone(state), "shell.select": true, "scout.ping": (s) => "pong:scout:" + s, "ledger.ping": (s) => "pong:ledger:" + s, ...api };
  for (const [n, h] of Object.entries(all)) win[n] = record(n, h);
  const ctx = vm.createContext(win);
  const scriptErrors = [];
  scripts.forEach((s, i) => { try { vm.runInContext(s, ctx, { filename: "script" + i + ".js" }); } catch (e) { scriptErrors.push(e); } });
  process.on("unhandledRejection", (e) => errors.push(e));
  const page = {
    doc, win, calls, errors, logged, scriptErrors, T,
    $: (id) => { const e = doc.getElementById(id); if (!e) throw new Error("no #" + id); return e; },
    async settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); if (errors.length) throw errors[0]; },
    /** Run the pending animation frame(s), then the idle work queued from them. */
    idle() { const f = frames.splice(0); f.forEach((g) => g(0)); T.tick(0); },
    called: (n) => calls.filter((c) => c[0] === n),
    tiles: () => page.$("bar").children,
    tile: (id) => page.$("tile-" + id),
    host: (id) => page.$("mount-" + id),
    root: (id) => page.host(id).shadowRoot,
    in: (id, el) => { const r = page.root(id); const e = r && r.getElementById(el); if (!e) throw new Error("no #" + el + " in " + id); return e; },
    shown: (id) => page.host(id).style.display === "block",
    selected: () => page.tiles().filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.getAttribute("data-app")),
    key(k, o = {}, target = doc.body) { const e = new Event("keydown", { key: k, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...o }); target.dispatchEvent(e); return e; },
  };
  await page.settle();
  return page;
}
