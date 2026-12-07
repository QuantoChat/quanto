import assert from "node:assert/strict";
import {
  createIdentity,
  updateProfile,
  createVault,
  packVault,
  unlockVault,
  request,
  b64,
  encryptMessage,
  decryptMessage,
} from "../src/crypto.ts";
import { loginToken } from "../src/account.ts";
const origin = process.env.LOGIN_SMOKE_ORIGIN || "http://127.0.0.1:47327";
const username = process.env.LOGIN_SMOKE_USERNAME || "signin_qa";
const password = "Quanto login QA password 2026!";
async function post(action: string, data: unknown) {
  const res = await fetch(origin + "/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(data),
  });
  const body = await res.json();
  if (!res.ok) throw Error(action + ": " + body.error);
  return body;
}
const identity = await updateProfile(createIdentity("Sign-in QA"), {
  name: "Sign-in QA",
  handle: username,
});
await post("register", request(identity, "register", { card: identity.card }));
const u = await createVault(
  { identity, contacts: [{ card: identity.card, verified: true }] },
  password,
);
const salt = b64(crypto.getRandomValues(new Uint8Array(16))),
  token = await loginToken(password, salt);
await post(
  "account-enroll",
  request(identity, "account-enroll", {
    username,
    salt,
    token,
    vault: await packVault(u),
  }),
);
await post(
  "send",
  request(identity, "send", {
    envelope: await encryptMessage(identity, identity.card, {
      text: "Username login restored this encrypted conversation.",
    }),
  }),
);
const info = await post("login-info", { username });
const result = await post("login", {
  username,
  token: await loginToken(password, info.salt),
});
const restored = await unlockVault(result.vault, password);
assert.equal(restored.profile.identity.card.id, identity.card.id);
const messages = await post(
  "sync",
  request(restored.profile.identity, "sync", { after: 0 }),
);
assert.equal(
  (
    await decryptMessage(
      restored.profile.identity,
      identity.card,
      messages.messages[0].envelope,
    )
  ).text,
  "Username login restored this encrypted conversation.",
);
console.log(
  "PASS: username/password login restores the same identity and decrypts existing hosted messages.",
);
