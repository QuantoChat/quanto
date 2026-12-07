import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { verifyMessage, type Address, type Hex } from "viem";
import { validBlobRef, INLINE_MAX_BYTES, type FileRef } from "./fileRef";
import { validatePay, type Pay } from "./payments/types";

const enc = new TextEncoder(),
  dec = new TextDecoder();
export const bytes = (s: string) => enc.encode(s);
export const b64 = (a: Uint8Array) => {
  let s = "";
  for (let i = 0; i < a.length; i += 8192)
    s += String.fromCharCode(...a.subarray(i, i + 8192));
  return btoa(s);
};
export const un64 = (s: string) => {
  if (typeof s !== "string" || s.length > 5000000)
    throw Error("Invalid encoded data");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return (
    "{" +
    // Undefined values are omitted, exactly as JSON transport drops them, so a signed
    // object and its JSON-decoded copy always canonicalize identically.
    Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map(
        (k) =>
          JSON.stringify(k) +
          ":" +
          canonical((v as Record<string, unknown>)[k]),
      )
      .join(",") +
    "}"
  );
}
export const hash = (v: unknown) =>
  Array.from(sha256(bytes(canonical(v))), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
export const random = () => crypto.randomUUID();
export type WalletLink = { address: Address; signature: Hex };
export type Card = {
  v: 1;
  id: string;
  name: string;
  handle?: string;
  avatar?: string;
  /** Signed profile time (ms). The relay refuses to replace a newer card with an older one. */
  updated?: number;
  kem: string;
  sign: string;
  wallet: WalletLink | null;
  proof: string;
};
export type Identity = { card: Card; kemSecret: string; signSecret: string };
/** `request`: someone not yet added who messaged you (shown as a message request). */
export type Contact = {
  card: Card;
  verified: boolean;
  request?: boolean;
  /** Chat deleted up to this time (ms); older messages stay hidden. */
  cleared?: number;
};
export type Profile = {
  identity: Identity;
  contacts: Contact[];
  /** Encrypted revision counter. Clients refuse a relay copy older than one already seen. */
  rev?: number;
};
/** Removes control and bidirectional-override characters from names shown to people. */
export const sanitizeName = (s: string) =>
  String(s).replace(
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    "",
  );
export type Content = {
  text: string;
  forwarded?: boolean;
  group?: { id: string; digest: string; batch: string; salt?: string };
  channel?: { id: string; post: string };
  /** Inline bytes (`data`) or an encrypted relay blob reference (`blob`). */
  file?: FileRef;
  /** Quoted message: logical id, original author and a short excerpt. */
  reply?: { id: string; from: string; text: string };
  /** Replaces the text of the sender's own earlier message. */
  edit?: { id: string; text: string };
  /** Removes the sender's own earlier message for everyone. */
  del?: { id: string };
  /** Deletes this whole direct chat, on both sides, up to this message. */
  clear?: true;
  /** Pins or unpins a message in this conversation. */
  pin?: { id: string; on: boolean };
  /** One reaction per person per message; an empty emoji removes it. */
  react?: { id: string; emoji: string };
  poll?: { q: string; opts: string[]; multi: boolean };
  vote?: { id: string; opts: number[] };
  /** Disappearing message: seconds after sending. */
  ttl?: number;
  /** Voice message duration (ms); the audio itself is in file. */
  voice?: { ms: number };
  /** Sent without a notification. */
  silent?: boolean;
  /** In-chat crypto payment item (direct chats only). */
  pay?: Pay;
};
const LID = /^[a-f0-9-]{36}$/;
/** Control-only content (edit, delete, pin, reaction, vote) carries no text of its own. */
export const isControl = (c: Content) =>
  !!(c.edit || c.del || c.pin || c.react || c.vote || c.clear);
export type Box = { kem: string; nonce: string; cipher: string };
export type Envelope = {
  v: 1;
  id: string;
  from: string;
  to: string;
  time: number;
  recipient: Box;
  sender: Box;
  signature: string;
};
export type RequestBody = {
  v: 1;
  id: string;
  action: string;
  nonce: string;
  time: number;
  data: unknown;
  signature: string;
};
export const fingerprint = (id: string) =>
  id
    .toUpperCase()
    .match(/.{1,4}/g)
    ?.join(" ") || id;
const cardBody = (c: Card) => ({
  v: c.v,
  id: c.id,
  name: c.name,
  kem: c.kem,
  sign: c.sign,
  wallet: c.wallet,
  ...(c.handle ? { handle: c.handle } : {}),
  ...(c.avatar ? { avatar: c.avatar } : {}),
  ...(c.updated !== undefined ? { updated: c.updated } : {}),
});
export const walletMessage = (id: string) =>
  "Quanto identity link v1\nIdentity: " +
  id +
  "\nThis links this Ethereum address to a Quanto public identity. It authorizes no transaction, spending, or key recovery.";
export function createIdentity(name: string): Identity {
  if (!name.trim() || name.trim().length > 40)
    throw Error("Use a name between 1 and 40 characters.");
  const kem = ml_kem768.keygen(),
    sig = ml_dsa65.keygen();
  const pub = { kem: b64(kem.publicKey), sign: b64(sig.publicKey) };
  const card: Card = {
    v: 1,
    id: hash({ domain: "quanto.identity.v1", ...pub }),
    name: name.trim(),
    ...pub,
    wallet: null,
    proof: "",
  };
  const identity = {
    card,
    kemSecret: b64(kem.secretKey),
    signSecret: b64(sig.secretKey),
  };
  card.proof = sign(identity, {
    domain: "quanto.card.v1",
    card: cardBody(card),
  });
  return identity;
}
export function sign(i: Identity, v: unknown) {
  return b64(ml_dsa65.sign(bytes(canonical(v)), un64(i.signSecret)));
}
export function verify(c: Card, v: unknown, sig: string) {
  try {
    return ml_dsa65.verify(un64(sig), bytes(canonical(v)), un64(c.sign));
  } catch {
    return false;
  }
}
export async function validateCard(c: Card): Promise<Card> {
  if (
    !c ||
    c.v !== 1 ||
    typeof c.name !== "string" ||
    !c.name.trim() ||
    c.name.length > 40 ||
    !c.kem ||
    !c.sign
  )
    throw Error("This is not a Quanto contact card.");
  if (
    c.handle !== undefined &&
    (typeof c.handle !== "string" || !/^[a-z][a-z0-9_]{3,23}$/.test(c.handle))
  )
    throw Error(
      "Use 4–24 lowercase letters, numbers or underscores for your handle.",
    );
  if (
    c.avatar !== undefined &&
    (typeof c.avatar !== "string" ||
      c.avatar.length > 12000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(c.avatar))
  )
    throw Error("Invalid profile image.");
  if (
    c.updated !== undefined &&
    (!Number.isSafeInteger(c.updated) ||
      c.updated <= 0 ||
      c.updated > Date.now() + 600000)
  )
    throw Error("Invalid profile time.");
  if (un64(c.kem).length !== 1184 || un64(c.sign).length !== 1952)
    throw Error("Invalid identity keys.");
  if (
    c.id !== hash({ domain: "quanto.identity.v1", kem: c.kem, sign: c.sign }) ||
    !verify(c, { domain: "quanto.card.v1", card: cardBody(c) }, c.proof)
  )
    throw Error("Contact card signature is invalid.");
  if (
    c.wallet &&
    !(await verifyMessage({
      address: c.wallet.address,
      message: walletMessage(c.id),
      signature: c.wallet.signature,
    }))
  )
    throw Error("Ethereum link signature is invalid.");
  return c;
}
export async function linkWallet(
  i: Identity,
  wallet: WalletLink,
): Promise<Identity> {
  const card = { ...i.card, wallet, updated: Date.now(), proof: "" };
  card.proof = sign(i, { domain: "quanto.card.v1", card: cardBody(card) });
  await validateCard(card);
  return { ...i, card };
}
export async function updateProfile(
  i: Identity,
  changes: { name: string; handle?: string; avatar?: string },
): Promise<Identity> {
  const card: Card = { ...i.card, ...changes, updated: Date.now(), proof: "" };
  if (!card.handle) delete card.handle;
  if (!card.avatar) delete card.avatar;
  card.proof = sign(i, { domain: "quanto.card.v1", card: cardBody(card) });
  await validateCard(card);
  return { ...i, card };
}
async function aes(secret: Uint8Array, aad: Uint8Array) {
  const material = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: sha256(aad),
      info: bytes("quanto.message.aes256.v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
const header = (e: Pick<Envelope, "v" | "id" | "from" | "to" | "time">) => ({
  v: e.v,
  id: e.id,
  from: e.from,
  to: e.to,
  time: e.time,
});
async function seal(
  content: Content,
  card: Card,
  aad: Uint8Array,
): Promise<Box> {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(un64(card.kem));
  try {
    const key = await aes(sharedSecret, aad),
      nonce = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: new Uint8Array(aad) },
      key,
      bytes(JSON.stringify(content)),
    );
    return {
      kem: b64(cipherText),
      nonce: b64(nonce),
      cipher: b64(new Uint8Array(cipher)),
    };
  } finally {
    sharedSecret.fill(0);
  }
}
export async function encryptMessage(
  i: Identity,
  to: Card,
  content: Content,
  /** Envelope time; a future time is used only for relay-scheduled delivery. */
  time = Date.now(),
): Promise<Envelope> {
  await validateCard(to);
  validateContent(content);
  const h = {
    v: 1 as const,
    id: random(),
    from: i.card.id,
    to: to.id,
    time,
  };
  const recipient = await seal(
    content,
    to,
    bytes(canonical({ domain: "quanto.recipient.v1", ...h })),
  );
  const sender = await seal(
    content,
    i.card,
    bytes(canonical({ domain: "quanto.sender.v1", ...h })),
  );
  const e = { ...h, recipient, sender, signature: "" };
  e.signature = sign(i, {
    domain: "quanto.envelope.v1",
    ...h,
    recipient,
    sender,
  });
  return e;
}
export function verifyEnvelope(e: Envelope, sender: Card) {
  if (
    !e ||
    e.v !== 1 ||
    e.from !== sender.id ||
    !/^[-0-9a-f]{36}$/.test(e.id) ||
    !Number.isSafeInteger(e.time) ||
    !/^([0-9a-f]{64})$/.test(e.to)
  )
    return false;
  for (const box of [e.recipient, e.sender]) {
    if (!box || typeof box.cipher !== "string" || box.cipher.length > 500000)
      return false;
    try {
      if (
        un64(box.kem).length !== 1088 ||
        un64(box.nonce).length !== 12 ||
        un64(box.cipher).length < 16
      )
        return false;
    } catch {
      return false;
    }
  }
  return verify(
    sender,
    {
      domain: "quanto.envelope.v1",
      ...header(e),
      recipient: e.recipient,
      sender: e.sender,
    },
    e.signature,
  );
}
export async function decryptMessage(
  i: Identity,
  sender: Card,
  e: Envelope,
): Promise<Content> {
  if (!verifyEnvelope(e, sender)) throw Error("Message signature rejected.");
  if (i.card.id !== e.to && i.card.id !== e.from)
    throw Error("This message is not addressed to you.");
  const own = i.card.id === e.from,
    box = own ? e.sender : e.recipient;
  const aad = bytes(
    canonical({
      domain: own ? "quanto.sender.v1" : "quanto.recipient.v1",
      ...header(e),
    }),
  );
  const shared = ml_kem768.decapsulate(un64(box.kem), un64(i.kemSecret));
  try {
    const key = await aes(shared, aad);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: un64(box.nonce), additionalData: aad },
      key,
      un64(box.cipher),
    );
    const content = JSON.parse(dec.decode(plain));
    validateContent(content);
    return content;
  } finally {
    shared.fill(0);
  }
}
export function validateContent(c: Content) {
  if (c?.forwarded !== undefined && typeof c.forwarded !== "boolean")
    throw Error("Invalid forwarding metadata.");
  if (
    c?.channel &&
    (typeof c.channel.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(c.channel.id) ||
      typeof c.channel.post !== "string" ||
      !/^[a-f0-9-]{36}$/.test(c.channel.post))
  )
    throw Error("Invalid channel context.");

  if (
    c?.group &&
    (typeof c.group.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(c.group.id) ||
      typeof c.group.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(c.group.digest) ||
      typeof c.group.batch !== "string" ||
      !/^[a-f0-9-]{36}$/.test(c.group.batch) ||
      (c.group.salt !== undefined &&
        (typeof c.group.salt !== "string" ||
          !/^[a-f0-9]{32}$/.test(c.group.salt))))
  )
    throw Error("Invalid group context.");
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.length <= max;
  if (
    c?.reply !== undefined &&
    (!LID.test(c.reply?.id) ||
      !/^[a-f0-9]{64}$/.test(c.reply?.from) ||
      !str(c.reply?.text, 300))
  )
    throw Error("Invalid reply.");
  if (
    c?.edit !== undefined &&
    (!LID.test(c.edit?.id) || !str(c.edit?.text, 12000) || !c.edit.text.trim())
  )
    throw Error("Invalid edit.");
  if (c?.del !== undefined && !LID.test(c.del?.id))
    throw Error("Invalid delete.");
  if (c?.clear !== undefined && c.clear !== true)
    throw Error("Invalid chat deletion.");
  if (
    c?.pin !== undefined &&
    (!LID.test(c.pin?.id) || typeof c.pin.on !== "boolean")
  )
    throw Error("Invalid pin.");
  if (
    c?.react !== undefined &&
    (!LID.test(c.react?.id) || !str(c.react?.emoji, 16))
  )
    throw Error("Invalid reaction.");
  if (
    c?.poll !== undefined &&
    (!str(c.poll?.q, 300) ||
      !c.poll.q.trim() ||
      typeof c.poll.multi !== "boolean" ||
      !Array.isArray(c.poll.opts) ||
      c.poll.opts.length < 2 ||
      c.poll.opts.length > 10 ||
      c.poll.opts.some((o) => !str(o, 100) || !o.trim()))
  )
    throw Error("Invalid poll.");
  if (
    c?.vote !== undefined &&
    (!LID.test(c.vote?.id) ||
      !Array.isArray(c.vote.opts) ||
      c.vote.opts.length > 10 ||
      c.vote.opts.some((o) => !Number.isInteger(o) || o < 0 || o > 9))
  )
    throw Error("Invalid vote.");
  if (
    c?.ttl !== undefined &&
    (!Number.isInteger(c.ttl) || c.ttl < 5 || c.ttl > 31 * 86400)
  )
    throw Error("Invalid timer.");
  if (
    c?.voice !== undefined &&
    (!Number.isInteger(c.voice?.ms) || c.voice.ms < 0 || c.voice.ms > 3600000)
  )
    throw Error("Invalid voice message.");
  if (c?.silent !== undefined && typeof c.silent !== "boolean")
    throw Error("Invalid flag.");
  if (c?.pay !== undefined) {
    validatePay(c.pay);
    if (c.group || c.channel || c.file || c.poll || isControl(c))
      throw Error("Invalid payment message.");
  }
  if (bytes(JSON.stringify(c)).length > 360000)
    throw Error(
      "Message and attachment together are too large. Shorten the message or choose a smaller file.",
    );
  if (
    !c ||
    typeof c.text !== "string" ||
    c.text.length > 12000 ||
    (!c.text.trim() && !c.file && !c.poll && !isControl(c))
  )
    throw Error("Write a message or attach a file (up to 256 KB).");
  if (
    c.file &&
    (typeof c.file.name !== "string" ||
      c.file.name.length > 180 ||
      typeof c.file.type !== "string" ||
      c.file.type.length > 150 ||
      !Number.isInteger(c.file.size) ||
      c.file.size < 0 ||
      (c.file.blob !== undefined
        ? c.file.data !== undefined || !validBlobRef(c.file.blob, c.file.size)
        : c.file.size > INLINE_MAX_BYTES ||
          un64(c.file.data as string).length !== c.file.size))
  )
    throw Error("Invalid attachment or file too large.");
}
export function request(
  i: Identity,
  action: string,
  data: unknown,
): RequestBody {
  const b = {
    v: 1 as const,
    id: i.card.id,
    action,
    nonce: random(),
    time: Date.now(),
    data,
  };
  return { ...b, signature: sign(i, { domain: "quanto.request.v1", ...b }) };
}
export function verifyRequest(c: Card, b: RequestBody) {
  if (
    !b ||
    typeof b !== "object" ||
    Object.keys(b).some(
      (k) =>
        !["v", "id", "action", "nonce", "time", "data", "signature"].includes(
          k,
        ),
    )
  )
    return false;
  // Rebuild the signed object explicitly so a request cannot override the domain.
  const body = {
    v: b.v,
    id: b.id,
    action: b.action,
    nonce: b.nonce,
    time: b.time,
    data: b.data,
  };
  return (
    b.v === 1 &&
    typeof b.action === "string" &&
    b.id === c.id &&
    typeof b.nonce === "string" &&
    /^[-0-9a-f]{36}$/.test(b.nonce) &&
    Number.isSafeInteger(b.time) &&
    Math.abs(Date.now() - b.time) < 90000 &&
    verify(c, { domain: "quanto.request.v1", ...body }, b.signature)
  );
}
export type Vault = {
  v: 1;
  salt: string;
  nonce: string;
  cipher: string;
  iterations: 600000;
};
export type Unlocked = { profile: Profile; key: CryptoKey; salt: string };
async function passwordKey(password: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey(
    "raw",
    bytes(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: new Uint8Array(salt),
      iterations: 600000,
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function createVault(profile: Profile, password: string) {
  if (password.length < 12)
    throw Error("Use at least 12 characters for your password.");
  const salt = b64(crypto.getRandomValues(new Uint8Array(16))),
    key = await passwordKey(password, un64(salt));
  return { profile, key, salt };
}
export async function packVault(u: Unlocked): Promise<Vault> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: bytes("quanto.vault.v1") },
    u.key,
    bytes(JSON.stringify(u.profile)),
  );
  return {
    v: 1,
    salt: u.salt,
    iterations: 600000,
    nonce: b64(nonce),
    cipher: b64(new Uint8Array(cipher)),
  };
}
export async function unlockVault(
  v: Vault,
  password: string,
): Promise<Unlocked> {
  if (
    v?.v !== 1 ||
    v.iterations !== 600000 ||
    un64(v.salt).length !== 16 ||
    un64(v.nonce).length !== 12 ||
    typeof v.cipher !== "string" ||
    v.cipher.length > 4000000
  )
    throw Error("Invalid Quanto backup.");
  const key = await passwordKey(password, un64(v.salt));
  return unlockVaultWithKey(v, key);
}
export async function unlockVaultWithKey(
  v: Vault,
  key: CryptoKey,
): Promise<Unlocked> {
  let profile: Profile;
  try {
    profile = JSON.parse(
      dec.decode(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: un64(v.nonce),
            additionalData: bytes("quanto.vault.v1"),
          },
          key,
          un64(v.cipher),
        ),
      ),
    );
  } catch {
    throw Error("Could not unlock. Check your password and backup file.");
  }
  await validateCard(profile.identity.card);
  if (
    b64(ml_kem768.getPublicKey(un64(profile.identity.kemSecret))) !==
      profile.identity.card.kem ||
    b64(ml_dsa65.getPublicKey(un64(profile.identity.signSecret))) !==
      profile.identity.card.sign
  )
    throw Error("Backup keys do not match the identity.");
  if (!Array.isArray(profile.contacts) || profile.contacts.length > 100)
    throw Error("Invalid contacts.");
  for (const c of profile.contacts) {
    await validateCard(c.card);
    if (typeof c.verified !== "boolean")
      throw Error("Invalid contact verification.");
    if (c.request !== undefined && typeof c.request !== "boolean")
      throw Error("Invalid contact request flag.");
    if (
      c.cleared !== undefined &&
      (!Number.isSafeInteger(c.cleared) || c.cleared < 0)
    )
      throw Error("Invalid contact deletion time.");
  }
  return { profile, key, salt: v.salt };
}
