// Server address rules. Mirrors internal/config validateServerURL (https, or http for loopback only; no credentials,
// query or fragment) so the Overwolf app accepts and refuses the same addresses as the Go app.
export type UrlProblem = "invalid" | "credentials" | "scheme";

const LOOPBACK = ["127.0.0.1", "::1", "localhost"];

/** What apiclient.newBase says for any refused address. */
export const NEW_BASE_MSG = "the server address must start with https:// (http:// only for localhost) and have no password";

export function serverUrlProblem(raw: string): UrlProblem | null {
  if (/[ \t\r\n?#]/.test(raw)) return "invalid";
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)/.exec(raw);
  if (!m) return "invalid";
  try { new URL(raw); } catch { return "invalid"; }
  const authority = m[2] as string;
  const at = authority.lastIndexOf("@");
  const hostport = authority.slice(at + 1);
  const host = hostport.startsWith("[") ? hostport.slice(1, Math.max(hostport.indexOf("]"), 1)) : (hostport.split(":")[0] ?? "");
  if (host === "") return "invalid";
  if (at >= 0) return "credentials";
  const scheme = (m[1] as string).toLowerCase();
  if (scheme === "https" || (scheme === "http" && LOOPBACK.includes(host))) return null;
  return "scheme";
}
