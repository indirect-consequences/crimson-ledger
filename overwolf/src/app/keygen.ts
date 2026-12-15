// "Generate key" for both apps: ask the API, store the secret without ever rendering it, report the next allowed time.
import { ApiError, safeMessage } from "../net/errors";
import type { GeneratedKey } from "../net/client";
import type { SettingsStore } from "./settings";

export interface KeyApi { generateKey(scope: "ingest" | "view", label: string, replaces?: string): Promise<GeneratedKey> }
export type KeyResult = { ok: true; nextAllowedAt: number } | { ok: false; message: string };

export async function generateAndStore(app: "scout" | "ledger", api: KeyApi, settings: SettingsStore, label: string): Promise<KeyResult> {
  try {
    const k = await api.generateKey(app === "scout" ? "ingest" : "view", label);
    const r = settings.setKey(app, k.key);
    return r.ok ? { ok: true, nextAllowedAt: k.nextAllowedAt } : { ok: false, message: `the new key could not be saved: ${r.message}` };
  } catch (e) {
    if (e instanceof ApiError && e.code === "key_rate_limited") return { ok: false, message: "You can generate one key per day. Try again later." };
    if (e instanceof ApiError && e.code === "self_keys_disabled") return { ok: false, message: "This server does not hand out keys. Ask its owner for one." };
    return { ok: false, message: `could not generate a key: ${safeMessage(e)}` };
  }
}
