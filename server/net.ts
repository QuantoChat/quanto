import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

/**
 * The relay listens on 127.0.0.1 only. Exactly one proxy hop is trusted: Caddy on the same
 * host, whose connections arrive from 127.0.0.1. Caddy (no trusted_proxies) overwrites any
 * client-supplied X-Forwarded-For with the address it accepted the connection from, so the
 * right-most entry is the real client. Entries to its left are never trusted.
 */
const PROXY_PEERS = new Set(["127.0.0.1", "::ffff:127.0.0.1"]);

function expand6(a: string): string[] {
  let s = a.toLowerCase().split("%")[0];
  const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const p = v4.slice(1).map(Number);
    s =
      s.slice(0, -v4[0].length) +
      ((p[0] << 8) | p[1]).toString(16) +
      ":" +
      ((p[2] << 8) | p[3]).toString(16);
  }
  const [h, t] = s.split("::");
  const head = h ? h.split(":") : [];
  if (t === undefined) return head;
  const tail = t ? t.split(":") : [];
  return [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
}

/** Rate-limit bucket for an address: IPv4 as is, IPv6 by its /64 (one subscriber allocation). */
export function addressBucket(raw: string): string {
  let a = raw.trim();
  if (/^::ffff:/i.test(a) && isIP(a.slice(7)) === 4) a = a.slice(7);
  const v = isIP(a.split("%")[0]);
  if (v === 4) return a;
  if (v !== 6) return "invalid";
  return (
    expand6(a)
      .slice(0, 4)
      .map((x) => parseInt(x, 16).toString(16))
      .join(":") + "::/64"
  );
}

/** Client address for rate limits (see PROXY_PEERS). */
export function clientIp(req: Pick<IncomingMessage, "headers" | "socket">): string {
  const peer = req.socket?.remoteAddress || "";
  if (!PROXY_PEERS.has(peer)) return addressBucket(peer || "unknown");
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : header || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // No header: a local tool talking to the relay directly.
  if (!hops.length) return addressBucket(peer);
  return addressBucket(hops[hops.length - 1]);
}
