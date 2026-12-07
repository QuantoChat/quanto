import { createHmac } from "node:crypto";
export type IceServer = {
  urls: string[];
  username: string;
  credential: string;
};
const urlOK = (url: string) =>
  /^turns?:[a-zA-Z0-9.-]+:[0-9]+(?:\?transport=(?:udp|tcp))?$/.test(url);
export function normalizeIceServers(input: unknown): IceServer[] {
  if (!Array.isArray(input) || input.length > 20)
    throw Error("Invalid calling provider response.");
  const servers: IceServer[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object")
      throw Error("Invalid calling provider response.");
    const urls = (Array.isArray(item.urls) ? item.urls : [item.urls]).filter(
      (x: unknown) => typeof x === "string" && !x.startsWith("stun:"),
    );
    if (!urls.length) continue;
    if (
      urls.length > 6 ||
      urls.some((x: string) => !urlOK(x)) ||
      typeof item.username !== "string" ||
      !item.username ||
      item.username.length > 1024 ||
      typeof item.credential !== "string" ||
      !item.credential ||
      item.credential.length > 4096
    )
      throw Error("Invalid calling provider response.");
    servers.push({
      urls,
      username: item.username,
      credential: item.credential,
    });
  }
  if (!servers.length) throw Error("Calling provider did not return a relay.");
  return servers;
}
let cached: { key: string; until: number; servers: IceServer[] } | null = null;
export async function rtcConfig(identity: string) {
  const domain = process.env.QUANTO_METERED_DOMAIN,
    key = process.env.QUANTO_METERED_API_KEY;
  if (domain || key) {
    if (
      !domain ||
      !key ||
      !/^https:\/\/[a-z0-9-]+\.metered\.live$/.test(domain)
    )
      throw Error("Calling provider setup is incomplete.");
    const cacheKey = domain + ":" + key;
    if (!cached || cached.key !== cacheKey || cached.until <= Date.now()) {
      const url = new URL("/api/v1/turn/credentials", domain);
      url.searchParams.set("apiKey", key);
      let response: Response;
      try {
        response = await fetch(url, {
          signal: AbortSignal.timeout(10000),
          redirect: "error",
        });
      } catch {
        throw Error("Calling provider is unavailable. Try again shortly.");
      }
      if (!response.ok)
        throw Error("Calling provider rejected its configuration.");
      cached = {
        key: cacheKey,
        until: Date.now() + 30000,
        servers: normalizeIceServers(await response.json()),
      };
    }
    return {
      iceServers: cached.servers,
      iceTransportPolicy: "relay",
      provider: "Metered",
    };
  }
  const secret = process.env.QUANTO_TURN_SECRET,
    host = process.env.QUANTO_TURN_HOST;
  if (!secret || (!host && !process.env.QUANTO_TURN_URLS))
    throw Error("Calling is not available yet. The relay setup is pending.");
  const urls = process.env.QUANTO_TURN_URLS
    ? process.env.QUANTO_TURN_URLS.split(",")
    : [`turn:${host}:3478?transport=udp`, `turn:${host}:3478?transport=tcp`];
  const username =
    String(Math.floor(Date.now() / 1000) + 3600) + ":" + identity;
  return {
    iceServers: normalizeIceServers([
      {
        urls,
        username,
        credential: createHmac("sha1", secret)
          .update(username)
          .digest("base64"),
      },
    ]),
    iceTransportPolicy: "relay",
    provider: "Configured relay",
  };
}
