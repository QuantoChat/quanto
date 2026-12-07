import { useEffect, useRef, useState } from "react";
import {
  MoreHorizontal,
  Copy,
  Forward,
  Check,
  Reply,
  Pencil,
  Trash2,
  Pin,
  PinOff,
} from "lucide-react";
import type { Content } from "./crypto";
import { QUICK_REACTIONS } from "./features";
export default function MessageActions({
  content,
  onForward,
  onReply,
  onEdit,
  onDelete,
  onPin,
  pinned,
  onReact,
  myReaction,
}: {
  content: Content;
  onForward: (c: Content) => void;
  onReply?: () => void;
  /** Only for your own text messages. */
  onEdit?: () => void;
  /** Only for your own messages: deletes for everyone. */
  onDelete?: () => void;
  onPin?: () => void;
  pinned?: boolean;
  onReact?: (emoji: string) => void;
  myReaction?: string;
}) {
  const [open, setOpen] = useState(false),
    [copied, setCopied] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [down, setDown] = useState(false),
    [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  // Touch screens: press and hold a message to open this menu (as in other messengers).
  useEffect(() => {
    const bubble = root.current?.closest<HTMLElement>(
      ".message-bubble, .group-bubble, .channel-post",
    );
    if (!bubble || !matchMedia("(hover: none)").matches) return;
    let timer = 0,
      x = 0,
      y = 0,
      fired = 0;
    const clear = () => {
      clearTimeout(timer);
      timer = 0;
    };
    const start = (e: TouchEvent) => {
      clear();
      const t = e.target as Element;
      if (
        e.touches.length !== 1 ||
        t.closest("button, a, input, textarea, label, video, audio, .message-menu")
      )
        return;
      x = e.touches[0].clientX;
      y = e.touches[0].clientY;
      timer = window.setTimeout(() => {
        timer = 0;
        trigger.current?.click();
        // Set after opening: the guard below must not swallow that click.
        fired = Date.now();
        navigator.vibrate?.(8);
      }, 450);
    };
    const move = (e: TouchEvent) => {
      const p = e.touches[0];
      if (timer && p && Math.hypot(p.clientX - x, p.clientY - y) > 10) clear();
    };
    // The tap that ends a long press must not also act on the message.
    const swallow = (e: Event) => {
      if (Date.now() - fired < 700) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const noMenu = (e: Event) => e.preventDefault();
    bubble.addEventListener("touchstart", start, { passive: true });
    bubble.addEventListener("touchmove", move, { passive: true });
    bubble.addEventListener("touchend", clear);
    bubble.addEventListener("touchcancel", clear);
    bubble.addEventListener("click", swallow, true);
    bubble.addEventListener("contextmenu", noMenu);
    return () => {
      clear();
      bubble.removeEventListener("touchstart", start);
      bubble.removeEventListener("touchmove", move);
      bubble.removeEventListener("touchend", clear);
      bubble.removeEventListener("touchcancel", clear);
      bubble.removeEventListener("click", swallow, true);
      bubble.removeEventListener("contextmenu", noMenu);
    };
  }, []);
  const run = (f?: () => void) => () => {
    setOpen(false);
    f?.();
  };
  return (
    <div className="message-actions" ref={root}>
      <button
        ref={trigger}
        className="message-more"
        type="button"
        aria-label="Message actions"
        aria-expanded={open}
        onClick={() => {
          // Open toward whichever side of the scrolling chat has more room.
          const r = trigger.current?.getBoundingClientRect();
          const box = trigger.current
            ?.closest(".message-scroll, .group-messages, .channel-posts")
            ?.getBoundingClientRect();
          if (r)
            setDown(
              r.top - (box?.top ?? 0) < (box?.bottom ?? innerHeight) - r.bottom,
            );
          setOpen(!open);
          setCopied(false);
          setConfirmDelete(false);
          setError("");
        }}
      >
        <MoreHorizontal size={17} />
      </button>
      {open && (
        <div
          className={"message-menu" + (down ? " opens-down" : "")}
          role="group"
          aria-label="Message actions"
        >
          {onReact && (
            <div className="quick-reactions" role="group" aria-label="React">
              {QUICK_REACTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-label={"React " + e}
                  aria-pressed={myReaction === e}
                  className={myReaction === e ? "mine" : ""}
                  onClick={run(() => onReact(myReaction === e ? "" : e))}
                >
                  {e}
                </button>
              ))}
            </div>
          )}
          {onReply && (
            <button type="button" onClick={run(onReply)}>
              <Reply size={16} /> Reply
            </button>
          )}
          {content.text && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(content.text)
                  .then(() => setCopied(true))
                  .catch(() =>
                    setError(
                      "Select the text and use your browser's Copy action.",
                    ),
                  );
              }}
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}{" "}
              {copied ? "Copied" : "Copy text"}
            </button>
          )}
          {onEdit && (
            <button type="button" onClick={run(onEdit)}>
              <Pencil size={16} /> Edit
            </button>
          )}
          {onPin && (
            <button type="button" onClick={run(onPin)}>
              {pinned ? <PinOff size={16} /> : <Pin size={16} />}
              {pinned ? "Unpin" : "Pin"}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onForward(content);
            }}
          >
            <Forward size={16} />
            Forward
          </button>
          {onDelete &&
            (confirmDelete ? (
              <button
                type="button"
                className="danger"
                onClick={run(onDelete)}
              >
                <Trash2 size={16} /> Delete for everyone?
              </button>
            ) : (
              <button
                type="button"
                className="danger"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={16} /> Delete
              </button>
            ))}
          {error && <p>{error}</p>}
        </div>
      )}
    </div>
  );
}
