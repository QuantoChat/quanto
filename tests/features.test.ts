import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIdentity,
  updateProfile,
  validateCard,
  request,
  sign,
  verify,
  encryptMessage,
  decryptMessage,
  type Identity,
} from "../src/crypto.ts";
import { channelBody, accessBody, signedPost } from "../src/channelProtocol.ts";
test("profiles, handles, read receipts and public/private channels", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quanto-features-"));
  let origin = "";
  const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: "0", QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_DB: join(dir, "db.sqlite") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => {
    const match = d.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
    if (match) origin = match[0];
  });
  try {
    for (let n = 0; !origin && n < 100; n++)
      await new Promise((r) => setTimeout(r, 50));
    assert(origin);
    async function post(i: Identity, action: string, data: unknown) {
      const r = await fetch(origin + "/api/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request(i, action, data)),
      });
      return { status: r.status, body: await r.json() };
    }
    let a = createIdentity("Owner"),
      b = createIdentity("Reader"),
      e = createIdentity("Outsider");
    for (const i of [a, b, e])
      assert.equal((await post(i, "register", { card: i.card })).status, 200);
    await t.test(
      "signed profile edits preserve identity and prevent handle takeover",
      async () => {
        const updated = await updateProfile(a, {
          name: "New owner",
          handle: "owner_test",
        });
        assert.equal(updated.card.id, a.card.id);
        assert.equal(
          (await post(updated, "register", { card: updated.card })).status,
          200,
        );
        a = updated;
        assert.equal(
          (await post(b, "contact", { id: "@owner_test" })).body.card.id,
          a.card.id,
        );
        const stolen = await updateProfile(b, {
          name: "Impostor",
          handle: "owner_test",
        });
        assert.equal(
          (await post(stolen, "register", { card: stolen.card })).status,
          409,
        );
        await assert.rejects(
          validateCard({ ...a.card, name: "Forged" }),
          /signature/,
        );
        await assert.rejects(
          updateProfile(a, {
            name: "Owner",
            avatar: "data:image/svg+xml;base64,PHN2Zz4=",
          }),
          /image/,
        );
      },
    );
    await t.test(
      "people search is authenticated, matches public names/handles, escapes wildcards and respects blocks",
      async () => {
        const anonymous = await fetch(origin + "/api/people-search", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "owner" }),
        });
        assert.equal(anonymous.status, 401);
        for (const query of ["owner", "@OWNER_TEST", "new owner", "ner_te"]) {
          const result = await post(b, "people-search", { query });
          assert.equal(result.status, 200);
          assert.equal(result.body.people.length, 1);
          assert.equal(result.body.people[0].id, a.card.id);
          assert.equal(result.body.people[0].kemSecret, undefined);
          assert.equal(result.body.people[0].wallet, undefined);
          assert.equal(result.body.people[0].proof, undefined);
          assert.equal(result.body.people[0].kem, undefined);
        }
        for (const query of ["", "o", "__", "%_", "Reader"])
          assert.deepEqual(
            (await post(b, "people-search", { query })).body.people,
            [],
          );
        assert.deepEqual(
          (await post(a, "people-search", { query: "owner" })).body.people,
          [],
        );
        assert.equal(
          (await post(b, "people-search", { query: "x".repeat(61) })).status,
          400,
        );
        await post(a, "block", { sender: b.card.id, blocked: true });
        assert.deepEqual(
          (await post(b, "people-search", { query: "owner" })).body.people,
          [],
        );
        await post(a, "block", { sender: b.card.id, blocked: false });
        await post(b, "block", { sender: a.card.id, blocked: true });
        assert.deepEqual(
          (await post(b, "people-search", { query: "owner" })).body.people,
          [],
        );
        await post(b, "block", { sender: a.card.id, blocked: false });
      },
    );
    await post(a, "allow", { senders: [b.card.id] });
    await post(b, "allow", { senders: [a.card.id] });
    const env = await encryptMessage(a, b.card, {
      text: "Read receipt target",
    });
    assert.equal((await post(a, "send", { envelope: env })).status, 200);
    await t.test(
      "receipts can only acknowledge the reader's own incoming messages",
      async () => {
        const body = {
          domain: "quanto.read.v1",
          reader: b.card.id,
          peer: a.card.id,
          ids: [env.id],
          time: Date.now(),
        };
        const receipt = { ...body, proof: sign(b, body) };
        assert.equal((await post(b, "read", receipt)).status, 200);
        const found = (await post(a, "read-receipts", { after: 0 })).body
          .receipts[0];
        assert(verify(b.card, body, found.proof));
        assert.equal(
          (
            await post(e, "read", {
              ...receipt,
              reader: e.card.id,
              proof: sign(e, { ...body, reader: e.card.id }),
            })
          ).status,
          403,
        );
        assert.equal(
          (await post(b, "read", { ...receipt, proof: "forged" })).status,
          400,
        );
        assert.equal(
          (await post(e, "read-receipts", { after: 0 })).body.receipts.length,
          0,
        );
      },
    );
    const pub = {
      id: crypto.randomUUID(),
      name: "Public updates",
      handle: "public_updates",
      owner: a.card.id,
      visibility: "public" as const,
    };
    const priv = {
      id: crypto.randomUUID(),
      name: "Private updates",
      handle: "private_updates",
      owner: a.card.id,
      visibility: "private" as const,
    };
    for (const c of [pub, priv])
      assert.equal(
        (
          await post(a, "channel-create", {
            ...c,
            proof: sign(a, channelBody(c)),
          })
        ).status,
        200,
      );
    await t.test(
      "channels are discoverable but publishing requires their owner",
      async () => {
        assert.equal(
          (await post(e, "channel-list", { query: "updates" })).body.channels
            .length,
          2,
        );
        const p = signedPost(a, {
          id: crypto.randomUUID(),
          channel: pub.id,
          owner: a.card.id,
          time: Date.now(),
          content: { text: "Public announcement" },
        });
        assert.equal(
          (await post(e, "channel-post", { channel: pub.id, post: p })).status,
          403,
        );
        assert.equal(
          (await post(a, "channel-post", { channel: pub.id, post: p })).status,
          200,
        );
        assert.equal(
          (await post(e, "channel-feed", { channel: pub.id })).body.posts[0]
            .content.text,
          "Public announcement",
        );
        assert.equal(
          (
            await post(a, "channel-post", {
              channel: pub.id,
              post: { ...p, content: { text: "tampered" } },
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      "private posts require approval and encrypted exact-recipient delivery",
      async () => {
        assert.equal(
          (await post(e, "channel-feed", { channel: priv.id })).status,
          403,
        );
        assert.equal(
          (await post(b, "channel-follow", { channel: priv.id })).body.state,
          "pending",
        );
        assert.equal(
          (await post(b, "channel-feed", { channel: priv.id })).status,
          403,
        );
        assert.equal(
          (
            await post(e, "channel-member", {
              channel: priv.id,
              member: b.card.id,
              grant: "bad",
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await post(a, "channel-member", {
              channel: priv.id,
              member: b.card.id,
              grant: "bad",
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await post(a, "channel-member", {
              channel: priv.id,
              member: b.card.id,
              grant: sign(a, accessBody(priv.id, b.card.id)),
            })
          ).status,
          200,
        );
        const id = crypto.randomUUID();
        const content = {
          text: "Private announcement",
          channel: { id: priv.id, post: id },
        };
        const packets = await Promise.all(
          [a, b].map((i) => encryptMessage(a, i.card, content)),
        );
        const p = signedPost(a, {
          id,
          channel: priv.id,
          owner: a.card.id,
          time: Date.now(),
          packets,
        });
        assert.equal(
          (
            await post(a, "channel-post", {
              channel: priv.id,
              post: signedPost(a, { ...p, packets: [packets[0]] }),
            })
          ).status,
          400,
        );
        assert.equal(
          (await post(a, "channel-post", { channel: priv.id, post: p })).status,
          200,
        );
        const result = (await post(b, "channel-feed", { channel: priv.id }))
          .body.posts[0];
        assert.equal(result.content, undefined);
        const decoded = await decryptMessage(
          b,
          a.card,
          result.packets.find((v: any) => v.to === b.card.id),
        );
        assert.deepEqual(decoded, content);
        assert.equal(
          (await post(e, "channel-feed", { channel: priv.id })).status,
          403,
        );
      },
    );
  } finally {
    await new Promise<void>((r) => {
      if (proc.exitCode !== null) return r();
      proc.once("exit", () => r());
      proc.kill("SIGTERM");
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
