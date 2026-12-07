/**
 * Client side of Quanto's contentless Web Push: service-worker registration, this
 * device's subscription, and the relay-side mute list. UI lives in Notifications.tsx.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { api } from "./api";
import { apiFetch } from "./endpoint";
import type { Identity } from "./crypto";

export type PushConfig = { enabled: boolean; key?: string };
export type PushState = {
  config: PushConfig | null;
  /** Chats (contact ids / group ids) muted on the relay for every device. */
  muted: string[];
  /** Global pause on the relay: no alerts on any device. */
  paused: boolean;
  /** Whether this browser is subscribed for the signed-in account. */
  device: "unknown" | "on" | "off";
};
const initial: PushState = {
  config: null,
  muted: [],
  paused: false,
  device: "unknown",
};
let state = initial;
const listeners = new Set<() => void>();
function set(patch: Partial<PushState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
const listen = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const usePushState = () =>
  useSyncExternalStore(
    listen,
    () => state,
    () => state,
  );

export const IOS_HINT =
  "On iPhone and iPad, notifications only work from the Home Screen app: tap Share, choose Add to Home Screen, open Quanto from there, then turn notifications on here. Requires iOS 16.4 or later.";
/** Inside the iPhone app web push is unavailable; native notifications are a later update. */
export const NATIVE_HINT =
  "Notifications in the iPhone app are coming in a later update. For now, Quanto notifies you while it’s open.";
export const DENIED_HINT =
  "Notifications are blocked for this site. Allow them in your browser’s site settings, then come back here.";

export const pushSupported = () =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;
export const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;

let registration: Promise<ServiceWorkerRegistration | null> | null = null;
/** Registers /sw.js once (app-shell cache + push display). Safe to call repeatedly. */
export function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
    return Promise.resolve(null);
  registration ??= navigator.serviceWorker
    .register("/sw.js", { scope: "/", updateViaCache: "none" })
    .catch(() => null);
  return registration;
}
async function activeRegistration() {
  if (!(await registerServiceWorker()))
    throw Error("Service worker unavailable.");
  // pushManager.subscribe needs an active worker; first install can take a moment.
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(Error("Service worker did not start.")), 15000),
    ),
  ]);
}

const prefKey = (i: Identity) => "quanto.push." + i.card.id;
const keyBytes = (s: string) => {
  const b = atob(
    s.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (s.length % 4)) % 4),
  );
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const sameKey = (a: ArrayBuffer | null, b: Uint8Array) =>
  !!a &&
  a.byteLength === b.length &&
  new Uint8Array(a).every((x, n) => x === b[n]);

export async function loadPushConfig(): Promise<PushConfig> {
  let config: PushConfig = { enabled: false };
  try {
    const r = await apiFetch("push-config", {
      signal: AbortSignal.timeout(10000),
    });
    const body = r.ok ? await r.json() : null;
    if (body?.enabled === true && typeof body.key === "string")
      config = { enabled: true, key: body.key };
  } catch {}
  set({ config });
  return config;
}

/** This browser's subscription for the relay's current key, or null. */
async function deviceSubscription(config: PushConfig) {
  const reg = await activeRegistration();
  const sub = await reg.pushManager.getSubscription();
  if (
    sub &&
    config.key &&
    !sameKey(sub.options.applicationServerKey, keyBytes(config.key))
  ) {
    // The relay rotated its VAPID key; the old subscription can no longer be used.
    await sub.unsubscribe().catch(() => false);
    return null;
  }
  return sub;
}
async function subscribeDevice(config: PushConfig) {
  const reg = await activeRegistration();
  return (
    (await deviceSubscription(config)) ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(config.key!),
    }))
  );
}

/**
 * Turns on alerts for this device. Call directly from a click handler: the permission
 * prompt is the first await so browsers (Safari especially) still see the user gesture.
 * Returns an error message, or null on success.
 */
export async function enablePush(identity: Identity): Promise<string | null> {
  if (!pushSupported())
    return isIos() && !isStandalone()
      ? IOS_HINT
      : "This browser can’t receive web push notifications.";
  const permission =
    Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
  if (permission !== "granted")
    return permission === "denied"
      ? DENIED_HINT
      : "Notifications were not allowed. Try again when you’re ready.";
  try {
    const config = state.config?.enabled
      ? state.config
      : await loadPushConfig();
    if (!config.enabled)
      return "Notifications are not enabled on this relay yet.";
    const sub = await subscribeDevice(config);
    await api(identity, "push-subscribe", { endpoint: sub.endpoint });
    localStorage.setItem(prefKey(identity), "1");
    set({ device: "on" });
    return null;
  } catch (e) {
    set({ device: "off" });
    return (e as Error).message || "Could not turn on notifications.";
  }
}

/** Turns off alerts for this device only (other devices and mutes are unchanged). */
export async function disablePush(identity: Identity): Promise<string | null> {
  localStorage.removeItem(prefKey(identity));
  set({ device: "off" });
  try {
    const sub = state.config ? await deviceSubscription(state.config) : null;
    if (sub) {
      await api(identity, "push-unsubscribe", { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    return null;
  } catch (e) {
    return (e as Error).message || "Could not turn off notifications.";
  }
}

/** Mutes or unmutes one chat (contact id or group id) on every device. */
export async function setChatMuted(
  identity: Identity,
  chat: string,
  muted: boolean,
) {
  await api(identity, "push-mute", { chat, muted });
  set({
    muted: muted
      ? [...new Set([...state.muted, chat])]
      : state.muted.filter((c) => c !== chat),
  });
}
/** Pauses or resumes every alert for this account on every device. */
export async function setPushPaused(identity: Identity, paused: boolean) {
  await api(identity, "push-mute", { chat: "*", muted: paused });
  set({ paused });
}

/** Hook for chat headers: `{ available, muted, toggle }` for one conversation. */
export function useChatMute(
  identity: Identity | undefined,
  chat: string | undefined,
) {
  const s = usePushState();
  return {
    available: !!identity && !!chat && !!s.config?.enabled,
    muted: !!chat && s.muted.includes(chat),
    toggle: () =>
      identity && chat
        ? setChatMuted(identity, chat, !s.muted.includes(chat))
        : Promise.resolve(),
  };
}

async function closeShown() {
  try {
    const reg = await registerServiceWorker();
    for (const n of (await reg?.getNotifications()) || []) n.close();
  } catch {}
}

/**
 * Mount once in the app with the unlocked identity (undefined when locked). It loads the
 * relay settings, re-registers this device if the user turned alerts on earlier, clears
 * shown alerts when Quanto is in view, and detaches the device on lock or account switch.
 */
export function usePushSession(identity: Identity | undefined) {
  const id = identity?.card.id;
  const current = useRef(identity),
    previous = useRef<Identity | undefined>(undefined);
  current.current = identity;
  useEffect(() => {
    const before = previous.current;
    previous.current = current.current;
    if (before && before.card.id !== id) void detach(before);
    const me = current.current;
    if (!me) {
      state = initial;
      listeners.forEach((l) => l());
      return;
    }
    let live = true;
    void (async () => {
      const config = await loadPushConfig();
      if (!live || !config.enabled) return;
      try {
        const s = await api(me, "push-config", {});
        if (live)
          set({
            muted: Array.isArray(s.muted) ? s.muted : [],
            paused: s.paused === true,
          });
      } catch {}
      if (live) await reattach(me, config);
    })();
    const onView = () => {
      if (document.visibilityState === "visible") void closeShown();
    };
    document.addEventListener("visibilitychange", onView);
    onView();
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onView);
    };
  }, [id]);
}
async function reattach(identity: Identity, config: PushConfig) {
  if (localStorage.getItem(prefKey(identity)) !== "1")
    return set({ device: "off" });
  if (!pushSupported() || Notification.permission !== "granted") {
    localStorage.removeItem(prefKey(identity));
    return set({ device: "off" });
  }
  try {
    const sub = await subscribeDevice(config);
    await api(identity, "push-subscribe", { endpoint: sub.endpoint });
    set({ device: "on" });
  } catch {
    set({ device: "off" });
  }
}
/** On lock: stop this device receiving alerts for that account. The preference is kept. */
async function detach(identity: Identity) {
  try {
    if (localStorage.getItem(prefKey(identity)) !== "1" || !pushSupported())
      return;
    const reg = await registerServiceWorker();
    const sub = await reg?.pushManager.getSubscription();
    if (sub)
      await api(identity, "push-unsubscribe", { endpoint: sub.endpoint });
  } catch {}
}
