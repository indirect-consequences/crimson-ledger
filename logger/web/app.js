// Crimson Scout's page as a shell module: this is the body of function (root, api) (docs/plans/merge-apps.md
// section 10). The DOM is reached only through api.$ (the shadow root) and Go only through api.call ("scout.<name>").
// The status poll never stops: Scout keeps uploading while another app is shown, and its page stays current.
const POLL_MS = 1000;
const LABELS = { idle: "Idle", connecting: "Connecting", watching: "Watching", uploading: "Uploading", paused: "Paused", error: "Problem" };
const EXTRA = ["logs_dir", "upload_interval_ms"];
const $ = api.$;
let key = null;
let running = false;

function say(text, good) {
  const m = $("msg");
  m.textContent = text || "";
  m.className = text ? (good ? "good" : "bad") : "";
}

function ago(ms) {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? s + " s ago" : Math.round(s / 60) + " min ago";
}

function render(st) {
  running = st.running;
  $("state").textContent = LABELS[st.state] || st.state;
  $("dot").className = "dot " + st.state;
  $("reason").textContent = st.reason ? " — " + st.reason : "";
  $("toggle").textContent = running ? "Stop" : "Start";
  $("c-lines").textContent = st.lines;
  $("c-contacts").textContent = st.contacts;
  $("c-sent").textContent = st.pingsSent;
  $("c-queued").textContent = st.queued + (st.dropped ? " (" + st.dropped + " dropped)" : "");
  $("c-last").textContent = ago(st.lastSuccess);
  const ul = $("activity");
  ul.textContent = "";
  for (const line of st.activity.slice().reverse()) {
    const li = root.ownerDocument.createElement("li");
    li.textContent = line;
    ul.append(li);
  }
}

async function poll() {
  try { render(await api.call("getStatus")); } catch (e) { /* the window is closing; try again next time */ }
}

// One poll at a time, the next one a second after the last ended; never paused (also while hidden).
async function loop() {
  await poll();
  setTimeout(loop, POLL_MS);
}

function form() {
  const extra = {};
  for (const k of EXTRA) extra[k] = $(k).value;
  return { serverUrl: $("serverUrl").value, caFile: $("caFile").value, ruleset: $("ruleset").value, extra, apiKey: key ? key.newKey() : null };
}

async function save() {
  const r = await api.call("saveSettings", form());
  say(r.ok ? "Saved." : r.message, r.ok);
  return r.ok;
}

async function load() {
  const v = await api.call("loadSettings");
  $("serverUrl").value = v.serverUrl;
  $("caFile").value = v.caFile;
  $("ruleset").value = v.ruleset;
  for (const k of EXTRA) $(k).value = v.extra[k] || "";
  $("file").textContent = "Saved in " + v.file;
  key = window.__app.keyfield.mount("keyHost", { hasKey: v.hasKey, mask: v.keyMask, reveal: () => api.call("revealKey") }, { $: $ });
  if (!$("logs_dir").value) $("logs_dir").value = await api.call("defaultLogsDir");
}

async function toggle() {
  if (running) { await api.call("stop"); return poll(); }
  if (!(await save())) return;
  const r = await api.call("start");
  if (!r.ok) say(r.message, false);
  return poll();
}

$("toggle").addEventListener("click", toggle);
$("save").addEventListener("click", save);
$("test").addEventListener("click", async () => {
  if (!(await save())) return;
  say("Checking...", true);
  const r = await api.call("testConnection");
  say(r.ok ? "Connected." : r.message, r.ok);
});
$("pick").addEventListener("click", async () => {
  const p = await api.call("pickFolder");
  if (p) $("logs_dir").value = p;
});
// Generate key: the first click asks for confirmation (it revokes the current key), the second one does it.
let genArmed = null;
$("genkey").addEventListener("click", async () => {
  const b = $("genkey");
  if (!genArmed) {
    b.textContent = "Click again: this revokes your current key";
    genArmed = setTimeout(() => { genArmed = null; b.textContent = "Generate key"; }, 5000);
    return;
  }
  clearTimeout(genArmed); genArmed = null; b.textContent = "Generate key";
  if (!(await save())) return;
  say("Generating...", true);
  const r = await api.call("generateKey");
  say(r.ok ? r.message : r.message, r.ok);
  if (r.ok) await load();
});
load().catch(() => say("Could not load the settings.", false)).then(loop);
