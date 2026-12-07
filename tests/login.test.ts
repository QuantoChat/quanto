import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createIdentity,
  updateProfile,
  createVault,
  packVault,
  unlockVault,
  unlockVaultWithKey,
  request,
  b64,
  encryptMessage,
  decryptMessage,
} from "../src/crypto.ts";
import { loginToken, username } from "../src/account.ts";
const origin = "http://127.0.0.1:14321";
const dir = mkdtempSync(join(tmpdir(), "quanto-login-")),
  path = join(dir, "db.sqlite");
let proc: ReturnType<typeof spawn>;
async function start() {
  proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: "14321", QUANTO_NEW_IDS_PER_IP_HOUR: "100000", QUANTO_DB: path },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(origin + "/api/ready")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("Relay start failed");
}
async function stop() {
  if (proc && proc.exitCode === null)
    await new Promise<void>((r) => {
      proc.once("exit", () => r());
      proc.kill();
    });
}
async function post(action: string, data: unknown) {
  const r = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return { status: r.status, body: await r.json() };
}
test("username login restores identities without a backup file, rejects attacks and persists", async (t) => {
  try {
    await start();
    const password = "QA login password with 2026 length";
    const identity = await updateProfile(createIdentity("Login QA"), {
      name: "Login QA",
      handle: "login_qa",
    });
    const unlocked = await createVault(
        { identity, contacts: [{ card: identity.card, verified: true }] },
        password,
      ),
      vault = await packVault(unlocked);
    const salt = b64(crypto.getRandomValues(new Uint8Array(16))),
      token = await loginToken(password, salt);
    assert.equal(username("@LOGIN_QA"), "login_qa");
    assert.equal(
      (
        await post(
          "register",
          request(identity, "register", { card: identity.card }),
        )
      ).status,
      200,
    );
    const enrollment = request(identity, "account-enroll", {
      username: "login_qa",
      salt,
      token,
      vault,
    });
    await t.test(
      "enrollment is signed, unique and not replayable",
      async () => {
        assert.equal(
          (await post("account-enroll", { ...enrollment, signature: "" }))
            .status,
          401,
        );
        assert.equal((await post("account-enroll", enrollment)).status, 200);
        assert.equal((await post("account-enroll", enrollment)).status, 409);
        assert.equal(
          (
            await post(
              "account-enroll",
              request(identity, "account-enroll", enrollment.data),
            )
          ).status,
          409,
        );
      },
    );
    await t.test(
      "password authentication retrieves encrypted keys and decrypts existing messages",
      async () => {
        const info = await post("login-info", { username: "login_qa" });
        assert.equal(info.body.salt, salt);
        assert.equal(
          (
            await post("login", {
              username: "login_qa",
              token: await loginToken("wrong password", salt),
            })
          ).status,
          401,
        );
        assert.equal(
          (await post("login", { username: "unknown_qa", token })).status,
          401,
        );
        const logged = await post("login", { username: "login_qa", token });
        assert.equal(logged.status, 200);
        const restored = await unlockVault(logged.body.vault, password);
        assert.deepEqual(restored.profile, unlocked.profile);
        const encrypted = await encryptMessage(identity, identity.card, {
          text: "before login",
        });
        assert.equal(
          (
            await decryptMessage(
              restored.profile.identity,
              identity.card,
              encrypted,
            )
          ).text,
          "before login",
        );
        await assert.rejects(unlockVault(logged.body.vault, "wrong password"));
        assert.equal(unlocked.key.extractable, false);
        const clonedKey = structuredClone(unlocked.key);
        assert.deepEqual(
          (await unlockVaultWithKey(vault, clonedKey)).profile,
          unlocked.profile,
        );
      },
    );
    await t.test(
      "stored records contain no plaintext password, private keys or reusable login token",
      () => {
        const db = new DatabaseSync(path);
        const row = db.prepare("SELECT * FROM logins").get();
        db.close();
        const serialized = JSON.stringify(row);
        for (const secret of [
          password,
          token,
          identity.kemSecret,
          identity.signSecret,
        ])
          assert.equal(serialized.includes(secret), false);
      },
    );
    await t.test(
      "another identity cannot overwrite a login and stale devices cannot overwrite newer contacts",
      async () => {
        const attacker = createIdentity("Other identity");
        await post(
          "register",
          request(attacker, "register", { card: attacker.card }),
        );
        assert.equal(
          (
            await post(
              "account-save",
              request(attacker, "account-save", { vault, version: 1 }),
            )
          ).status,
          404,
        );
        assert.equal(
          (
            await post(
              "account-enroll",
              request(attacker, "account-enroll", {
                username: "login_qa",
                salt,
                token,
                vault,
              }),
            )
          ).status,
          400,
        );
        const next = await packVault(unlocked);
        assert.equal(
          (
            await post(
              "account-save",
              request(identity, "account-save", { vault: next, version: 1 }),
            )
          ).body.version,
          2,
        );
        assert.equal(
          (
            await post(
              "account-save",
              request(identity, "account-save", { vault, version: 1 }),
            )
          ).status,
          409,
        );
        const loaded = await post(
          "account-load",
          request(identity, "account-load", {}),
        );
        assert.equal(loaded.body.version, 2);
        assert.deepEqual(loaded.body.vault, next);
      },
    );
    await t.test(
      "login survives relay restart and rate limits repeated guesses",
      async () => {
        await stop();
        await start();
        assert.equal(
          (await post("login", { username: "login_qa", token })).status,
          200,
        );
        let result;
        for (let i = 0; i < 9; i++)
          result = await post("login", {
            username: "login_qa",
            token: b64(new Uint8Array(32)),
          });
        assert.equal(result!.status, 429);
      },
    );
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
