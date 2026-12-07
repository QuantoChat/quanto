import {
  b64,
  bytes,
  un64,
  unlockVault,
  packVault,
  createVault,
  hash,
  type Profile,
  type Unlocked,
} from "./crypto";
const store = () => (typeof localStorage === "undefined" ? null : localStorage);
/** A per-browser login secret issued after a successful login. Lets this browser log in even
 * while someone else is exhausting the username's shared guess limit. */
const deviceKey = (handle: string) =>
  "quanto.device." + hash({ domain: "quanto.device.key.v1", handle }).slice(0, 24);
function rememberDevice(handle: string, device: unknown) {
  if (typeof device === "string" && /^[A-Za-z0-9+/]{43}=$/.test(device))
    store()?.setItem(deviceKey(handle), device);
}
export const forgetDevice = (handle: string) =>
  store()?.removeItem(deviceKey(handle));
/** Rollback protection: the highest encrypted vault revision this browser has seen. */
const revKey = (id: string) => "quanto.rev." + id;
export function checkRev(profile: Profile) {
  const seen = Number(store()?.getItem(revKey(profile.identity.card.id)) || 0);
  if ((profile.rev || 0) < seen)
    throw Error(
      "The relay returned an older copy of your account than this browser has already seen. Nothing was changed.",
    );
}
export function noteRev(profile: Profile) {
  const k = revKey(profile.identity.card.id),
    seen = Number(store()?.getItem(k) || 0);
  if ((profile.rev || 0) > seen) store()?.setItem(k, String(profile.rev));
}
import { api, register } from "./api";
import { apiFetch } from "./endpoint";
export function username(value: string) {
  const result = value.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z][a-z0-9_]{3,23}$/.test(result))
    throw Error(
      "Use 4–24 letters, numbers or underscores, starting with a letter.",
    );
  return result;
}
export async function loginToken(password: string, salt: string) {
  if (password.length > 1024 || un64(salt).length !== 16)
    throw Error("Invalid login details.");
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return b64(
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          iterations: 600000,
          salt: bytes("quanto.login.v1:" + salt),
        },
        key,
        256,
      ),
    ),
  );
}
async function post(action: string, data: unknown) {
  const res = await apiFetch(action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json();
  if (!res.ok) throw Error(body.error || "Login is unavailable. Try again.");
  return body;
}
export async function loginAccount(value: string, password: string) {
  const handle = username(value);
  const device = store()?.getItem(deviceKey(handle)) || undefined;
  const { salt } = await post("login-info", { username: handle, device });
  const token = await loginToken(password, salt);
  const result = await post("login", { username: handle, token, device });
  const unlocked = await unlockVault(result.vault, password);
  if (unlocked.profile.identity.card.id !== result.id)
    throw Error("Account identity does not match.");
  checkRev(unlocked.profile);
  noteRev(unlocked.profile);
  rememberDevice(handle, result.device);
  return { unlocked, username: handle, version: result.version as number };
}
export async function enrollAccount(next: Unlocked, password: string) {
  const handle = username(next.profile.identity.card.handle || "");
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const token = await loginToken(password, salt);
  await register(next.profile.identity);
  const result = await api(next.profile.identity, "account-enroll", {
    username: handle,
    salt,
    token,
    vault: await packVault(next),
  });
  return { username: handle, version: result.version as number };
}

/**
 * Changes the login password. Re-encrypts the vault under a new key and salt and replaces the
 * login verifier. Other browsers' saved sign-ins stop working because their key no longer opens
 * the account. There is no password reset: without the old password or a backup file the keys
 * cannot be recovered by design.
 */
export async function changePassword(
  u: Unlocked,
  handle: string,
  oldPassword: string,
  newPassword: string,
  version: number,
) {
  const name = username(handle);
  if (newPassword.length < 12)
    throw Error("Use at least 12 characters for your new password.");
  if (newPassword === oldPassword)
    throw Error("Choose a password you have not used here before.");
  const device = store()?.getItem(deviceKey(name)) || undefined;
  const { salt: oldSalt } = await post("login-info", { username: name, device });
  const token = await loginToken(oldPassword, oldSalt);
  const next = await createVault(
    { ...u.profile, rev: (u.profile.rev || 0) + 1 },
    newPassword,
  );
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const newToken = await loginToken(newPassword, salt);
  const result = await api(u.profile.identity, "account-password", {
    token,
    salt,
    newToken,
    vault: await packVault(next),
    version,
  });
  noteRev(next.profile);
  rememberDevice(name, result.device);
  return { unlocked: next, version: result.version as number };
}
