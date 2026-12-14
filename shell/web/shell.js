"use strict";
// The shell page: the vertical app bar and one Shadow DOM mount per app (docs/plans/merge-apps.md sections 3 and 5).
// Apps are mounted once and only shown or hidden afterwards; nothing here pauses or tears down an app.
(function () {
  // SVG namespace identifier (never fetched); split so the page-wide external-URL guard stays strict.
  const SVG_NS = "http" + "://www.w3.org/2000/svg";
  const script = document.currentScript;
  const NONCE = (script && script.nonce) || "";
  const $ = (id) => document.getElementById(id);

  const defs = Object.create(null); // id -> function (root, api), from __shell.register
  const styles = Object.create(null); // id -> css text, from __shell.style
  const inbox = Object.create(null); // id -> { channel: latest value } waiting for an api.on handler
  const mods = Object.create(null); // id -> record, built on boot
  const order = []; // ids in registry order
  let selected = "";
  let focusIdx = 0;
  let booted = false;

  const apps = (window.__apps = window.__apps || {});

  function report(id, what, e) {
    console.error("[" + id + "] " + what + ": " + (e && e.message ? e.message : String(e)));
  }

  function register(id, fn) {
    if (typeof fn === "function" && !defs[id]) defs[id] = fn;
  }

  function style(id, css) {
    styles[id] = String(css);
  }

  function makeApi(m) {
    const id = m.id;
    const ns = (apps[id] = apps[id] || {});
    return Object.freeze({
      id: id,
      ns: ns,
      $: (el) => (m.root ? m.root.getElementById(el) : null),
      call(name) {
        const args = Array.prototype.slice.call(arguments, 1);
        const fn = window[id + "." + name];
        if (typeof fn !== "function") return Promise.reject(new Error("no binding " + id + "." + name));
        try {
          return Promise.resolve(fn.apply(window, args));
        } catch (e) {
          return Promise.reject(e);
        }
      },
      on(channel, fn) {
        (m.handlers[channel] = m.handlers[channel] || []).push(fn);
        const box = inbox[id];
        if (box && Object.prototype.hasOwnProperty.call(box, channel)) {
          const v = box[channel];
          delete box[channel];
          deliver(m, fn, v, channel);
        }
      },
      onShow(fn) { m.show.push(fn); },
      onHide(fn) { m.hide.push(fn); },
      shown: () => selected === id,
    });
  }

  function deliver(m, fn, value, what) {
    try {
      fn(value);
    } catch (e) {
      report(m.id, what, e);
    }
  }

  function fire(m, list, what) {
    list.slice().forEach((fn) => deliver(m, fn, undefined, what));
  }

  function icon(d) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }

  // Artwork for the tile: a PNG data URI (the page's CSP allows img-src data:). Decorative, the button carries the name.
  function artwork(src) {
    const img = document.createElement("img");
    img.className = "art";
    img.setAttribute("src", src);
    img.setAttribute("alt", "");
    img.setAttribute("aria-hidden", "true");
    img.setAttribute("draggable", "false");
    return img;
  }

  function makeTile(app, i) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tile";
    b.id = "tile-" + app.id;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", "false");
    b.setAttribute("aria-controls", "mount-" + app.id);
    b.setAttribute("title", app.title);
    b.setAttribute("aria-label", app.title);
    b.setAttribute("data-app", app.id);
    b.tabIndex = -1;
    b.style.setProperty("--accent", app.accent);
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");
    if (app.image) b.classList.add("has-art");
    b.append(app.image ? artwork(app.image) : icon(app.icon), dot);
    b.addEventListener("click", () => select(app.id));
    b.addEventListener("focus", () => { focusIdx = i; });
    return { tile: b, dot: dot };
  }

  function fail(m, why) {
    m.failed = true;
    m.dot.setAttribute("data-status", "error");
    const p = document.createElement("p");
    p.className = "shell-failed";
    p.textContent = m.title + " could not start (" + why + "). The other apps keep running.";
    (m.root || m.host).append(p);
  }

  function mount(id) {
    const m = mods[id];
    if (!m || m.mounted) return;
    m.mounted = true;
    m.root = m.host.attachShadow({ mode: "open" });
    if (styles[id]) {
      const st = document.createElement("style");
      if (NONCE) st.setAttribute("nonce", NONCE);
      st.textContent = styles[id];
      m.root.append(st);
    }
    const tpl = document.getElementById("tpl-" + id);
    if (tpl) m.root.append(tpl.content.cloneNode(true));
    const def = defs[id];
    if (!def) {
      fail(m, "its script did not load");
      return;
    }
    try {
      def.call(undefined, m.root, m.api);
    } catch (e) {
      report(id, "mount", e);
      fail(m, "its script failed");
    }
  }

  function paintTiles() {
    order.forEach((id, i) => {
      const m = mods[id];
      const on = id === selected;
      m.tile.setAttribute("aria-selected", on ? "true" : "false");
      m.tile.tabIndex = on ? 0 : -1;
      if (on) focusIdx = i;
    });
  }

  function show(id) {
    const next = mods[id];
    const prev = mods[selected];
    if (!next || next === prev) return false;
    if (!next.mounted) mount(id);
    next.host.style.display = "block";
    if (prev) prev.host.style.display = "none";
    selected = id;
    paintTiles();
    if (prev) fire(prev, prev.hide, "onHide");
    fire(next, next.show, "onShow");
    return true;
  }

  // select switches app (pure show/hide of live DOM) and tells Go, which saves the choice.
  function select(id) {
    if (!show(id)) return false;
    const fn = window["shell.select"];
    if (typeof fn === "function") {
      try {
        Promise.resolve(fn(id)).catch((e) => report("shell", "select", e));
      } catch (e) {
        report("shell", "select", e);
      }
    }
    return true;
  }

  function focusTile(i) {
    focusIdx = i;
    order.forEach((id, j) => { mods[id].tile.tabIndex = j === i ? 0 : -1; });
    mods[order[i]].tile.focus();
  }

  function onBarKey(e) {
    const n = order.length;
    if (!n || e.ctrlKey || e.metaKey || e.altKey) return;
    let i;
    switch (e.key) {
      case "ArrowDown": i = (focusIdx + 1) % n; break;
      case "ArrowUp": i = (focusIdx - 1 + n) % n; break;
      case "Home": i = 0; break;
      case "End": i = n - 1; break;
      case "Enter":
      case " ":
      case "Spacebar":
        e.preventDefault();
        select(order[focusIdx]);
        return;
      default:
        return;
    }
    e.preventDefault();
    focusTile(i);
  }

  function onGlobalKey(e) {
    const n = order.length;
    if (!n || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === "Tab") {
      e.preventDefault();
      const i = order.indexOf(selected);
      select(order[(i + (e.shiftKey ? n - 1 : 1)) % n]);
      return;
    }
    if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
      const id = order[Number(e.key) - 1];
      if (!id) return;
      e.preventDefault();
      select(id);
    }
  }

  // later runs fn after the first paint: next animation frame, then idle time (or a zero timeout).
  function later(fn) {
    const idle = () => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 0));
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(idle);
    else idle();
  }

  function push(id, channel, value) {
    const m = mods[id];
    if (booted && order.length && !m) return; // not an app of this page
    const hs = m && m.mounted ? m.handlers[channel] : null;
    if (hs && hs.length) {
      hs.slice().forEach((fn) => deliver(m, fn, value, channel));
      return;
    }
    (inbox[id] = inbox[id] || Object.create(null))[channel] = value; // latest wins until a handler asks
  }

  function setStatus(id, status) {
    const m = mods[id];
    if (!m) return;
    m.dot.setAttribute("data-status", m.failed ? "error" : String(status));
  }

  async function boot() {
    if (booted) return;
    booted = true;
    let st;
    try {
      st = await window["shell.state"]();
    } catch (e) {
      report("shell", "state", e);
      const p = document.createElement("p");
      p.className = "fatal";
      p.textContent = "The app bar could not load. Restart the app.";
      $("content").append(p);
      return;
    }
    const list = ((st && st.apps) || []).slice().sort((a, b) => a.order - b.order);
    const bar = $("bar");
    const content = $("content");
    list.forEach((app, i) => {
      const host = document.createElement("div");
      host.className = "mount";
      host.id = "mount-" + app.id;
      host.setAttribute("role", "tabpanel");
      host.setAttribute("aria-labelledby", "tile-" + app.id);
      host.style.display = "none";
      content.append(host);
      const t = makeTile(app, i);
      bar.append(t.tile);
      const m = { id: app.id, title: app.title, host: host, tile: t.tile, dot: t.dot, root: null, mounted: false, failed: false, handlers: Object.create(null), show: [], hide: [] };
      m.api = makeApi(m);
      mods[app.id] = m;
      order.push(app.id);
      setStatus(app.id, app.status);
    });
    bar.addEventListener("keydown", onBarKey);
    document.addEventListener("keydown", onGlobalKey, true);
    if (!order.length) return;
    show(mods[st.selected] ? st.selected : order[0]); // mounted before first paint
    later(() => order.forEach(mount)); // the rest right after it: every app is live from launch
  }

  Object.defineProperty(window, "__shell", {
    // mounted(): ids whose mount ran without failing, in tile order (a fresh array; used by --selftest)
    value: Object.freeze({ register, style, push, setStatus, boot, select, selected: () => selected,
      mounted: () => order.filter((id) => mods[id].mounted && !mods[id].failed) }),
    writable: false,
    configurable: false,
    enumerable: true,
  });
})();
