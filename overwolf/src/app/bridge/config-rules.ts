// Port of the validators in internal/config/schema.go and the form plumbing in internal/ui/settings: same rules, same words.
import { serverUrlProblem } from "../../net/server-url";

const KNOWN_FIELDS = ["server_url", "api_key", "ca_file", "ruleset", "upload_interval_ms", "batch_max_contacts", "poll_interval_s", "logs_dir", "wow_dir"];
const KEY_RE = /^clk_[iv]_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/;
export const RULESETS = ["auto", "normal", "pvp", "rp", "rppvp"];
export const LAYER_KEY_RE = /^[0-9]{1,10}-[0-9]{1,10}$/;
/** domain.IsLayerKey */
export const isLayerKey = (s: string): boolean => s.length <= 21 && LAYER_KEY_RE.test(s);

/** The server address as typed; empty is allowed while setting up (Go pre-fills an example address, this app cannot). */
export function checkServerUrl(file: string, raw: string): string | null {
  if (raw === "") return null;
  switch (serverUrlProblem(raw)) {
    case null: return null;
    case "credentials": return `${file}: server_url must not contain a user name or password`;
    case "scheme": return `${file}: server_url must start with https:// (http:// is only allowed for localhost)`;
    default: return `${file}: server_url must be a valid URL such as https://host (no query or fragment)`;
  }
}
export const checkApiKey = (file: string, k: string): string | null =>
  k === "" || KEY_RE.test(k) ? null : `${file}: api_key is not a valid key (expected the clk_ key you were given), or leave it empty`;
export const checkRuleset = (file: string, rs: string): string | null =>
  RULESETS.includes(rs) ? null : `${file}: ruleset must be one of ${RULESETS.join(", ")}`;
export const checkRange = (file: string, field: string, v: number, lo: number, hi: number): string | null =>
  v >= lo && v <= hi ? null : `${file}: ${field} must be between ${lo} and ${hi} (got ${v})`;

/** Go's atoi: a base-10 integer, otherwise the fallback (never an error). */
export function atoi(text: string | undefined, fallback: number): number {
  const t = (text ?? "").trim();
  return /^[+-]?\d+$/.test(t) ? Number(t) : fallback;
}

export function fieldOf(msg: string): string | undefined { return KNOWN_FIELDS.find((f) => msg.includes(f)); }

export type FormResult = { ok: true } | { ok: false; field?: string; message: string };
export function formError(msg: string | null): FormResult {
  if (msg === null) return { ok: true };
  const field = fieldOf(msg);
  return { ok: false, ...(field ? { field } : {}), message: msg };
}
