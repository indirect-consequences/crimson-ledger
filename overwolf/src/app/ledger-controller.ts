// Owns Ledger's lifetime: settings -> client -> poller. Read-only against the API. Lives in the background window and
// keeps polling while hidden, so the view is current the moment the tile is selected.
import { ApiClient, type LayerInfo, type PlayerSummary, type SweepResult, type Trail, type Transport } from "../net/client";
import { failure, isAuth, safeMessage, redact, type Failure } from "../net/errors";
import { Poller, type PollState, type Sweeper } from "../ledger/poller";
import type { Chart, KillTotal, Ruleset, SweepContact } from "../core/types";
import { effectiveRuleset, type SettingsStore } from "./settings";
import type { Result } from "./scout-controller";
import { NEW_BASE_MSG } from "../net/server-url";
import { generateAndStore, type KeyApi } from "./keygen";

export interface LedgerApi extends Sweeper {
  check(signal?: AbortSignal): Promise<void>;
  charts(signal?: AbortSignal): Promise<Chart[]>;
  layers(r: Ruleset | "", signal?: AbortSignal): Promise<LayerInfo[]>;
  bounty(r: Ruleset | "", limit?: number, signal?: AbortSignal): Promise<KillTotal[]>;
  players(r: Ruleset | "", text: string, limit?: number, signal?: AbortSignal): Promise<PlayerSummary[]>;
  trail(r: Ruleset | "", guid: string, f?: { mapId?: number; limit?: number }, signal?: AbortSignal): Promise<Trail>;
}

/** "failed": the client could not be built (bad address); the page hears of it through connect(), not as an update. */
export interface LedgerView { state: PollState | "idle" | "failed"; message: string; contacts: SweepContact[]; serverTime: number; updatedAt: number; error?: Failure }

export const ledgerClientFactory = (transport: Transport) => (serverUrl: string, apiKey: string): ApiClient =>
  new ApiClient({ baseUrl: serverUrl, apiKey, transport, userAgent: "crimson-overwolf-ledger/1.0" });

export class LedgerController {
  private poller: Poller | undefined;
  private client: LedgerApi | undefined;
  private view: LedgerView = { state: "idle", message: "", contacts: [], serverTime: 0, updatedAt: 0 };
  private listeners = new Set<(v: LedgerView) => void>();

  private connection = "";

  constructor(private d: { settings: SettingsStore; makeClient: (u: string, k: string) => LedgerApi; now: () => number; pollIntervalMs?: () => number }) {}

  current(): LedgerView { return this.view; }
  subscribe(cb: (v: LedgerView) => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(patch: Partial<LedgerView>): void { this.view = { ...this.view, ...patch }; for (const l of this.listeners) l(this.view); }

  configured(): boolean { const s = this.d.settings.ledger(); return s.serverUrl !== "" && s.apiKey !== ""; }

  /** (Re)start polling with the saved settings. Stops any previous poller first. */
  connect(): Result {
    this.disconnect();
    this.connection = "";
    const s = this.d.settings.ledger();
    if (!s.serverUrl || !s.apiKey) { this.emit({ state: "idle", message: "Enter the server address and view key in Settings.", contacts: [] }); return { ok: false, message: this.view.message }; }
    try { this.client = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { this.emit({ state: "failed", message: safeMessage(e), contacts: [], error: failure(e) }); return failure(e); }
    this.emit({ state: "idle", message: "", error: undefined });   // like Go's "connecting": no dot until the first sweep answers
    this.poller = new Poller({
      client: this.client,
      ruleset: () => effectiveRuleset(this.d.settings.ledger().ruleset),
      intervalMs: this.d.pollIntervalMs?.(),
      publish: (r: SweepResult) => this.emit({ contacts: r.contacts, serverTime: r.serverTime, updatedAt: this.d.now() }),
      onState: (state, message, err) => this.emit({ state, message, error: state === "error" || state === "authFailed" ? failure(err ?? new Error(message)) : undefined }),
    });
    this.poller.start();
    this.connection = this.signature();
    return { ok: true };
  }

  private signature(): string { const s = this.d.settings.ledger(); return `${s.serverUrl}
${s.apiKey}
${this.d.pollIntervalMs?.() ?? 0}`; }

  /** Like the Go viewer's Connect: keep a running loop when the connection settings are unchanged (sweep now unless the
   * last sweep was fine), otherwise restart it. */
  ensureConnected(): Result {
    if (this.poller && this.connection === this.signature()) {
      if (this.view.state !== "ok") this.poller.wake();
      return { ok: true };
    }
    return this.connect();
  }

  disconnect(): void { this.poller?.stop(); this.poller = undefined; }
  /** Settings changed (ruleset): sweep again now. */
  wake(): void { this.poller?.wake(); }

  /** viewer app.TestViewer: the server first, then an authenticated read. */
  async testConnection(): Promise<Result> {
    const s = this.d.settings.ledger();
    if (!s.serverUrl) return { ok: false, message: NEW_BASE_MSG };
    let c: LedgerApi;
    try { c = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return failure(e); }
    try { await c.check(AbortSignal.timeout(15_000)); }
    catch (e) { return { ok: false, code: "unreachable", message: redact(`Could not reach the server: ${safeMessage(e)}`) }; }
    try { await c.charts(AbortSignal.timeout(15_000)); }
    catch (e) { return isAuth(e) ? { ok: false, code: "key_rejected", message: "Server reachable, but it rejected the key." } : failure(e); }
    return { ok: true };
  }

  private rs(): Ruleset { return effectiveRuleset(this.d.settings.ledger().ruleset); }
  private need(): LedgerApi { if (!this.client) throw new Error("not connected"); return this.client; }

  async generateKey(): Promise<Result> {
    const s = this.d.settings.ledger();
    if (!s.serverUrl) return { ok: false, message: NEW_BASE_MSG };
    try {
      const c = this.d.makeClient(s.serverUrl, s.apiKey) as LedgerApi & Partial<KeyApi>;
      if (!c.generateKey) return { ok: false, message: "This client cannot generate keys." };
      const r = await generateAndStore("ledger", c as KeyApi, this.d.settings, "ledger");
      if (r.ok) this.connect();                                    // use the new key right away
      return r.ok ? { ok: true } : r;
    } catch (e) { return { ok: false, message: safeMessage(e) }; }
  }

  async charts(): Promise<Chart[]> { return this.need().charts(); }
  async bounty(limit = 100): Promise<KillTotal[]> { return this.need().bounty(this.rs(), limit); }
  async layers(): Promise<LayerInfo[]> { return this.need().layers(this.rs()); }
  async trail(guid: string, mapId: number): Promise<Trail> { return this.need().trail(this.rs(), guid, { limit: 2000, ...(mapId > 0 ? { mapId } : {}) }); }
  async search(text: string): Promise<PlayerSummary[]> { return text.trim() === "" ? [] : this.need().players(this.rs(), text.trim(), 50); }
}
