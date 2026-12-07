import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Request, Response } from "express";
import { type RequestBody, type Card, un64 } from "../src/crypto.ts";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const validName = (s: unknown): s is string =>
  typeof s === "string" && /^[a-z][a-z0-9_]{3,23}$/.test(s);
function encoded(s: unknown, n: number) {
  try {
    return (
      typeof s === "string" &&
      s.length < 100 &&
      /^[A-Za-z0-9+/]+=*$/.test(s) &&
      un64(s).length === n
    );
  } catch {
    return false;
  }
}
function validVault(v: any) {
  return (
    v?.v === 1 &&
    v.iterations === 600000 &&
    encoded(v.salt, 16) &&
    encoded(v.nonce, 12) &&
    typeof v.cipher === "string" &&
    v.cipher.length >= 100 &&
    v.cipher.length < 4000000 &&
    /^[A-Za-z0-9+/]+=*$/.test(v.cipher)
  );
}
export function loginSchema(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS logins (username TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL, vault TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1); CREATE TABLE IF NOT EXISTS login_devices (username TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(username,hash))",
  );
}
export function loginRoutes(
  app: Express,
  db: DatabaseSync,
  budget: (
    bucket: string,
    limit: number,
    window?: number,
  ) => { allowed: boolean; retry: number },
  clientIp: (req: Request) => string,
) {
  // Stable across restarts so unknown usernames keep the same decoy salt.
  db.exec(
    "CREATE TABLE IF NOT EXISTS login_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  );
  db.prepare("INSERT OR IGNORE INTO login_meta VALUES ('dummy', ?)").run(
    randomBytes(32).toString("hex"),
  );
  const dummy = (
    db.prepare("SELECT v FROM login_meta WHERE k='dummy'").get() as { v: string }
  ).v;
  for (const action of ["login-info", "login"])
    app.post("/api/" + action, (req, res) => {
      const { username, token, device } = req.body || {};
      if (!validName(username))
        return res.status(400).json({ error: "Invalid username or password." });
      // A browser that already logged in successfully presents its device token and gets its
      // own guess budget, so strangers exhausting the shared budget cannot lock it out.
      const known =
        encoded(device, 32) &&
        !!db
          .prepare("SELECT 1 FROM login_devices WHERE username=? AND hash=?")
          .get(username, digest(device));
      // Known devices are exempt from the per-address bucket: a stranger guessing from the
      // same address (or NAT) cannot lock out a browser that already logged in.
      const ip = known
        ? { allowed: true, retry: 0 }
        : budget("login-ip:" + clientIp(req), action === "login" ? 30 : 60);
      const limit = known
        ? budget(
            "login-device:" + action + ":" + digest(device),
            action === "login" ? 8 : 20,
          )
        : budget("login:" + action + ":" + username, action === "login" ? 8 : 20);
      const daily = known
        ? { allowed: true, retry: 0 }
        : action === "login"
          ? budget("login-day:" + username, 200, 86400000)
          : { allowed: true, retry: 0 };
      const denied = [limit, ip, daily].find((x) => !x.allowed);
      if (denied)
        return res
          .status(429)
          .set("Retry-After", String(denied.retry))
          .json({ error: "Too many attempts. Wait a minute and try again." });
      const row = db
        .prepare("SELECT * FROM logins WHERE username=?")
        .get(username) as any;
      if (action === "login-info")
        return res.json({
          salt:
            row?.salt ||
            createHash("sha256")
              .update(dummy + username)
              .digest()
              .subarray(0, 16)
              .toString("base64"),
        });
      if (
        typeof token !== "string" ||
        token.length > 100 ||
        !encoded(token, 32)
      )
        return res.status(401).json({ error: "Invalid username or password." });
      const match = timingSafeEqual(
        Buffer.from(digest(token), "hex"),
        Buffer.from(row?.verifier || digest(dummy), "hex"),
      );
      if (!row || !match)
        return res.status(401).json({ error: "Invalid username or password." });
      return res.json({
        id: row.owner,
        vault: JSON.parse(row.vault),
        version: row.version,
        device: issueDevice(db, username),
      });
    });
}
function issueDevice(db: DatabaseSync, username: string) {
  const device = randomBytes(32).toString("base64");
  db.prepare(
    "INSERT INTO login_devices(username,hash,created) VALUES (?,?,?)",
  ).run(username, digest(device), Date.now());
  // Keep the 20 most recent browsers per account.
  db.prepare(
    "DELETE FROM login_devices WHERE username=? AND hash NOT IN (SELECT hash FROM login_devices WHERE username=? ORDER BY created DESC LIMIT 20)",
  ).run(username, username);
  return device;
}
export const loginActions = [
  "account-enroll",
  "account-status",
  "account-load",
  "account-save",
  "account-password",
];
export function accountAction(
  db: DatabaseSync,
  b: RequestBody,
  card: Card,
  res: Response,
) {
  const row = db.prepare("SELECT * FROM logins WHERE owner=?").get(b.id) as any;
  if (b.action === "account-status")
    return res.json({ username: row?.username || null });
  if (b.action === "account-load") {
    if (!row)
      return res.status(404).json({ error: "Set up username login first." });
    return res.json({
      username: row.username,
      vault: JSON.parse(row.vault),
      version: row.version,
    });
  }
  const d = b.data as any;
  if (!validVault(d?.vault))
    return res.status(400).json({ error: "Invalid encrypted account." });
  if (b.action === "account-enroll") {
    if (row)
      return res
        .status(409)
        .json({
          error:
            "This identity already has a login. Sign in with your username and password.",
        });
    if (
      !validName(d.username) ||
      d.username !== card.handle ||
      !encoded(d.salt, 16) ||
      !encoded(d.token, 32)
    )
      return res.status(400).json({ error: "Invalid account setup." });
    const owner = db
      .prepare("SELECT owner FROM handles WHERE handle=?")
      .get(d.username) as any;
    if (owner?.owner !== b.id)
      return res
        .status(409)
        .json({ error: "Username is not owned by this identity." });
    try {
      db.prepare(
        "INSERT INTO logins(username,owner,salt,verifier,vault) VALUES (?,?,?,?,?)",
      ).run(d.username, b.id, d.salt, digest(d.token), JSON.stringify(d.vault));
    } catch {
      return res
        .status(409)
        .json({ error: "This username already has a login." });
    }
    return res.json({ version: 1 });
  }
  if (!row)
    return res.status(404).json({ error: "Set up username login first." });
  if (b.action === "account-password") {
    // Requires the current password (as its login token) as well as the identity signature,
    // so an unlocked but unattended browser cannot silently take over the login.
    if (
      !encoded(d.token, 32) ||
      !encoded(d.newToken, 32) ||
      !encoded(d.salt, 16) ||
      d.vault.salt === JSON.parse(row.vault).salt ||
      !timingSafeEqual(
        Buffer.from(digest(d.token), "hex"),
        Buffer.from(row.verifier, "hex"),
      )
    )
      return res.status(403).json({ error: "Current password is incorrect." });
    if (!Number.isSafeInteger(d.version) || d.version !== row.version)
      return res.status(409).json({
        error:
          "Your account changed on another device. Reload Quanto and try again.",
      });
    db.exec("BEGIN");
    try {
      db.prepare(
        "UPDATE logins SET salt=?,verifier=?,vault=?,version=version+1 WHERE owner=? AND version=?",
      ).run(d.salt, digest(d.newToken), JSON.stringify(d.vault), b.id, d.version);
      // Every previously trusted browser must log in again with the new password.
      db.prepare("DELETE FROM login_devices WHERE username=?").run(row.username);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return res.json({
      version: d.version + 1,
      device: issueDevice(db, row.username),
    });
  }
  if (!Number.isSafeInteger(d.version) || d.version !== row.version)
    return res
      .status(409)
      .json({
        error:
          "Your account changed on another device. Reload Quanto before changing contacts or profile.",
      });
  if (d.vault.salt !== JSON.parse(row.vault).salt)
    return res
      .status(400)
      .json({ error: "Account encryption key cannot change here." });
  db.prepare(
    "UPDATE logins SET vault=?,version=version+1 WHERE owner=? AND version=?",
  ).run(JSON.stringify(d.vault), b.id, d.version);
  return res.json({ version: d.version + 1 });
}
