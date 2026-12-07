import { isControl, type Content, type Envelope } from "./crypto";

export type Msg = { envelope: Envelope; content: Content; pending?: boolean };
/**
 * What must be erased from this device: messages their author deleted for everyone, and
 * disappearing messages past their time. Returns the same array when nothing goes.
 */
export function pruneGone<T extends Msg>(msgs: T[], now = Date.now()): T[] {
  const author = new Map<string, string>();
  for (const m of msgs) if (!isControl(m.content)) author.set(lid(m), m.envelope.from);
  const deleted = new Set<string>();
  for (const m of msgs) {
    const d = m.content.del;
    if (d && author.get(d.id) === m.envelope.from) deleted.add(d.id);
  }
  const out = msgs.filter((m) => {
    if (isControl(m.content)) return true;
    if (deleted.has(lid(m))) return false;
    const ttl = m.content.ttl;
    return !(ttl && m.envelope.time + ttl * 1000 <= now);
  });
  return out.length === msgs.length ? msgs : out;
}
/** Logical message id: a group batch is one message for every member. */
export const lid = (m: Msg) => m.content.group?.batch ?? m.envelope.id;
/** Plain text for previews: formatting markers removed, spoilers masked. */
export const plain = (t: string) =>
  t
    .replace(/\|\|([\s\S]+?)\|\|/g, (_, x: string) => "░".repeat(Math.min(8, x.length)))
    .replace(/```([\s\S]+?)```/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
    .replace(/__([\s\S]+?)__/g, "$1")
    .replace(/(?<![\w*])_(?!\s)([^_\n]+?)_(?!\w)/g, "$1")
    .replace(/~~([\s\S]+?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
export const excerpt = (c: Content) =>
  (c.poll
    ? "📊 " + c.poll.q
    : c.voice
      ? "🎤 Voice message"
      : plain(c.text) || (c.file ? "📎 " + c.file.name : "")
  ).slice(0, 140);

export type ReactionSummary = { emoji: string; count: number; mine: boolean };
export type PollState = {
  counts: number[];
  mine: number[];
  voters: number;
};
export type View = {
  id: string;
  m: Msg;
  own: boolean;
  text: string;
  edited: boolean;
  reactions: ReactionSummary[];
  poll?: PollState;
  /** The quoted message as it is now, if it is still visible. */
  replyTo?: { id: string; from: string; text: string; gone: boolean };
  expiresAt?: number;
};
export type Folded = { items: View[]; pinned: View[]; byId: Map<string, View> };

/**
 * Folds control messages (edit, delete, pin, reaction, vote) into the messages they target.
 * Only a message's own author may edit or delete it. Disappearing messages vanish at expiry.
 */
export function fold(msgs: Msg[], me: string, now = Date.now()): Folded {
  const sorted = [...msgs].sort((a, b) => a.envelope.time - b.envelope.time);
  const base = new Map<string, Msg>(),
    order: string[] = [];
  for (const m of sorted) {
    if (isControl(m.content)) continue;
    const id = lid(m);
    if (!base.has(id)) {
      base.set(id, m);
      order.push(id);
    }
  }
  const edits = new Map<string, string>(),
    deleted = new Set<string>(),
    pins = new Map<string, { on: boolean; time: number }>(),
    reacts = new Map<string, Map<string, string>>(),
    votes = new Map<string, Map<string, number[]>>();
  for (const m of sorted) {
    const c = m.content,
      from = m.envelope.from;
    if (c.edit) {
      const t = base.get(c.edit.id);
      if (t && t.envelope.from === from && !t.content.poll)
        edits.set(c.edit.id, c.edit.text);
    }
    if (c.del) {
      const t = base.get(c.del.id);
      if (t && t.envelope.from === from) deleted.add(c.del.id);
    }
    if (c.pin && base.has(c.pin.id))
      pins.set(c.pin.id, { on: c.pin.on, time: m.envelope.time });
    if (c.react && base.has(c.react.id)) {
      let r = reacts.get(c.react.id);
      if (!r) reacts.set(c.react.id, (r = new Map()));
      if (c.react.emoji) r.set(from, c.react.emoji);
      else r.delete(from);
    }
    if (c.vote) {
      const t = base.get(c.vote.id);
      if (t?.content.poll) {
        const n = t.content.poll.opts.length;
        let opts = [...new Set(c.vote.opts)].filter((o) => o < n);
        if (!t.content.poll.multi) opts = opts.slice(0, 1);
        let v = votes.get(c.vote.id);
        if (!v) votes.set(c.vote.id, (v = new Map()));
        if (opts.length) v.set(from, opts);
        else v.delete(from);
      }
    }
  }
  const expiry = (m: Msg) =>
    m.content.ttl ? m.envelope.time + m.content.ttl * 1000 : undefined;
  const gone = (id: string) => {
    const m = base.get(id);
    if (!m || deleted.has(id)) return true;
    const e = expiry(m);
    return !!e && e <= now;
  };
  const byId = new Map<string, View>();
  const items: View[] = [];
  for (const id of order) {
    if (gone(id)) continue;
    const m = base.get(id)!;
    const r = reacts.get(id);
    const tally = new Map<string, ReactionSummary>();
    if (r)
      for (const [who, emoji] of r) {
        const s = tally.get(emoji) || { emoji, count: 0, mine: false };
        s.count++;
        if (who === me) s.mine = true;
        tally.set(emoji, s);
      }
    let poll: PollState | undefined;
    if (m.content.poll) {
      const counts = m.content.poll.opts.map(() => 0);
      const v = votes.get(id);
      if (v) for (const opts of v.values()) for (const o of opts) counts[o]++;
      poll = { counts, mine: v?.get(me) || [], voters: v?.size || 0 };
    }
    const q = m.content.reply;
    const target = q ? base.get(q.id) : undefined;
    const view: View = {
      id,
      m,
      own: m.envelope.from === me,
      text: edits.get(id) ?? m.content.text,
      edited: edits.has(id),
      reactions: [...tally.values()].sort((a, b) => b.count - a.count),
      poll,
      replyTo: q
        ? {
            id: q.id,
            from: target?.envelope.from ?? q.from,
            text:
              target && !gone(q.id)
                ? excerpt({
                    ...target.content,
                    text: edits.get(q.id) ?? target.content.text,
                  })
                : q.text,
            gone: gone(q.id),
          }
        : undefined,
      expiresAt: expiry(m),
    };
    byId.set(id, view);
    items.push(view);
  }
  const pinned = [...pins.entries()]
    .filter(([id, p]) => p.on && byId.has(id))
    .sort((a, b) => b[1].time - a[1].time)
    .map(([id]) => byId.get(id)!);
  return { items, pinned, byId };
}

/** The next time a visible disappearing message expires, to schedule a re-render. */
export const nextExpiry = (items: View[], now = Date.now()) =>
  items.reduce<number | undefined>(
    (min, v) =>
      v.expiresAt && v.expiresAt > now && (!min || v.expiresAt < min)
        ? v.expiresAt
        : min,
    undefined,
  );

export const TIMERS: { label: string; s: number }[] = [
  { label: "Off", s: 0 },
  { label: "30 seconds", s: 30 },
  { label: "5 minutes", s: 300 },
  { label: "1 hour", s: 3600 },
  { label: "1 day", s: 86400 },
  { label: "1 week", s: 604800 },
];
export const timerLabel = (s: number) =>
  TIMERS.find((t) => t.s === s)?.label ||
  (s < 3600 ? Math.round(s / 60) + " min" : Math.round(s / 3600) + " h");

/** Per-chat preferences kept on this device (disappearing timer). */
export function chatPref(chat: string) {
  try {
    return JSON.parse(localStorage.getItem("quanto.chat." + chat) || "{}") as {
      ttl?: number;
    };
  } catch {
    return {};
  }
}
export function setChatPref(chat: string, v: { ttl?: number }) {
  localStorage.setItem(
    "quanto.chat." + chat,
    JSON.stringify({ ...chatPref(chat), ...v }),
  );
}

export function lastSeen(p?: { seen: number | null; online: boolean }) {
  if (!p) return "";
  if (p.online) return "online";
  if (!p.seen) return "last seen recently";
  const d = Date.now() - p.seen;
  if (d < 3600000) return `last seen ${Math.max(1, Math.round(d / 60000))} min ago`;
  const t = new Date(p.seen);
  const today = new Date();
  if (t.toDateString() === today.toDateString())
    return (
      "last seen at " +
      t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    );
  return (
    "last seen " +
    t.toLocaleDateString([], { month: "short", day: "numeric" })
  );
}
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🔥"];
