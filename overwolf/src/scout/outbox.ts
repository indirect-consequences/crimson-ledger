// Bounded FIFO of encoded pings that survives restarts. Mirrors logger/internal/pipeline/queue.go.
// Only sequence numbers and sizes are held in memory; payloads live in the injected store.

export interface OutboxStore {
  list(): Promise<Array<{ seq: number; size: number }>>;
  put(seq: number, data: Uint8Array): Promise<void>;
  get(seq: number): Promise<Uint8Array | undefined>;
  del(seq: number): Promise<void>;
}

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

export class Outbox {
  private items: Array<{ seq: number; size: number }> = [];
  private seq = 0;
  private bytes = 0;
  private droppedCount = 0;

  private constructor(private store: OutboxStore, private max: number) {}

  /** Adopt leftovers from a previous run and continue the sequence. */
  static async open(store: OutboxStore, maxBytes = DEFAULT_MAX_BYTES): Promise<Outbox> {
    const q = new Outbox(store, maxBytes);
    q.items = (await store.list()).sort((a, b) => a.seq - b.seq);
    for (const e of q.items) { q.bytes += e.size; q.seq = Math.max(q.seq, e.seq); }
    return q;
  }

  get length(): number { return this.items.length; }
  get size(): number { return this.bytes; }
  get dropped(): number { return this.droppedCount; }

  async push(data: Uint8Array): Promise<void> {
    const seq = ++this.seq;
    await this.store.put(seq, data);
    this.items.push({ seq, size: data.length });
    this.bytes += data.length;
    while (this.bytes > this.max && this.items.length > 1) { await this.removeAt(0); this.droppedCount++; } // newest always stays
  }

  /** Oldest ping without removing it. Corrupt or empty entries are removed and skipped. */
  async peek(): Promise<Uint8Array | undefined> {
    while (this.items.length > 0) {
      const head = this.items[0];
      if (!head) break;
      const b = await this.store.get(head.seq);
      if (b && b.length > 0) return b;
      await this.removeAt(0);
    }
    return undefined;
  }

  async pop(): Promise<void> { if (this.items.length > 0) await this.removeAt(0); }

  private async removeAt(i: number): Promise<void> {
    const [e] = this.items.splice(i, 1);
    if (!e) return;
    this.bytes -= e.size;
    await this.store.del(e.seq);
  }
}

export class MemoryOutboxStore implements OutboxStore {
  readonly data = new Map<number, Uint8Array>();
  async list() { return [...this.data].map(([seq, d]) => ({ seq, size: d.length })); }
  async put(seq: number, d: Uint8Array) { this.data.set(seq, d); }
  async get(seq: number) { return this.data.get(seq); }
  async del(seq: number) { this.data.delete(seq); }
}

/** IndexedDB-backed store (per-origin, so private to this app). */
export class IdbOutboxStore implements OutboxStore {
  private db: Promise<IDBDatabase>;
  constructor(name = "crimson-outbox", factory: IDBFactory = indexedDB) {
    this.db = new Promise((res, rej) => {
      const r = factory.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore("pings");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  private async tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db;
    return new Promise<T>((res, rej) => {
      const t = db.transaction("pings", mode);
      const r = f(t.objectStore("pings"));
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async list() {
    const db = await this.db;
    return new Promise<Array<{ seq: number; size: number }>>((res, rej) => {
      const out: Array<{ seq: number; size: number }> = [];
      const c = db.transaction("pings", "readonly").objectStore("pings").openCursor();
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) return res(out);
        const v = cur.value as Uint8Array;
        out.push({ seq: Number(cur.key), size: v.length });
        cur.continue();
      };
      c.onerror = () => rej(c.error);
    });
  }
  async put(seq: number, d: Uint8Array) { await this.tx("readwrite", (s) => s.put(d, seq)); }
  async get(seq: number) { return (await this.tx("readonly", (s) => s.get(seq))) as Uint8Array | undefined; }
  async del(seq: number) { await this.tx("readwrite", (s) => s.delete(seq)); }
}
