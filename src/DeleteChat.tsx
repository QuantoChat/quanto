import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { sanitizeName, type Contact } from "./crypto";

/** Telegram-style confirmation: delete for me, or tick to delete for both. */
export default function DeleteChatDialog({
  contact,
  self,
  run,
  close,
}: {
  contact: Contact;
  /** Saved Messages: clearing always removes the stored notes too. */
  self: boolean;
  run: (both: boolean) => Promise<void>;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [both, setBoth] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  const name = sanitizeName(contact.card.name) || "this person";
  async function go() {
    setBusy(true);
    setError("");
    try {
      await run(self || both);
      close();
    } catch (e) {
      setError((e as Error).message || "Could not delete the chat.");
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="confirm-sheet"
      aria-labelledby="delete-chat-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
    >
      <span className="confirm-icon">
        <Trash2 size={22} />
      </span>
      <h2 id="delete-chat-title">
        {self ? "Clear Saved Messages?" : `Delete chat with ${name}?`}
      </h2>
      <p>
        {self
          ? "Every note here is removed from all your devices. This can’t be undone."
          : "The messages are removed from all your devices. This can’t be undone."}
      </p>
      {!self && (
        <label className="confirm-check">
          <input
            type="checkbox"
            checked={both}
            disabled={busy}
            onChange={(e) => setBoth(e.target.checked)}
          />
          Also delete for {name}
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="confirm-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={close}
        >
          Cancel
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={() => void go()}
        >
          {busy ? "Deleting…" : self ? "Clear" : "Delete"}
        </button>
      </div>
    </dialog>
  );
}
