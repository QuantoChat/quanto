import { departed, noteDeparted, seenVersion, noteVersion } from "./departures";
import {
  verify,
  sign,
  hash,
  type Identity,
  type Contact,
  type Card,
} from "./crypto";
export type Group = {
  id: string;
  name: string;
  owner: string;
  created: number;
  /** Signature over the roster: groupBody (version 0) or rosterBody (version 1+). */
  proof: string;
  /** Group description (version 1+). */
  about?: string;
  /** Roster version; 0 = the original owner-signed invitation list. */
  version?: number;
  /** Who signed this roster version: the owner or an owner-certified admin. */
  signer?: string | null;
  admins?: string[];
  /** Owner signature over adminsBody(id, admins). */
  adminsProof?: string | null;
  /** Relay hint: newest stored message for this member (sequence and claimed time). */
  last?: { seq: number; time: number | null } | null;
  members: {
    id: string;
    state: "active" | "invited" | "left";
    /** Member-signed memberStateBody for "active"/"left"; null for the owner and legacy rows. */
    proof?: string | null;
  }[];
};
/** A member signs their own join ("active") or leave ("left"). The relay cannot forge either. */
export const memberStateBody = (
  room: string,
  member: string,
  state: "active" | "left",
) => ({ domain: "quanto.group.member.v1", room, member, state });
/**
 * Members a sender should encrypt to: the owner (whose roster signature is their join) and
 * members with a valid signed join. A valid signed leave always removes a member.
 * Limitation: a malicious relay can withhold a leave proof it has seen.
 */
export function activeMembers(g: Group, cards: Card[]): string[] {
  // Remember every validly signed leave, then never trust a later "active" for that member.
  const left = g.members
    .filter((m) => {
      const card = cards.find((c) => c.id === m.id);
      return (
        m.state === "left" &&
        !!card &&
        typeof m.proof === "string" &&
        verify(card, memberStateBody(g.id, m.id, "left"), m.proof)
      );
    })
    .map((m) => m.id);
  noteDeparted("group", g.id, left);
  const gone = departed("group", g.id);
  return g.members
    .filter((m) => {
      const card = cards.find((c) => c.id === m.id);
      if (!card || m.state !== "active" || gone.has(m.id)) return false;
      if (m.id === g.owner && !m.proof) return true;
      return (
        typeof m.proof === "string" &&
        verify(card, memberStateBody(g.id, m.id, "active"), m.proof)
      );
    })
    .map((m) => m.id)
    .sort();
}
/** Commitment to a group message plaintext. Content must carry a random group.salt. */
export const groupCommit = (content: unknown) =>
  hash({ domain: "quanto.group.commit.v1", content });
export const batchBody = (room: string, batch: string, commit: string) => ({
  domain: "quanto.group.batch.v1",
  room,
  batch,
  commit,
});
export const groupSalt = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
/**
 * Checks that a decrypted group message matches the sender-signed batch commitment the relay
 * serves identically to every member. Detects a sender giving members different text.
 */
export function checkGroupCommit(
  sender: Card,
  room: string,
  content: { group?: { batch: string; salt?: string } },
  commit: unknown,
  commitProof: unknown,
) {
  if (commit === undefined && commitProof === undefined && !content.group?.salt)
    return "legacy" as const;
  if (
    typeof commit !== "string" ||
    typeof commitProof !== "string" ||
    !content.group?.salt ||
    groupCommit(content) !== commit ||
    !verify(sender, batchBody(room, content.group.batch, commit), commitProof)
  )
    throw Error("Group message commitment rejected.");
  return "checked" as const;
}
/** True when text is a Quanto call-signal payload (must never be shown as a chat message). */
export function isCallSignalText(text: string) {
  try {
    return JSON.parse(text)?.protocol === "quanto.call.v1";
  } catch {
    return false;
  }
}
export function groupBody(
  g: Pick<Group, "id" | "name" | "owner">,
  members: string[],
) {
  return {
    domain: "quanto.group.v1",
    id: g.id,
    name: g.name,
    owner: g.owner,
    members: [...members].sort(),
  };
}
/** Largest roster, counting invited and departed members. */
export const GROUP_MAX = 50;
/** Owner-signed list of admins. Admins may rename, describe, add and remove non-admin members. */
export const adminsBody = (room: string, admins: string[]) => ({
  domain: "quanto.group.admins.v1",
  room,
  admins: [...admins].sort(),
});
export const groupDeleteBody = (room: string) => ({
  domain: "quanto.group.delete.v1",
  room,
});
export type RosterHead = Pick<Group, "id" | "name" | "owner" | "proof"> & {
  about?: string;
  version?: number;
  signer?: string | null;
  admins?: string[];
  adminsProof?: string | null;
};
/** Version 1+ roster: every change is a new version signed by the owner or an admin. */
export function rosterBody(g: Omit<RosterHead, "proof" | "adminsProof">, members: string[]) {
  return {
    domain: "quanto.group.v2",
    id: g.id,
    name: g.name,
    about: g.about || "",
    owner: g.owner,
    admins: [...(g.admins || [])].sort(),
    members: [...members].sort(),
    version: g.version,
    signer: g.signer,
  };
}
/**
 * Checks who signed a roster and that they were allowed to. Version 0 must be signed by the
 * owner. Version 1+ may be signed by the owner or by an admin the owner certified.
 * Transition rules (admins cannot remove admins, versions only increase) are enforced by the
 * relay; this browser additionally refuses versions older than one it already accepted.
 */
export function rosterValid(
  g: RosterHead,
  members: string[],
  cardOf: (id: string) => Card | undefined,
) {
  const owner = cardOf(g.owner);
  if (!owner || !members.includes(g.owner) || typeof g.proof !== "string") return false;
  if (!g.version) return verify(owner, groupBody(g, members), g.proof);
  const admins = g.admins || [];
  if (
    !Number.isSafeInteger(g.version) ||
    g.version < 1 ||
    typeof g.signer !== "string" ||
    !Array.isArray(admins) ||
    new Set(admins).size !== admins.length ||
    admins.some((a) => a === g.owner || !members.includes(a))
  )
    return false;
  if (
    admins.length &&
    (typeof g.adminsProof !== "string" ||
      !verify(owner, adminsBody(g.id, admins), g.adminsProof))
  )
    return false;
  if (g.signer !== g.owner && !admins.includes(g.signer)) return false;
  const signer = cardOf(g.signer);
  return !!signer && verify(signer, rosterBody(g, members), g.proof);
}
export const rosterDigest = (g: RosterHead, members: string[]) =>
  hash(g.version ? rosterBody(g, members) : groupBody(g, members));
/** Signs the next roster version. Only the owner may change the admin list. */
export function updateRoster(
  i: Identity,
  g: Group,
  change: { name?: string; about?: string; members?: string[]; admins?: string[] },
) {
  const members = [...new Set(change.members ?? g.members.map((m) => m.id))].sort();
  const before = [...(g.admins || [])].sort();
  const admins = [...new Set(change.admins ?? before)]
    .filter((a) => members.includes(a) && a !== g.owner)
    .sort();
  const next = {
    id: g.id,
    name: (change.name ?? g.name).trim(),
    about: (change.about ?? g.about ?? "").trim(),
    owner: g.owner,
    admins,
    version: (g.version || 0) + 1,
    signer: i.card.id,
  };
  const same = JSON.stringify(admins) === JSON.stringify(before);
  return {
    room: g.id,
    ...next,
    members,
    adminsProof: admins.length
      ? same && g.adminsProof
        ? g.adminsProof
        : sign(i, adminsBody(g.id, admins))
      : null,
    proof: sign(i, rosterBody(next, members)),
  };
}
/** Owner or admin per the (already verified) roster. */
export const groupRole = (g: Group, id: string) =>
  id === g.owner ? "owner" : (g.admins || []).includes(id) ? "admin" : "member";
export function createGroup(i: Identity, name: string, members: string[]) {
  const g = {
    id: crypto.randomUUID(),
    name: name.trim(),
    owner: i.card.id,
    members: [...new Set([i.card.id, ...members])].sort(),
  };
  return { ...g, proof: sign(i, groupBody(g, g.members)) };
}
export function groupCards(g: Group, i: Identity, contacts: Contact[]): Card[] {
  if (
    !g ||
    !Array.isArray(g.members) ||
    g.members.length < (g.version ? 1 : 2) ||
    g.members.length > GROUP_MAX ||
    new Set(g.members.map((m) => m.id)).size !== g.members.length ||
    !g.members.some((m) => m.id === i.card.id)
  )
    throw Error("Invalid group membership.");
  const cards = g.members.map((m) => {
    if (!["active", "invited", "left"].includes(m.state))
      throw Error("Invalid member state.");
    if (m.id === i.card.id) return i.card;
    const c = contacts.find((c) => c.card.id === m.id);
    if (!c)
      throw Error(
        "Loading this member’s contact card. Try again in a moment.",
      );
    return c.card;
  });
  if (
    !rosterValid(
      g,
      g.members.map((m) => m.id),
      (id) => cards.find((c) => c.id === id),
    )
  )
    throw Error("Group membership signature rejected.");
  if ((g.version || 0) < seenVersion(g.id))
    throw Error(
      "This group’s member list is older than one this device already accepted. The relay may be replaying an old version.",
    );
  noteVersion(g.id, g.version || 0);
  return cards;
}
export const groupDigest = (g: Group) =>
  rosterDigest(
    g,
    g.members.map((m) => m.id),
  );
export type CallSignal = {
  protocol: "quanto.call.v1";
  call: string;
  type: "offer" | "answer" | "end";
  video: boolean;
  sdp?: string;
  time: number;
};
export function parseSignal(text: string): CallSignal {
  const s = JSON.parse(text);
  if (
    s?.protocol !== "quanto.call.v1" ||
    typeof s.call !== "string" ||
    !/^[a-f0-9-]{36}$/.test(s.call) ||
    !["offer", "answer", "end"].includes(s.type) ||
    typeof s.video !== "boolean" ||
    !Number.isSafeInteger(s.time) ||
    Math.abs(Date.now() - s.time) > 120000 ||
    (s.type !== "end" && (typeof s.sdp !== "string" || s.sdp.length > 11000))
  )
    throw Error("Invalid call signal.");
  return s;
}
