import { request, type Identity, type Envelope } from "./crypto";
import { apiFetch } from "./endpoint";
export async function api(
  identity: Identity,
  action: string,
  data: unknown,
  opts: { timeout?: number; signal?: AbortSignal } = {},
): Promise<any> {
  // Long-polls pass a longer timeout and a signal so they can be cut short on demand.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout ?? 15000);
  const stop = () => ctrl.abort();
  if (opts.signal?.aborted) ctrl.abort();
  opts.signal?.addEventListener("abort", stop);
  try {
    const res = await apiFetch(action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request(identity, action, data)),
      signal: ctrl.signal,
    });
    // A long-poll cut short while its answer was arriving fails here: report the abort, not
    // a half-read body (callers treat an abort as "go again", a body as the relay's answer).
    const body = await res.json().catch((e) => {
      if (ctrl.signal.aborted) throw e;
      return null;
    });
    if (!res.ok || !body || typeof body !== "object")
      throw Error(
        body?.error ||
          (res.ok ? "Relay returned an invalid response." : "Relay unavailable."),
      );
    return body;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stop);
  }
}
export const register = (i: Identity) => api(i, "register", { card: i.card });
export const send = (i: Identity, envelope: Envelope) =>
  api(i, "send", { envelope });
