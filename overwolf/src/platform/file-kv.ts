// Settings that outlive the app. Overwolf wipes the app's localStorage when it is removed, so the settings live in one
// JSON file outside the app's own folder. Reads are synchronous from memory; every change is written through, in order.
import type { KeyValue } from "./ports";

export interface FilePort {
  /** File text, or null when the file does not exist (or cannot be read). */
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<boolean>;
}

const PREFIX = "crimson.";

export class FileKeyValue implements KeyValue {
  private m = new Map<string, string>();
  private chain: Promise<unknown> = Promise.resolve();
  /** False when the last write failed: the settings are then only kept until the app closes. */
  healthy = true;

  private constructor(private file: FilePort, private path: string) {}

  /** Load the file. First run (no file yet): adopt `legacy` (the old localStorage) so nobody has to enter settings again. */
  static async open(file: FilePort, path: string, legacy: KeyValue & { keys?(): string[] }): Promise<FileKeyValue> {
    const kv = new FileKeyValue(file, path);
    const raw = await file.read(path);
    let parsed: Record<string, unknown> | null = null;
    if (raw !== null && raw.trim() !== "") {
      try { const v = JSON.parse(raw) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>; } catch { /* corrupt: treated as missing, rewritten below */ }
    }
    if (parsed) {
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") kv.m.set(k, v);
    } else {
      for (const k of legacy.keys?.() ?? []) { const v = legacy.get(k); if (v !== null) kv.m.set(k, v); }
      if (kv.m.size > 0 || raw === null) kv.flush();
    }
    return kv;
  }

  get(k: string): string | null { return this.m.get(k) ?? null; }
  set(k: string, v: string): void { if (this.m.get(k) === v) return; this.m.set(k, v); this.flush(); }
  remove(k: string): void { if (this.m.delete(k)) this.flush(); }

  /** Resolves once everything queued so far is written. */
  settled(): Promise<unknown> { return this.chain; }

  private flush(): void {
    this.chain = this.chain.then(async () => {
      const text = JSON.stringify(Object.fromEntries([...this.m].sort(([a], [b]) => a.localeCompare(b))), null, 2); // snapshot at write time: later sets coalesce
      this.healthy = await this.file.write(this.path, text);
    });
  }
}

export { PREFIX as SETTINGS_PREFIX };
