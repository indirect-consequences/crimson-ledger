// Owns Ledger's lifetime: settings -> client -> poller. Read-only against the API. Lives in the background window and
// keeps polling while hidden, so the view is current the moment the tile is selected.
import { ApiClient, type PlayerSummary, type SweepResult, type Transport } from "../net/client";
import { safeMessage } from "../net/errors";
import { Poller, type PollState, type Sweeper } from "../ledger/poller";
import type { Chart, KillTotal, Ruleset, SweepContact } from "../core/types";
import { effectiveRuleset, type SettingsStore } from "./settings";
import type { Result } from "./scout-controller";
import { generateAndStore, type KeyApi } from "./keygen";

export interface LedgerApi extends Sweeper {
  check(signal?: AbortSignal): Promise<void>;
  charts(signal?: AbortSignal): Promise<Chart[]>;
  bounty(r: Ruleset | "", limit?: number, signal?: AbortSignal): Promise<KillTotal[]>;
  players(r: Ruleset | "", text: string, limit?: number, signal?: AbortSignal): Promise<PlayerSummary[]>;
}

export interface LedgerView { state: PollState | "idle"; message: string; contacts: SweepContact[]; serverTime: number; updatedAt: number }

export const ledgerClientFactory = (transport: Transport) => (serverUrl: string, apiKey: string): ApiClient =>
  new ApiClient({ baseUrl: serverUrl, apiKey, transport, userAgent: "crimson-overwolf-ledger/1.0" });

export class LedgerController {
  private poller: Poller | undefined;
  private client: LedgerApi | undefined;
  private view: LedgerView = { state: "idle", message: "", contacts: [], serverTime: 0, updatedAt: 0 };
  private listeners = new Set<(v: LedgerView) => void>();

  constructor(private d: { settings: SettingsStore; makeClient: (u: string, k: string) => LedgerApi; now: () => number }) {}

  current(): LedgerView { return this.view; }
  subscribe(cb: (v: LedgerView) => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit(patch: Partial<LedgerView>): void { this.view = { ...this.view, ...patch }; for (const l of this.listeners) l(this.view); }

  configured(): boolean { const s = this.d.settings.ledger(); return s.serverUrl !== "" && s.apiKey !== ""; }

  /** (Re)start polling with the saved settings. Stops any previous poller first. */
  connect(): Result {
    this.disconnect();
    const s = this.d.settings.ledger();
    if (!s.serverUrl || !s.apiKey) { this.emit({ state: "idle", message: "Enter the server address and view key in Settings.", contacts: [] }); return { ok: false, message: this.view.message }; }
    try { this.client = this.d.makeClient(s.serverUrl, s.apiKey); } catch (e) { return { ok: false, message: safeMessage(e) }; }
    this.poller = new Poller({
      client: this.client,
      ruleset: () => effectiveRuleset(this.d.settings.ledger().ruleset),
      publish: (r: SweepResult) => this.emit({ contacts: r.contacts, serverTime: r.serverTime, updatedAt: this.d.now() }),
      onState: (state, message) => this.emit({ state, message }),
    });
    this.poller.start();
    return { ok: true };
  }

  disconnect(): void { this.poller?.stop(); this.poller = undefined; }
  /** Settings changed (ruleset): sweep again now. */
  wake(): void { this.poller?.wake(); }

  async testConnection(): Promise<Result> {
    const s = this.d.settings.ledger();
    if (!s.serverUrl || !s.apiKey) return { ok: false, message: "Enter the server address and view key first." };
    try { await this.d.makeClient(s.serverUrl, s.apiKey).check(); await this.d.makeClient(s.serverUrl, s.apiKey).charts(); return { ok: true }; }
    catch (e) { return { ok: false, message: safeMessage(e) }; }
  }

  private rs(): Ruleset { return effectiveRuleset(this.d.settings.ledger().ruleset); }
  private need(): LedgerApi { if (!this.client) throw new Error("Not connected. Open Settings and save the view key."); return this.client; }

  async generateKey(): Promise<Result> {
    const s = this.d.settings.ledger();
    if (!s.serverUrl) return { ok: false, message: "Enter the server address first." };
    try {
      const c = this.d.makeClient(s.serverUrl, s.apiKey) as LedgerApi & Partial<KeyApi>;
      if (!c.generateKey) return { ok: false, message: "This client cannot generate keys." };
      const r = await generateAndStore("ledger", c as KeyApi, this.d.settings, "ledger");
      if (r.ok) this.connect();                                    // use the new key right away
      return r.ok ? { ok: true } : r;
    } catch (e) { return { ok: false, message: safeMessage(e) }; }
  }

  async charts(): Promise<Chart[]> { return this.need().charts(); }
  async bounty(limit = 50): Promise<KillTotal[]> { return this.need().bounty(this.rs(), limit); }
  async search(text: string): Promise<PlayerSummary[]> { return text.trim() === "" ? [] : this.need().players(this.rs(), text.trim(), 25); }
}
