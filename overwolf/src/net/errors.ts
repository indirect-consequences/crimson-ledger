// Mirrors internal/apiclient/errors.go and internal/secret.

const TOKEN_RE = /clk_[iv]_([a-z0-9]{8})_[A-Za-z0-9_-]{20,}/g;
export const MASK = "•".repeat(12);

/** Replace the secret part of every API key with "[redacted]", keeping the key id. Idempotent. */
export const redact = (s: string): string => s.replace(TOKEN_RE, "clk_x_$1_[redacted]");

export class ApiError extends Error {
  /** The cleaned server message on its own (Go APIError.Message). */
  readonly detail: string;
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly requestId: string) {
    super(`server said ${code}: ${message} (request ${requestId})`);
    this.name = "ApiError";
    this.detail = message;
  }
}

/** The request never produced a usable HTTP answer. `permanent` means a retry cannot help. */
export class NetworkError extends Error {
  constructor(message: string, public readonly permanent = false) { super(message); this.name = "NetworkError"; }
}

export const ERR_NOT_JSON = "server did not answer with JSON; is this the Crimson Ledger address?";
export const ERR_TOO_LARGE = "server response is too large";

function clean(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const t = redact(s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""));
  return Array.from(t).slice(0, max).join("");
}

export function newApiError(status: number, code: string, msg: string, reqId: string): ApiError {
  return new ApiError(status, clean(code || statusText(status), 40), clean(msg, 200), clean(reqId, 64));
}

// Go's http.StatusText for the error range; anything else is "error".
const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
  406: "Not Acceptable", 407: "Proxy Authentication Required", 408: "Request Timeout", 409: "Conflict", 410: "Gone",
  411: "Length Required", 412: "Precondition Failed", 413: "Request Entity Too Large", 414: "Request URI Too Long",
  415: "Unsupported Media Type", 416: "Requested Range Not Satisfiable", 417: "Expectation Failed", 418: "I'm a teapot",
  421: "Misdirected Request", 422: "Unprocessable Entity", 423: "Locked", 424: "Failed Dependency", 425: "Too Early",
  426: "Upgrade Required", 428: "Precondition Required", 429: "Too Many Requests", 431: "Request Header Fields Too Large",
  451: "Unavailable For Legal Reasons", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway",
  503: "Service Unavailable", 504: "Gateway Timeout", 505: "HTTP Version Not Supported", 506: "Variant Also Negotiates",
  507: "Insufficient Storage", 508: "Loop Detected", 510: "Not Extended", 511: "Network Authentication Required",
};
const statusText = (s: number): string => STATUS_TEXT[s] ?? "error";

export const isAuth = (e: unknown): boolean => e instanceof ApiError && (e.status === 401 || e.status === 403);

export function isRetryable(e: unknown): boolean {
  if (e instanceof ApiError) return retryableStatus(e.status);
  if (e instanceof NetworkError) return !e.permanent;
  return e !== null && e !== undefined;
}

export const retryableStatus = (s: number): boolean => s === 429 || s === 502 || s === 503 || s === 504;

/** Message safe to put on screen: a key can never appear in it. */
export const safeMessage = (e: unknown): string => redact(e instanceof Error ? e.message : String(e));

/** What a page receives when a call fails (Go's Result without ok=true): the server's code, message and request id. */
export interface Failure { ok: false; code?: string; message: string; requestId?: string }
export function failure(e: unknown): Failure {
  if (e instanceof ApiError) return { ok: false, code: e.code, message: e.detail, ...(e.requestId ? { requestId: e.requestId } : {}) };
  return { ok: false, message: safeMessage(e) };
}
