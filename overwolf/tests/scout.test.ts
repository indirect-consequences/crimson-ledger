import { describe, expect, it } from "vitest";
import { Batcher } from "../src/core/batcher";
import { ApiError, NetworkError } from "../src/net/errors";
import { IdbOutboxStore, MemoryOutboxStore, Outbox } from "../src/scout/outbox";
import { ACTIVITY_MAX, BACKOFF_MAX_MS, KeyRejectedError, ScoutPipeline, type Uploader } from "../src/scout/pipeline";
import { LogTail } from "../src/scout/tail";
import { newestLogName, joinPath } from "../src/scout/logfiles";
import { advLine, MAP_DUN, SWING } from "./fixtures";
import { FakeIo, T0, fakeClock, seqBytes } from "./helpers";
import "fake-indexeddb/auto";

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);

describe("Outbox", () => {
  it("is FIFO and survives a restart, continuing the sequence", async () => {
    const store = new MemoryOutboxStore();
    const q = await Outbox.open(store);
    await q.push(bytes(10, 1)); await q.push(bytes(10, 2));
    const again = await Outbox.open(store);
    expect(again.length).toBe(2);
    expect((await again.peek())?.[0]).toBe(1);
    await again.pop();
    await again.push(bytes(10, 3));
    expect([...store.data.keys()]).toEqual([2, 3]);
  });
  it("drops the oldest over the bound but always keeps the newest, even if oversized", async () => {
    const q = await Outbox.open(new MemoryOutboxStore(), 100);
    await q.push(bytes(60, 1)); await q.push(bytes(60, 2));
    expect(q.length).toBe(1); expect(q.dropped).toBe(1);
    await q.push(bytes(500, 3));
    expect(q.length).toBe(1); expect(q.size).toBe(500);
  });
  it("removes empty or missing entries on peek", async () => {
    const store = new MemoryOutboxStore();
    const q = await Outbox.open(store);
    await q.push(bytes(5)); await q.push(bytes(5, 9));
    store.data.set(1, new Uint8Array());
    expect((await q.peek())?.[0]).toBe(9);
    await q.pop(); expect(await q.peek()).toBeUndefined();
  });
  it("IndexedDB store round-trips", async () => {
    const store = new IdbOutboxStore("t1");
    const q = await Outbox.open(store);
    await q.push(bytes(7, 4));
    const q2 = await Outbox.open(store);
    expect(q2.length).toBe(1); expect(q2.size).toBe(7);
    expect((await q2.peek())?.[0]).toBe(4);
    await q2.pop(); expect(await store.list()).toEqual([]);
  });
});

function setup(upload: Uploader["postRaw"], opts: { catchUpAt?: number } = {}) {
  const clock = fakeClock();
  const store = new MemoryOutboxStore();
  return (async () => {
    const outbox = await Outbox.open(store);
    const batcher = new Batcher({ source: "me", ruleset: "auto", randomBytes: seqBytes() });
    const pipeline = new ScoutPipeline({ batcher, outbox, uploader: { postRaw: upload }, now: clock.now, catchUpUntilMs: opts.catchUpAt });
    return { clock, store, outbox, pipeline };
  })();
}
const OK = { accepted: true, duplicate: false, contacts: 1, fixes: 1, kills: 0 };
const feedOne = (p: ScoutPipeline, name = "A") => {
  p.feedLine(MAP_DUN);
  p.feedLine(advLine({ src: "Player-1-0000AAAA", srcName: `${name}-Realm-PvP-US`, srcFlags: "0x548", x: -5000, y: 0, mapId: 1426, ts: "11/10/2026 15:11:47.000-6" }));
};

describe("ScoutPipeline", () => {
  it("parses, batches, queues and uploads; counters move", async () => {
    const sent: string[] = [];
    const { pipeline } = await setup(async (b) => { sent.push(new TextDecoder().decode(b)); return OK; });
    feedOne(pipeline);
    await pipeline.tick();
    const st = pipeline.status(true);
    expect(st).toMatchObject({ state: "uploading", lines: 2, contacts: 1, pingsSent: 1, queued: 0 });
    expect(JSON.parse(sent[0] as string).contacts[0].name).toBe("A Realm PvP US");
  });
  it("counts bad lines as nothing and does not throw", async () => {
    const { pipeline } = await setup(async () => OK);
    expect(() => pipeline.feedLine("garbage")).not.toThrow();
  });
  it("a retryable failure keeps the ping, backs off 1s,2s,... to 60 s, and retries with the SAME batch id", async () => {
    const bodies: string[] = [];
    let fail = true;
    const { pipeline, clock, outbox } = await setup(async (b) => { bodies.push(new TextDecoder().decode(b)); if (fail) throw new NetworkError("down"); return OK; });
    feedOne(pipeline);
    await pipeline.tick();
    expect(pipeline.status(true)).toMatchObject({ state: "error", reason: "Can't reach the server. Will keep trying.", queued: 1 });
    await pipeline.tick(); expect(bodies).toHaveLength(1);                   // inside the 1 s backoff: no attempt
    clock.advance(1001); await pipeline.tick(); expect(bodies).toHaveLength(2);
    clock.advance(1500); await pipeline.tick(); expect(bodies).toHaveLength(2);        // 2 s backoff now
    fail = false; clock.advance(600); await pipeline.tick();
    expect(bodies).toHaveLength(3); expect(outbox.length).toBe(0);
    expect(new Set(bodies.map((b) => JSON.parse(b).batchId)).size).toBe(1);
  });
  it("backoff is capped at 60 s", async () => {
    const { pipeline, clock } = await setup(async () => { throw new NetworkError("down"); });
    feedOne(pipeline); await pipeline.tick();
    for (let i = 0; i < 12; i++) { clock.advance(BACKOFF_MAX_MS + 1); await pipeline.tick(); }
    expect(pipeline.status(true).activity.at(-1)).toMatch(/^\d\d:\d\d:\d\d {2}Can't reach the server\. Will keep trying\.$/);
  });
  it("401/403 stops with KeyRejectedError and keeps the ping", async () => {
    const { pipeline, outbox } = await setup(async () => { throw new ApiError(401, "unauthorized", "", ""); });
    feedOne(pipeline);
    await expect(pipeline.tick()).rejects.toBeInstanceOf(KeyRejectedError);
    expect(pipeline.status(false)).toMatchObject({ state: "error", reason: "API key rejected. Check the key and press Start." });
    expect(pipeline.status(false).activity.at(-1)).toMatch(/ {2}API key rejected$/);
    expect(outbox.length).toBe(1);
  });
  it("a permanent API error drops the ping and shows the code and the server's reason", async () => {
    const { pipeline, outbox } = await setup(async () => { throw new ApiError(400, "bad_ping", "details here", "r"); });
    feedOne(pipeline); await pipeline.tick();
    expect(outbox.length).toBe(0);
    expect(pipeline.status(true).activity.at(-1)).toMatch(/ {2}The server refused a batch \(bad_ping: details here\)\.$/);
  });
  it("an invalid ping is skipped without content and never queued", async () => {
    const { pipeline, outbox } = await setup(async () => OK);
    pipeline.feedLine(MAP_DUN);
    pipeline.feedLine(advLine({ src: "Player-1-0000AAAA", srcName: "A\u200b-Realm-PvP-US", srcFlags: "0x548", x: -5000, y: 0, mapId: 1426, ts: "11/10/2026 15:11:47.000-6" }));
    await pipeline.tick();
    expect(outbox.length).toBe(0);
    expect(pipeline.status(true).activity.at(-1)).toMatch(/ {2}A batch was not valid and was skipped\.$/);
  });
  it("activity is bounded and the key never appears", async () => {
    const { pipeline } = await setup(async () => OK);
    for (let i = 0; i < ACTIVITY_MAX + 20; i++) pipeline.log(`line ${i} clk_i_k3f9a2x1_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789`);
    const a = pipeline.status(true).activity;
    expect(a).toHaveLength(ACTIVITY_MAX);
    expect(a.join("\n")).not.toContain("AbCdEf");
  });
  it("catch-up: old lines only update zone/map context, then live lines count", async () => {
    const { pipeline, clock } = await setup(async () => OK, { catchUpAt: Date.UTC(2026, 10, 10, 21, 30, 0) }); // app started 21:30 UTC
    void clock;
    const pipeline2 = pipeline;
    pipeline2.feedLine(MAP_DUN);                                           // old context: applied, counted
    pipeline2.feedLine(SWING);                                             // old combat: skipped entirely
    expect(pipeline2.status(true).lines).toBe(1);
    expect(pipeline2.isCatchingUp).toBe(true);
    pipeline2.endCatchUp();
    pipeline2.feedLine(SWING);
    expect(pipeline2.status(true).lines).toBe(2);
  });
  it("catch-up ends by itself at the first line near the start time", async () => {
    const clock = fakeClock(Date.UTC(2026, 10, 10, 21, 11, 47));
    const outbox = await Outbox.open(new MemoryOutboxStore());
    const p = new ScoutPipeline({ batcher: new Batcher({ source: "s", ruleset: "auto", randomBytes: seqBytes() }), outbox, uploader: { postRaw: async () => OK }, now: clock.now, catchUpUntilMs: clock.now() });
    p.feedLine(SWING);                                                     // 21:11:47.075 >= start - 2 s
    expect(p.isCatchingUp).toBe(false); expect(p.status(true).lines).toBe(1);
  });
  it("finalFlush ignores backoff and swallows errors", async () => {
    let n = 0;
    const { pipeline } = await setup(async () => { n++; throw new NetworkError("down"); });
    feedOne(pipeline); await pipeline.tick(); await pipeline.finalFlush();
    expect(n).toBe(2);
  });
  it("a second tick while one runs is ignored", async () => {
    let release!: () => void; let calls = 0;
    const { pipeline } = await setup(() => { calls++; return new Promise((res) => { release = () => res(OK); }); });
    feedOne(pipeline);
    const a = pipeline.tick(); await new Promise((r) => setTimeout(r, 0));
    await pipeline.tick();
    release(); await a;
    expect(calls).toBe(1);
  });
  it("status when stopped shows paused", async () => {
    const { pipeline } = await setup(async () => OK);
    expect(pipeline.status(false).state).toBe("paused");
  });
});

describe("log file selection", () => {
  it("picks the newest by the timestamp in the name, across year/month boundaries", () => {
    expect(newestLogName(["WoWCombatLog-110926_101010.txt", "WoWCombatLog-111026_090000.txt", "Other.txt", "WoWCombatLog-010127_000000.txt"])).toBe("WoWCombatLog-010127_000000.txt");
  });
  it("accepts the legacy name and ignores non-logs", () => {
    expect(newestLogName(["WoWCombatLog.txt"])).toBe("WoWCombatLog.txt");
    expect(newestLogName(["a.txt", "b.log"])).toBeUndefined();
  });
  it("joinPath", () => { expect(joinPath("C:\\a\\Logs\\", "x.txt")).toBe("C:\\a\\Logs\\x.txt"); });
});

describe("LogTail", () => {
  const DIR = "C:\\WoW\\Logs";
  const mk = (io: FakeIo, lines: Array<[string, boolean]>, status: string[]) => {
    let tick: (() => void) | undefined;
    const tail = new LogTail({ io, dir: DIR, onLine: (l, n) => lines.push([l, n]), onStatus: (m) => status.push(m), schedule: (fn) => { tick = fn; return () => { tick = undefined; }; } });
    return { tail, tick: () => tick?.() };
  };
  it("follows the newest file and delivers lines; the first file is not 'new'", async () => {
    const io = new FakeIo(); io.files.set(DIR, ["WoWCombatLog-111026_090000.txt"]);
    const lines: Array<[string, boolean]> = []; const status: string[] = [];
    const { tail } = mk(io, lines, status);
    await tail.start();
    const l = io.listeners.get("crimson-log-1");
    expect(l?.path).toBe(DIR + "\\WoWCombatLog-111026_090000.txt");
    l?.onLine("hello");
    expect(lines).toEqual([["hello", false]]);
    expect(status[0]).toMatch(/Following/);
  });
  it("switches to a rotated file, stops the old listener, and marks lines as new-file", async () => {
    const io = new FakeIo(); io.files.set(DIR, ["WoWCombatLog-111026_090000.txt"]);
    const lines: Array<[string, boolean]> = [];
    const { tail, tick } = mk(io, lines, []);
    await tail.start();
    io.files.set(DIR, ["WoWCombatLog-111026_090000.txt", "WoWCombatLog-111026_100000.txt"]);
    tick(); await new Promise((r) => setTimeout(r, 0));
    expect(io.stopped).toContain("crimson-log-1");
    io.listeners.get("crimson-log-2")?.onLine("fresh");
    expect(lines).toEqual([["fresh", true]]);
    expect(tail.file).toBe("WoWCombatLog-111026_100000.txt");
  });
  it("reports a missing folder and an empty folder without throwing", async () => {
    const io = new FakeIo(); const status: string[] = [];
    await mk(io, [], status).tail.start();
    expect(status[0]).toMatch(/Can't read/);
    io.files.set(DIR, []); const s2: string[] = [];
    await mk(io, [], s2).tail.start();
    expect(s2[0]).toMatch(/No combat log yet/);
  });
  it("stop() stops the listener and ignores late lines", async () => {
    const io = new FakeIo(); io.files.set(DIR, ["WoWCombatLog-111026_090000.txt"]);
    const lines: Array<[string, boolean]> = [];
    const { tail } = mk(io, lines, []);
    await tail.start();
    const l = io.listeners.get("crimson-log-1");
    tail.stop();
    l?.onLine("late");
    expect(lines).toEqual([]); expect(io.stopped).toContain("crimson-log-1");
  });
  it("a stream that ends is reported and re-attached on the next check", async () => {
    const io = new FakeIo(); io.files.set(DIR, ["WoWCombatLog-111026_090000.txt"]);
    const status: string[] = [];
    const { tail, tick } = mk(io, [], status);
    await tail.start();
    io.listeners.get("crimson-log-1")?.onEnd("terminated");
    expect(status.at(-1)).toMatch(/ended \(terminated\)/);
    tick(); await new Promise((r) => setTimeout(r, 0));
    expect(io.listeners.has("crimson-log-2")).toBe(true);
    void T0;
  });
});
