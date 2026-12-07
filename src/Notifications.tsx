import { useState } from "react";
import { Bell, BellOff } from "lucide-react";
import type { Identity } from "./crypto";
import {
  usePushState,
  useChatMute,
  enablePush,
  disablePush,
  setPushPaused,
  pushSupported,
  isIos,
  isStandalone,
  IOS_HINT,
  NATIVE_HINT,
  DENIED_HINT,
} from "./push";
import { NATIVE_APP } from "./endpoint";
import "./notifications.css";

/** Settings section: this device on/off, global pause, and what an alert reveals. */
export function NotificationSettings({ identity }: { identity: Identity }) {
  const s = usePushState();
  const [busy, setBusy] = useState(false),
    [note, setNote] = useState("");
  const supported = pushSupported();
  const permission = supported ? Notification.permission : "default";
  async function run(task: () => Promise<string | null>) {
    setBusy(true);
    setNote("");
    try {
      setNote((await task()) || "");
    } catch (e) {
      setNote((e as Error).message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }
  let body;
  if (!s.config) body = <p className="muted">Checking the relay…</p>;
  else if (!s.config.enabled)
    body = (
      <p className="muted">This relay hasn’t turned on notifications yet.</p>
    );
  else if (!supported)
    body = (
      <p className="muted">
        {NATIVE_APP
          ? NATIVE_HINT
          : isIos() && !isStandalone()
          ? IOS_HINT
          : "This browser can’t receive web push notifications."}
      </p>
    );
  else
    body = (
      <>
        {permission === "denied" && s.device !== "on" ? (
          <p className="muted">{DENIED_HINT}</p>
        ) : (
          <button
            className="secondary"
            disabled={busy || s.device === "unknown"}
            aria-pressed={s.device === "on"}
            onClick={() =>
              void run(() =>
                s.device === "on"
                  ? disablePush(identity)
                  : enablePush(identity),
              )
            }
          >
            {s.device === "on" ? <BellOff size={17} /> : <Bell size={17} />}
            {busy
              ? "Working…"
              : s.device === "on"
                ? "Turn off on this device"
                : "Turn on for this device"}
          </button>
        )}
        <label className="push-pause">
          <input
            type="checkbox"
            checked={s.paused}
            disabled={busy}
            onChange={(e) => {
              const paused = e.target.checked;
              void run(async () => {
                await setPushPaused(identity, paused);
                return null;
              });
            }}
          />
          Pause all notifications on every device
        </label>
      </>
    );
  return (
    <div className="settings-section push-settings">
      <h3>
        <Bell size={20} />
        Notifications
      </h3>
      <p className="muted">
        Alerts say only “New message” or “Incoming call”. No names or text are
        sent. Your browser’s push service (Google, Apple or Mozilla) can still
        see when an alert reaches this device.
      </p>
      {body}
      {note && (
        <p className="push-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** Chat-header button: mutes message alerts for one contact or group (calls still ring). */
export function MuteButton({
  identity,
  chat,
}: {
  identity: Identity;
  chat: string;
}) {
  const m = useChatMute(identity, chat);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  if (!m.available) return null;
  const label = failed
    ? "Could not change notifications. Try again."
    : m.muted
      ? "Unmute notifications"
      : "Mute notifications";
  return (
    <button
      className={"icon-button" + (m.muted ? " chosen" : "")}
      aria-label={label}
      aria-pressed={m.muted}
      title={label}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        m.toggle()
          .then(() => setFailed(false))
          .catch(() => setFailed(true))
          .finally(() => setBusy(false));
      }}
    >
      {m.muted ? <BellOff size={20} /> : <Bell size={20} />}
    </button>
  );
}
