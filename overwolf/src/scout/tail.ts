// Follows the newest combat log in a folder using Overwolf's line streaming. Re-checks the folder to follow rotation.
import type { IoPort } from "../platform/ports";
import { joinPath, newestLogName } from "./logfiles";

export interface TailOptions {
  io: IoPort;
  dir: string;
  onLine: (line: string, fileIsNew: boolean) => void;
  onStatus: (msg: string) => void;
  /** A log file was found and is being followed (Go: tailer OnFile). */
  onFile?: (name: string) => void;
  /** Re-check interval for a newer log file. */
  pollMs?: number;
  schedule?: (fn: () => void, ms: number) => () => void;
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => { const t = setInterval(fn, ms); return () => clearInterval(t); };

export class LogTail {
  private current = "";
  private cancel: (() => void) | undefined;
  private seq = 0;
  private stopped = true;

  constructor(private o: TailOptions) {}

  get file(): string { return this.current; }

  async start(): Promise<void> {
    this.stopped = false;
    await this.check();
    this.cancel = (this.o.schedule ?? defaultSchedule)(() => { void this.check(); }, this.o.pollMs ?? 5_000);
  }

  stop(): void {
    this.stopped = true;
    this.cancel?.();
    if (this.current) this.o.io.stopListen(this.listenerId());
    this.current = "";
  }

  private listenerId(): string { return `crimson-log-${this.seq}`; }

  private async check(): Promise<void> {
    if (this.stopped) return;
    let name: string | undefined;
    try { name = newestLogName((await this.o.io.dir(this.o.dir)).filter((e) => e.type === "file").map((e) => e.name)); }
    catch { this.o.onStatus("Can't read the combat log folder"); return; }
    if (!name) { this.o.onStatus("No combat log yet. Turn on /combatlog in WoW"); return; }
    if (name === this.current) return;
    const first = this.current === "";                 // the first file may be old: the pipeline catches up; later files are new
    if (!first) this.o.io.stopListen(this.listenerId());
    this.current = name;
    this.seq++;
    const id = this.listenerId();
    this.o.onStatus(`Following ${name}`);
    this.o.onFile?.(name);
    await this.o.io.listen(id, joinPath(this.o.dir, name), { skipToEnd: false },
      (line) => { if (!this.stopped && this.current === name) this.o.onLine(line, !first); },
      (reason) => { if (!this.stopped && this.current === name && reason !== "truncated") { this.o.onStatus(`Log stream ended (${reason})`); this.current = ""; } });
  }
}
