import { useEffect, useState } from "react";
import { api } from "./api";
import { excerpt } from "./features";
import {
  decryptMessage,
  validateCard,
  type Card,
  type Contact,
  type Content,
  type Envelope,
  type Identity,
} from "./crypto";
import {
  rosterValid,
  rosterDigest,
  groupDigest,
  checkGroupCommit,
  isCallSignalText,
  type Group,
  type RosterHead,
} from "./social";

/**
 * Older roster versions this browser verified, per group: digest -> member ids.
 * A message is accepted under the roster it was sent with, as long as that roster carries a
 * valid owner/admin signature and listed the sender. Kept in memory only.
 */
const known = new Map<string, Map<string, string[]>>();
const tried = new Map<string, Set<string>>();
const loading = new Map<string, Promise<void>>();
const cardCache = new Map<string, Card>();

export async function cardFor(
  identity: Identity,
  id: string,
  contacts: Contact[],
): Promise<Card | undefined> {
  if (id === identity.card.id) return identity.card;
  const c = contacts.find((x) => x.card.id === id)?.card || cardCache.get(id);
  if (c) return c;
  try {
    const r = await api(identity, "contact", { id });
    const card = await validateCard(r.card);
    if (card.id === id) {
      cardCache.set(id, card);
      return card;
    }
  } catch {}
  return undefined;
}

async function loadHistory(identity: Identity, room: string, contacts: Contact[]) {
  const r = await api(identity, "group-history", { room });
  const map = known.get(room) || new Map<string, string[]>();
  for (const s of (r.rosters || []) as (RosterHead & { members: unknown })[]) {
    try {
      if (s?.id !== room || !Array.isArray(s.members)) continue;
      const ids = s.members.filter((x): x is string => typeof x === "string");
      const cards = new Map<string, Card>();
      for (const id of new Set([s.owner, s.signer || s.owner])) {
        const c = await cardFor(identity, id, contacts);
        if (c) cards.set(id, c);
      }
      if (rosterValid(s, ids, (id) => cards.get(id))) map.set(rosterDigest(s, ids), ids);
    } catch {}
  }
  known.set(room, map);
}

/** True when `digest` names a verified roster of this group that included `sender`. */
export async function groupContextOK(
  identity: Identity,
  g: Group,
  digest: unknown,
  sender: string,
  contacts: Contact[],
) {
  if (typeof digest !== "string") return false;
  if (digest === groupDigest(g)) return g.members.some((m) => m.id === sender);
  const seen = tried.get(g.id) || new Set<string>();
  tried.set(g.id, seen);
  if (!known.get(g.id)?.has(digest) && !seen.has(digest) && seen.size < 500) {
    seen.add(digest);
    let p = loading.get(g.id);
    if (!p) {
      p = loadHistory(identity, g.id, contacts).finally(() => loading.delete(g.id));
      loading.set(g.id, p);
    }
    try {
      await p;
    } catch {}
  }
  return !!known.get(g.id)?.get(digest)?.includes(sender);
}

export type Preview = { seq: number; text: string; from: string; time: number };
/** Decrypted previews stay in memory for this tab only; nothing is written to disk. */
const previews = new Map<string, Preview>();

/** Newest readable message per group, fetched only when the relay's sequence hint moves. */
export function useGroupPreviews(
  identity: Identity,
  rooms: Group[],
  contacts: Contact[],
) {
  const [, setTick] = useState(0);
  const want = rooms
    .filter(
      (g) =>
        g.last &&
        g.members.find((m) => m.id === identity.card.id)?.state === "active" &&
        previews.get(g.id)?.seq !== g.last.seq,
    )
    .map((g) => g.id + ":" + g.last!.seq)
    .join(",");
  useEffect(() => {
    if (!want) return;
    let stop = false;
    void (async () => {
      for (const g of rooms) {
        if (stop) return;
        if (!g.last || previews.get(g.id)?.seq === g.last.seq) continue;
        if (g.members.find((m) => m.id === identity.card.id)?.state !== "active") continue;
        try {
          const r = await api(identity, "group-last", { room: g.id });
          let found: Preview | null = null;
          for (const item of (r.messages || []) as {
            seq: number;
            envelope: Envelope;
            commit?: unknown;
            commitProof?: unknown;
          }[]) {
            try {
              const sender = await cardFor(identity, item.envelope.from, contacts);
              if (!sender) continue;
              const c: Content = await decryptMessage(identity, sender, item.envelope);
              if (
                c.group?.id !== g.id ||
                !(await groupContextOK(identity, g, c.group.digest, sender.id, contacts))
              )
                continue;
              checkGroupCommit(sender, g.id, c, item.commit, item.commitProof);
              if (c.edit || c.del || c.pin || c.react || c.vote) continue;
              if (c.text && isCallSignalText(c.text)) continue;
              const text = excerpt(c);
              if (!text) continue;
              found = { seq: g.last.seq, text, from: sender.id, time: item.envelope.time };
              break;
            } catch {}
          }
          previews.set(
            g.id,
            found || { seq: g.last.seq, text: "", from: "", time: g.last.time || 0 },
          );
          if (!stop) setTick((n) => n + 1);
        } catch {}
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
  return (id: string) => previews.get(id);
}

export function clockLabel(t: number) {
  if (!t) return "";
  const d = new Date(t),
    now = new Date();
  if (d.toDateString() === now.toDateString())
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = (now.getTime() - d.getTime()) / 86400000;
  if (days < 6) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}
