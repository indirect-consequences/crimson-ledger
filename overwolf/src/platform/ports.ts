// Ports: the only things the app logic knows about the host. Production adapters live in overwolf-adapters.ts;
// tests use the fakes in tests/helpers.ts. Nothing in src/core, src/net, src/scout or src/ledger imports `overwolf`.

export interface IoPort {
  dir(path: string): Promise<Array<{ name: string; type: string }>>;
  exists(path: string): Promise<boolean>;
  /** Stream a text file line by line. Returns when the listener is registered. */
  listen(id: string, path: string, opts: { skipToEnd: boolean }, onLine: (line: string) => void, onEnd: (reason: string) => void): Promise<void>;
  stopListen(id: string): void;
}

export interface GamePort {
  /** Calls back whenever the game starts or stops. Returns an unsubscribe function. */
  onRunningChanged(cb: (running: boolean) => void): () => void;
  isRunning(): Promise<boolean>;
}

export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export class MemoryKeyValue implements KeyValue {
  private m = new Map<string, string>();
  get(k: string) { return this.m.get(k) ?? null; }
  set(k: string, v: string) { this.m.set(k, v); }
  remove(k: string) { this.m.delete(k); }
}

/** localStorage with every access guarded: it can throw or be empty (private mode, cleared data). */
export class SafeLocalStorage implements KeyValue {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable; settings stay in memory only */ } }
  remove(k: string) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
  /** Every key this app stored (used once, to carry old settings into the settings file). */
  keys(): string[] { try { return Object.keys(localStorage).filter((k) => k.startsWith("crimson.")); } catch { return []; } }
}
