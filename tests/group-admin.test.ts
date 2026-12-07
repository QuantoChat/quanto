import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIdentity,
  encryptMessage,
  request,
  sign,
  type Identity,
  type Contact,
} from "../src/crypto.ts";
import {
  createGroup,
  groupCards,
  groupDigest,
  memberStateBody,
  batchBody,
  groupCommit,
  rosterValid,
  rosterDigest,
  updateRoster,
  groupDeleteBody,
  groupSalt,
  activeMembers,
  type Group,
} from "../src/social.ts";

const dir = mkdtempSync(join(tmpdir(), "quanto-group-admin-"));
let origin = "";
let proc: ReturnType<typeof spawn>;
async function post(i: Identity, action: string, data: any) {
  if ((action === "group-join" || action === "group-leave") && !("proof" in data))
    data = {
      ...data,
      proof: sign(
        i,
        memberStateBody(data.room, i.card.id, action === "group-join" ? "active" : "left"),
      ),
    };
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request(i, action, data)),
  });
  return { status: r.status, body: await r.json() };
}
async function start() {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      QUANTO_NEW_IDS_PER_IP_HOUR: "100000",
      QUANTO_DB: join(dir, "relay.sqlite"),
      QUANTO_TURN_SECRET: "test-only-secret",
      QUANTO_TURN_HOST: "turn.example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (x) => {
    const m = x.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (m) origin = m[0];
  });
  let errors = "";
  proc.stderr!.on("data", (x) => (errors += x));
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch(origin + "/api/ready")).ok) return;
    } catch {}
    if (proc.exitCode !== null) throw Error(errors);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error(errors || "Relay did not start");
}

test("group management: signed roster changes, admin rules, removal, delete", async (t) => {
  try {
    await start();
    const [a, b, c, d, e] = ["Owner Ann", "Admin Ben", "Member Cy", "New Dee", "Outsider Eve"].map(
      (n) => createIdentity(n),
    );
    for (const i of [a, b, c, d, e])
      assert.equal((await post(i, "register", { card: i.card })).status, 200);
    const contacts: Contact[] = [a, b, c, d, e].map((i) => ({ card: i.card, verified: false }));
    const manifest = createGroup(a, "Crew", [b.card.id, c.card.id]);
    assert.equal((await post(a, "group-create", manifest)).status, 200);
    for (const i of [b, c])
      assert.equal((await post(i, "group-join", { room: manifest.id })).status, 200);
    const get = async (i: Identity): Promise<Group | undefined> =>
      (await post(i, "groups", {})).body.rooms.find((r: Group) => r.id === manifest.id);
    const update = (i: Identity, g: Group, change: Parameters<typeof updateRoster>[2]) =>
      post(i, "group-update", updateRoster(i, g, change));
    const v0 = (await get(a))!;
    const digest0 = groupDigest(v0);
    assert.equal(v0.version, 0);

    await t.test("only the owner and admins can change the group", async () => {
      assert.equal((await update(c, v0, { name: "Cy's crew" })).status, 403);
      assert.equal((await update(e, v0, { name: "Eve's crew" })).status, 403);
      // Signer must be the requester.
      const forged = { ...updateRoster(c, v0, { name: "x" }), signer: a.card.id };
      assert.equal((await post(c, "group-update", forged)).status, 400);
    });

    await t.test("owner promotes an admin; everyone verifies the new roster", async () => {
      const r = await update(a, v0, { admins: [b.card.id] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const g = (await get(c))!;
      assert.equal(g.version, 1);
      assert.deepEqual(g.admins, [b.card.id]);
      assert.equal(groupCards(g, c, contacts).length, 3);
      // A stale version is a conflict, not a silent overwrite.
      assert.equal((await update(a, v0, { name: "Again" })).status, 409);
    });

    await t.test("admin renames, describes and adds a member; admin rules hold", async () => {
      const g1 = (await get(b))!;
      const r = await update(b, g1, {
        name: "Crew HQ",
        about: "Weekend plans",
        members: [...g1.members.map((m) => m.id), d.card.id],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const g2 = (await get(d))!;
      assert.equal(g2.name, "Crew HQ");
      assert.equal(g2.about, "Weekend plans");
      assert.equal(g2.signer, b.card.id);
      assert.equal(g2.members.find((m) => m.id === d.card.id)?.state, "invited");
      assert.equal(groupCards(g2, d, contacts).length, 4);
      // The invited member does not see anything until they join, and gets no old history.
      assert.equal((await post(d, "group-sync", { room: g2.id, after: 0 })).status, 403);
      assert.equal((await post(d, "group-join", { room: g2.id })).status, 200);
      assert.equal((await post(d, "group-sync", { room: g2.id, after: 0 })).body.messages.length, 0);
      // Admins cannot remove the owner, change admins, or (below) remove another admin.
      const g3 = (await get(b))!;
      assert.equal(
        (await update(b, g3, { members: g3.members.map((m) => m.id).filter((x) => x !== a.card.id) }))
          .status,
        403,
      );
      assert.equal((await update(b, g3, { admins: [b.card.id, c.card.id] })).status, 403);
      assert.equal((await update(b, g3, { admins: [] })).status, 403);
      const promoted = await update(a, g3, { admins: [b.card.id, c.card.id] });
      assert.equal(promoted.status, 200);
      const g4 = (await get(b))!;
      assert.equal(
        (await update(b, g4, { members: g4.members.map((m) => m.id).filter((x) => x !== c.card.id) }))
          .status,
        403,
      );
      assert.equal((await update(a, g4, { admins: [b.card.id] })).status, 200);
    });

    await t.test("clients reject unauthorized or rolled-back rosters", async () => {
      const g = (await get(a))!;
      assert.ok(rosterValid(g, g.members.map((m) => m.id), (id) => contacts.find((x) => x.card.id === id)?.card));
      // A non-admin's signature over a roster is rejected client-side even if a relay served it.
      const bad = updateRoster(d, g, { name: "Hijacked" });
      const tampered: Group = { ...g, name: bad.name, version: bad.version, signer: bad.signer, proof: bad.proof };
      assert.throws(() => groupCards(tampered, a, contacts), /signature rejected/);
      // Relay injecting a member into a signed roster breaks the signature.
      const injected: Group = { ...g, members: [...g.members, { id: e.card.id, state: "active" }] };
      assert.throws(() => groupCards(injected, a, contacts), /signature rejected/);
      // Older version than one this process already accepted.
      groupCards(g, a, contacts);
      assert.throws(() => groupCards(v0, a, contacts), /older than one this device/);
    });

    await t.test("removed members stop receiving; history keeps old digests verifiable", async () => {
      const g = (await get(b))!;
      const r = await update(b, g, { members: g.members.map((m) => m.id).filter((x) => x !== d.card.id) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await get(d), undefined);
      assert.equal((await post(d, "group-sync", { room: g.id, after: 0 })).status, 403);
      const now = (await get(a))!;
      const cards = groupCards(now, a, contacts);
      const ids = activeMembers(now, cards);
      assert.ok(!ids.includes(d.card.id));
      const batch = crypto.randomUUID();
      const content = { text: "after removal", group: { id: now.id, digest: groupDigest(now), batch, salt: groupSalt() } };
      const commit = groupCommit(content);
      const send = (to: string[]) =>
        Promise.all(
          cards.filter((x) => to.includes(x.id)).map((card) => encryptMessage(a, card, content)),
        ).then((envelopes) =>
          post(a, "group-send", {
            room: now.id,
            batch,
            envelopes,
            commit,
            commitProof: sign(a, batchBody(now.id, batch, commit)),
          }),
        );
      // Including the removed member is rejected; the active set is accepted.
      const withD = await Promise.all(
        [...cards.filter((x) => ids.includes(x.id)), d.card].map((card) => encryptMessage(a, card, content)),
      );
      assert.equal(
        (
          await post(a, "group-send", {
            room: now.id,
            batch,
            envelopes: withD,
            commit,
            commitProof: sign(a, batchBody(now.id, batch, commit)),
          })
        ).status,
        400,
      );
      assert.equal((await send(ids)).status, 200);
      assert.equal((await post(d, "group-sync", { room: now.id, after: 0 })).status, 403);
      assert.equal((await post(c, "group-sync", { room: now.id, after: 0 })).body.messages.length, 1);
      // Every historical roster verifies, and the original roster's digest is among them.
      const hist = (await post(c, "group-history", { room: now.id })).body.rosters as any[];
      assert.ok(hist.length >= 5);
      const digests = hist.map((s) => {
        assert.ok(rosterValid(s, s.members, (id) => contacts.find((x) => x.card.id === id)?.card));
        return rosterDigest(s, s.members);
      });
      assert.ok(digests.includes(digest0));
      assert.ok(digests.includes(groupDigest(now)));
      // A removed member may be invited again and must accept again.
      const again = await update(a, now, { members: [...now.members.map((m) => m.id), d.card.id] });
      assert.equal(again.status, 200);
      assert.equal((await get(d))?.members.find((m) => m.id === d.card.id)?.state, "invited");
      // Outsiders cannot read history.
      assert.equal((await post(e, "group-history", { room: now.id })).status, 403);
    });

    await t.test("leavers stay on record; owner-only delete", async () => {
      assert.equal((await post(c, "group-leave", { room: manifest.id })).status, 200);
      const g = (await get(a))!;
      assert.equal(
        (await update(a, g, { members: g.members.map((m) => m.id).filter((x) => x !== c.card.id) })).status,
        400,
      );
      assert.equal(
        (await post(b, "group-delete", { room: g.id, proof: sign(b, groupDeleteBody(g.id)) })).status,
        403,
      );
      assert.equal(
        (await post(a, "group-delete", { room: g.id, proof: sign(b, groupDeleteBody(g.id)) })).status,
        400,
      );
      assert.equal(
        (await post(a, "group-delete", { room: g.id, proof: sign(a, groupDeleteBody(g.id)) })).status,
        200,
      );
      for (const i of [a, b, d]) assert.equal(await get(i), undefined);
    });

    await t.test("member cap is 50", async () => {
      const many = Array.from({ length: 50 }, () => createIdentity("x").card.id);
      const big = createGroup(a, "Too big", many);
      const r = await post(a, "group-create", big);
      assert.equal(r.status, 400);
      assert.match(r.body.error, /2–50/);
    });
  } finally {
    if (proc && proc.exitCode === null)
      await new Promise<void>((r) => {
        proc.once("exit", () => r());
        proc.kill("SIGTERM");
      });
    rmSync(dir, { recursive: true, force: true });
  }
});
