declare const __QUANTO_API_ORIGIN__: string | undefined;
declare const __QUANTO_NATIVE__: boolean | undefined;
declare const __QUANTO_RELAY_ORIGIN__: string | undefined;

/**
 * Where the relay API lives. The website calls its own origin (Vercel forwards /api to the
 * relay). The iPhone app runs from files bundled inside the app, so it calls the public site.
 * Both values are fixed at build time (vite.config.ts); tests in Node see the website defaults.
 */
export const API_ORIGIN =
  typeof __QUANTO_API_ORIGIN__ === "string" ? __QUANTO_API_ORIGIN__ : "";
/** True only in the iPhone app build. */
export const NATIVE_APP =
  typeof __QUANTO_NATIVE__ === "boolean" ? __QUANTO_NATIVE__ : false;
/**
 * The website calls the relay directly when built with a relay origin, so the relay sees each
 * person's own network address (through the site's forwarding, everyone shares a few Vercel
 * addresses and per-address limits would hit innocent people). If the direct route fails
 * (a filtered network, an outage), it falls back to the site's /api forwarding for the session.
 */
const RELAY_ORIGIN =
  typeof __QUANTO_RELAY_ORIGIN__ === "string" ? __QUANTO_RELAY_ORIGIN__ : "";
let direct = !!RELAY_ORIGIN;
try {
  if (sessionStorage.getItem("quanto.relay.off") === "1") direct = false;
} catch {}
export const apiBase = () => (direct ? RELAY_ORIGIN : API_ORIGIN);
export const apiUrl = (action: string) => apiBase() + "/api/" + action;
/** fetch() for a relay action, with the fallback described above. */
export async function apiFetch(action: string, init: RequestInit = {}, origin?: string) {
  const viaRelay = origin === undefined && direct;
  try {
    return await fetch((origin ?? apiBase()) + "/api/" + action, init);
  } catch (e) {
    if (!viaRelay || init.signal?.aborted) throw e;
    direct = false;
    try {
      sessionStorage.setItem("quanto.relay.off", "1");
    } catch {}
    return fetch(API_ORIGIN + "/api/" + action, init);
  }
}
/** Base for shareable contact and channel links (the public site inside the app). */
export const siteOrigin = () => API_ORIGIN || location.origin;
