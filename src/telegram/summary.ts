import { useSyncExternalStore } from "react";
import { tgConfigured } from "./config";
import { hasTgSession } from "./session";

/** What the rest of the app needs to know about Telegram, without loading the Telegram code. */
export type TgSummary = { connected: boolean; unread: boolean };
let state: TgSummary = { connected: false, unread: false };
const subs = new Set<() => void>();
let engine: { shutdown(): Promise<void> } | null = null;

export function setTgSummary(next: TgSummary) {
  if (next.connected === state.connected && next.unread === state.unread) return;
  state = next;
  subs.forEach((f) => f());
}
export const useTgSummary = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => state,
  );
/** Called by the Telegram engine when its (lazily loaded) module starts. */
export function registerTgEngine(e: { shutdown(): Promise<void> }) {
  engine = e;
}
/** After unlock: reconnect a saved Telegram login in the background. Loads the Telegram code only then. */
export async function bootTelegram(key: CryptoKey, owner: string) {
  if (!tgConfigured || !owner || !(await hasTgSession(owner))) return;
  const { engine } = await import("./engine");
  await engine.boot(key, owner);
}
/** On lock / log out: disconnect (the saved, encrypted login stays on this device). */
export async function stopTelegram() {
  await engine?.shutdown();
  setTgSummary({ connected: false, unread: false });
}
