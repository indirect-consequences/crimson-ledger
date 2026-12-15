import { describe, expect, it } from "vitest";
import { FileKeyValue, type FilePort } from "../src/platform/file-kv";
import { MemoryKeyValue } from "../src/platform/ports";

class FakeFiles implements FilePort {
  files = new Map<string, string>();
  ok = true;
  async read(p: string) { return this.files.get(p) ?? null; }
  async write(p: string, t: string) { if (this.ok) this.files.set(p, t); return this.ok; }
}
const P = "C:\\x\\settings.json";
const legacy = (o: Record<string, string> = {}) => { const m = new MemoryKeyValue() as MemoryKeyValue & { keys(): string[] }; for (const [k, v] of Object.entries(o)) m.set(k, v); m.keys = () => Object.keys(o); return m; };

describe("FileKeyValue", () => {
  it("survives a reinstall: a fresh open of the same file sees the saved settings", async () => {
    const f = new FakeFiles();
    const a = await FileKeyValue.open(f, P, legacy());
    a.set("crimson.ledger", '{"ruleset":"pvp"}');
    await a.settled();
    const b = await FileKeyValue.open(f, P, legacy());          // new install: empty localStorage
    expect(b.get("crimson.ledger")).toBe('{"ruleset":"pvp"}');
  });
  it("adopts the old localStorage settings on first run, then the file wins", async () => {
    const f = new FakeFiles();
    const a = await FileKeyValue.open(f, P, legacy({ "crimson.scout": "S" }));
    await a.settled();
    expect(a.get("crimson.scout")).toBe("S");
    const b = await FileKeyValue.open(f, P, legacy({ "crimson.scout": "STALE" }));
    expect(b.get("crimson.scout")).toBe("S");
  });
  it("treats a corrupt file as missing and rewrites it", async () => {
    const f = new FakeFiles(); f.files.set(P, "{nope");
    const a = await FileKeyValue.open(f, P, legacy({ "crimson.ledger": "L" }));
    await a.settled();
    expect(JSON.parse(f.files.get(P) as string)).toEqual({ "crimson.ledger": "L" });
  });
  it("keeps working in memory and reports unhealthy when writes fail", async () => {
    const f = new FakeFiles(); f.ok = false;
    const a = await FileKeyValue.open(f, P, legacy());
    a.set("crimson.x", "1"); await a.settled();
    expect(a.get("crimson.x")).toBe("1");
    expect(a.healthy).toBe(false);
  });
  it("removes keys", async () => {
    const f = new FakeFiles();
    const a = await FileKeyValue.open(f, P, legacy());
    a.set("crimson.x", "1"); a.remove("crimson.x"); await a.settled();
    expect(JSON.parse(f.files.get(P) as string)).toEqual({});
  });
});
