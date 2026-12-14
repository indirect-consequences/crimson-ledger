import type { HttpRequest, HttpResponse, Transport } from "../src/net/client";
import type { IoPort } from "../src/platform/ports";
import { parseLine, type LogEvent } from "../src/core/parser";

export const T0 = Date.UTC(2026, 10, 10, 21, 11, 47, 0);      // matches the "-6" fixtures: 15:11:47-6
export const ev = (line: string): LogEvent => parseLine(line);
export const seqBytes = (): ((n: number) => Uint8Array) => { let c = 0; return (n) => Uint8Array.from({ length: n }, () => (c++ * 37 + 11) & 0xff); };

export interface Call { req: HttpRequest }
/** A scripted Transport: each response (or error) is consumed in order; the last one repeats. */
export function scripted(...steps: Array<Partial<HttpResponse> | Error>): { transport: Transport; calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  let i = 0;
  const transport: Transport = async (req) => {
    calls.push(req);
    const s = steps[Math.min(i++, steps.length - 1)] as Partial<HttpResponse> | Error;
    if (s instanceof Error) throw s;
    return { status: 200, headers: { "content-type": "application/json" }, body: "{}", ...s };
  };
  return { transport, calls };
}
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Partial<HttpResponse> =>
  ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

export class FakeIo implements IoPort {
  files = new Map<string, string[]>();               // dir -> file names
  existing = new Set<string>();
  listeners = new Map<string, { path: string; onLine: (l: string) => void; onEnd: (r: string) => void }>();
  stopped: string[] = [];
  async dir(path: string) {
    const names = this.files.get(path);
    if (!names) throw new Error("no such dir");
    return names.map((name) => ({ name, type: "file" }));
  }
  async exists(p: string) { return this.existing.has(p); }
  async listen(id: string, path: string, _o: { skipToEnd: boolean }, onLine: (l: string) => void, onEnd: (r: string) => void) { this.listeners.set(id, { path, onLine, onEnd }); }
  stopListen(id: string) { this.stopped.push(id); this.listeners.delete(id); }
}

export function fakeClock(start = T0) { let t = start; return { now: () => t, advance: (ms: number) => { t += ms; }, set: (v: number) => { t = v; } }; }
