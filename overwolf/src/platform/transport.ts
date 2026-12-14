// Production Transport (fetch) and gzip. In an Overwolf window `fetch` to a host listed in the manifest's
// externally_connectable is CORS-exempt; any other host needs the API to send CORS headers (see docs/PLAN.md D6).
import type { HttpRequest, HttpResponse, Transport } from "../net/client";
import { NetworkError } from "../net/errors";

export const fetchTransport: Transport = async (req: HttpRequest): Promise<HttpResponse> => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), req.timeoutMs);
  req.signal?.addEventListener("abort", () => ctl.abort(), { once: true });
  try {
    const res = await fetch(req.url, {
      method: req.method, headers: req.headers, body: req.body as BodyInit | undefined,
      signal: ctl.signal, redirect: "manual", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
    });
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400 && res.status !== 304)) {
      throw new NetworkError("server redirected; refusing to follow", true);
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    return { status: res.status, headers, body: await res.text() };
  } catch (e) {
    if (e instanceof NetworkError) throw e;
    if (req.signal?.aborted) throw new DOMException("aborted", "AbortError");
    throw new NetworkError(ctl.signal.aborted ? "the server did not answer in time" : "cannot reach the server");
  } finally { clearTimeout(timer); }
};

export async function gzip(b: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const randomBytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
