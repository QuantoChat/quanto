// Seeds synthetic QA groups on a THROWAWAY relay (never production). Usage:
//   FIXTURE_ORIGIN=http://127.0.0.1:<port> npx tsx ops/social-fixture.ts
import { writeFileSync } from "node:fs";
import { createIdentity, createVault, packVault, request, encryptMessage, sign, type Identity, type Content } from "../src/crypto.ts";
import { createGroup, groupDigest, groupCommit, groupSalt, batchBody, memberStateBody, type Group } from "../src/social.ts";
const origin = process.env.FIXTURE_ORIGIN || "http://127.0.0.1:47325";
const a = createIdentity("Alex · QA"), b = createIdentity("Maya · QA"), c = createIdentity("Sam · QA");
async function post(i: Identity, action: string, data: unknown) {
  const r = await fetch(origin + "/api/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request(i, action, data)) });
  const body = await r.json();
  if (!r.ok) throw Error(action + ": " + body.error);
  return body;
}
const join = (i: Identity, room: string) => post(i, "group-join", { room, proof: sign(i, memberStateBody(room, i.card.id, "active")) });
for (const i of [a, b, c]) await post(i, "register", { card: i.card });
for (const i of [a, b, c]) await post(i, "allow", { senders: [a, b, c].map((x) => x.card.id) });
const g = createGroup(b, "Weekend plans", [a.card.id, c.card.id]);
await post(b, "group-create", g);
await join(c, g.id);
const active = createGroup(a, "Quanto test room", [b.card.id, c.card.id]);
await post(a, "group-create", active);
for (const i of [b, c]) await join(i, active.id);
const room = ((await post(a, "groups", {})).rooms as Group[]).find((x) => x.id === active.id)!;
const batch = crypto.randomUUID();
const content: Content = { text: "This is a synthetic QA conversation. All three members receive their own encrypted copy.", group: { id: room.id, digest: groupDigest(room), batch, salt: groupSalt() } };
const commit = groupCommit(content);
const envelopes = [];
for (const i of [a, b, c]) envelopes.push(await encryptMessage(b, i.card, content));
await post(b, "group-send", { room: room.id, batch, envelopes, commit, commitProof: sign(b, batchBody(room.id, batch, commit)) });
const vault = await packVault(await createVault({ identity: a, contacts: [a, b, c].map((i) => ({ card: i.card, verified: true })) }, "Quanto synthetic QA 2026!"));
writeFileSync("/tmp/quanto-social-qa-backup.json", JSON.stringify(vault), { mode: 0o600 });
writeFileSync("/tmp/quanto-social-qa-identities.json", JSON.stringify({ a, b, c, room: room.id }), { mode: 0o600 });
console.log("Synthetic QA backup generated; two test groups and one encrypted group message seeded.");
