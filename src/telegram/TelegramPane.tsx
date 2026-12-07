import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  FileText,
  Info,
  LogOut,
  Paperclip,
  Pin,
  QrCode,
  RefreshCw,
  Reply,
  Search,
  Send,
  Smartphone,
  VolumeX,
  X,
} from "lucide-react";
import { encode } from "uqr";
import { engine, type TgChat, type TgMsg } from "./engine";
import { tgConfigured } from "./config";
import { openImage } from "../Lightbox";
import { pasteToAttach } from "../paste";
import "./telegram.css";

const useTg = () => useSyncExternalStore(engine.subscribe, engine.get);

/** Calls `fn` once when the element comes near the screen. */
function useNearScreen<T extends Element>(fn: () => void, on = true) {
  const ref = useRef<T>(null);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          latest.current();
          io.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [on]);
  return ref;
}

const initials = (t: string) =>
  t
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join("")
    .toUpperCase() || "?";

function TgAvatar({ chat, pic }: { chat: TgChat; pic?: string }) {
  const ref = useNearScreen<HTMLSpanElement>(
    () => engine.want("a:" + chat.id),
    chat.hasPhoto && !pic,
  );
  return (
    <span
      ref={ref}
      className={"avatar tg-avatar color-" + (Math.abs(chat.id) % 5)}
      aria-hidden="true"
    >
      {pic ? <img src={pic} alt="" /> : initials(chat.title)}
    </span>
  );
}

const clock = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function listTime(t: number) {
  if (!t) return "";
  const d = new Date(t),
    now = new Date();
  if (d.toDateString() === now.toDateString()) return clock(t);
  if (now.getTime() - t < 6 * 864e5)
    return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}
const dayLabel = (t: number) =>
  new Date(t).toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
export function preview(m: TgMsg | null, kind: TgChat["kind"]) {
  if (!m) return "";
  if (m.service) return (m.from ? m.from + " " : "") + m.service;
  const body = [m.media, m.text].filter(Boolean).join(" · ") || "Message";
  const who = m.out ? "You" : kind === "group" ? m.from.split(" ")[0] : "";
  return who ? who + ": " + body : body;
}

/** Plain text with http(s) links made clickable. */
function Linked({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
  let at = 0,
    m: RegExpExecArray | null,
    n = 0;
  while ((m = re.exec(text))) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(
      <a key={n++} href={m[0]} target="_blank" rel="noopener noreferrer">
        {m[0]}
      </a>,
    );
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function Qr({ text }: { text: string }) {
  const path = useMemo(() => {
    const { data, size } = encode(text, { ecc: "M", border: 0 });
    let d = "";
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) if (data[y][x]) d += `M${x} ${y}h1v1h-1z`;
    return { d, size };
  }, [text]);
  return (
    <svg
      className="tg-qr"
      viewBox={`-2 -2 ${path.size + 4} ${path.size + 4}`}
      role="img"
      aria-label="Telegram login QR code"
      shapeRendering="crispEdges"
    >
      <rect x="-2" y="-2" width={path.size + 4} height={path.size + 4} fill="#fff" />
      <path d={path.d} fill="#0c1727" />
    </svg>
  );
}

function Connect({ vaultKey, owner }: { vaultKey: CryptoKey; owner: string }) {
  const s = useTg();
  const [method, setMethod] = useState<"qr" | "phone">("qr");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(false);
  useEffect(() => {
    if (method !== "qr" || s.phase !== "login" || started.current) return;
    started.current = true;
    void engine.loginQr(vaultKey, owner);
  }, [method, s.phase, attempt]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const usePhone = () => {
    setMethod("phone");
    started.current = false;
    void engine.cancelLogin();
  };
  const useQr = () => {
    started.current = false;
    setMethod("qr");
    void engine.cancelLogin();
  };
  return (
    <div className="tg-connect">
      <div className="tg-connect-card">
        <h2>Bring your Telegram chats</h2>
        <p className="tg-lede">
          Read and answer your Telegram chats, groups and channels here, next to
          Quanto.
        </p>
        {s.phase === "password" ? (
          <form
            className="tg-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (pw) void run(() => engine.submitPassword(pw)).then(() => setPw(""));
            }}
          >
            <label>
              Your Telegram two-step verification password
              <input
                type="password"
                autoComplete="off"
                autoFocus
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                aria-label="Telegram password"
              />
            </label>
            {s.hint && <small>Hint: {s.hint}</small>}
            <button className="primary" disabled={!pw || busy}>
              {busy ? "Checking…" : "Continue"}
            </button>
          </form>
        ) : s.phase === "code" ? (
          <form
            className="tg-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (code) void run(() => engine.submitCode(code));
            }}
          >
            <p>{s.codeInfo}</p>
            <label>
              Code
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value)}
                aria-label="Telegram login code"
              />
            </label>
            <button className="primary" disabled={!code || busy}>
              {busy ? "Checking…" : "Sign in"}
            </button>
            <button type="button" className="tg-link" onClick={usePhone}>
              Use a different number
            </button>
          </form>
        ) : method === "qr" ? (
          <div className="tg-qr-box">
            {(s.qr || !s.error) && (
              <div className="tg-qr-frame">
                {s.qr ? (
                  <Qr text={s.qr} />
                ) : (
                  <span className="tg-qr-wait">
                    <span className="spinner" aria-label="Getting a code" />
                  </span>
                )}
                {s.scanned && (
                  <span className="tg-qr-done">Scanned — signing in…</span>
                )}
              </div>
            )}
            <ol>
              <li>Open Telegram on your phone</li>
              <li>
                Go to <b>Settings → Devices → Link Desktop Device</b>
              </li>
              <li>Point your phone at this code</li>
            </ol>
            {s.error && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  started.current = false;
                  setAttempt((n) => n + 1);
                }}
              >
                <RefreshCw size={15} /> New code
              </button>
            )}
            <button type="button" className="tg-link" onClick={usePhone}>
              <Smartphone size={15} /> Sign in with phone number instead
            </button>
          </div>
        ) : (
          <form
            className="tg-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (phone) void run(() => engine.sendCode(vaultKey, owner, phone));
            }}
          >
            <label>
              Phone number on your Telegram account
              <input
                type="tel"
                autoComplete="tel"
                placeholder="+44 7700 900123"
                autoFocus
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                aria-label="Telegram phone number"
              />
            </label>
            <button className="primary" disabled={!phone || busy}>
              {busy ? "Sending…" : "Send code"}
            </button>
            <button type="button" className="tg-link" onClick={useQr}>
              <QrCode size={15} /> Use a QR code instead
            </button>
          </form>
        )}
        {s.error && <p className="tg-error" role="alert">{s.error}</p>}
        <p className="tg-fine">
          <Info size={14} />
          <span>
            Your Telegram login stays on this device, encrypted with your Quanto
            password; Quanto's server never sees it. Telegram chats keep Telegram's
            own security — they are not protected by Quanto's end-to-end encryption.
          </span>
        </p>
      </div>
    </div>
  );
}

function ChatList({ onOpen }: { onOpen: (id: number) => void }) {
  const s = useTg();
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? s.chats.filter((c) => c.title.toLowerCase().includes(t)) : s.chats;
  }, [s.chats, q]);
  return (
    <div className="tg-list">
      <label className="tg-search">
        <Search size={15} />
        <input
          placeholder="Search Telegram chats"
          aria-label="Search Telegram chats"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      {!s.chats.length && (
        <div className="tg-skeleton" aria-label="Loading Telegram chats">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      )}
      {list.map((c) => (
        <button key={c.id} className="tg-row" onClick={() => onOpen(c.id)}>
          <TgAvatar chat={c} pic={s.pics["a:" + c.id]} />
          <span className="tg-row-main">
            <span className="tg-row-top">
              <strong>{c.title}</strong>
              {c.muted && <VolumeX size={13} aria-label="Muted" />}
              <time>{listTime(c.date)}</time>
            </span>
            <span className="tg-row-bottom">
              <span className="tg-preview">{preview(c.last, c.kind)}</span>
              {c.unread > 0 ? (
                <span className={"unread-badge" + (c.muted ? " muted" : "")}>
                  {c.unread > 999 ? "999+" : c.unread}
                </span>
              ) : (
                c.pinned && <Pin className="pin-mark" size={13} aria-label="Pinned" />
              )}
            </span>
          </span>
        </button>
      ))}
      {q && !list.length && <p className="list-empty">No Telegram chats match “{q}”.</p>}
    </div>
  );
}

function TgPhoto({ m, pic }: { m: TgMsg; pic?: string }) {
  const k = "m:" + m.chat + ":" + m.id;
  const ref = useNearScreen<HTMLButtonElement>(() => engine.want(k), !pic);
  return (
    <button
      ref={ref}
      type="button"
      className="tg-photo"
      aria-label="Open photo"
      onClick={() => pic && openImage(pic, "Telegram photo.jpg")}
    >
      {pic ? <img src={pic} alt="" /> : <span className="tg-photo-wait" />}
    </button>
  );
}

function ChatView({ chat }: { chat: TgChat }) {
  const s = useTg();
  const msgs = s.msgs[chat.id];
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prevHeight = useRef(0);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [reply, setReply] = useState<TgMsg | null>(null);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void engine.open(chat.id);
    const seen = () =>
      engine.setViewing(document.visibilityState === "visible" ? chat.id : null);
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      engine.setViewing(null);
    };
  }, [chat.id]);
  // Keep the view pinned to the newest message, and steady when older ones load above.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else if (prevHeight.current && el.scrollHeight > prevHeight.current && el.scrollTop < 200)
      el.scrollTop += el.scrollHeight - prevHeight.current;
    prevHeight.current = el.scrollHeight;
  }, [msgs]);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < 120) void engine.older(chat.id);
  };
  const byId = useMemo(() => new Map((msgs || []).map((m) => [m.id, m])), [msgs]);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if ((!t && !file) || sending) return;
    setSending(true);
    setErr("");
    try {
      await engine.send(chat.id, t, reply?.id ?? null, file ?? undefined);
      setText("");
      setFile(null);
      setReply(null);
      atBottom.current = true;
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setSending(false);
      box.current?.focus();
    }
  }
  const attach = (f: File) => {
    if (f.size > 50 * 1024 * 1024) return setErr("Files up to 50 MB for now.");
    setErr("");
    setFile(f);
    box.current?.focus();
  };
  const filePreview = useMemo(
    () => (file && /^image\//.test(file.type) ? URL.createObjectURL(file) : ""),
    [file],
  );
  useEffect(() => () => void (filePreview && URL.revokeObjectURL(filePreview)), [filePreview]);
  return (
    <>
      <div className="tg-notice">
        <Info size={14} /> Telegram chat · protected by Telegram, not by Quanto's
        end-to-end encryption
      </div>
      <div className="tg-messages" ref={scroller} onScroll={onScroll}>
        {!msgs ? (
          <div className="tg-skeleton tg-skeleton-msgs">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} />
            ))}
          </div>
        ) : (
          <>
            {s.full[chat.id] && <p className="tg-start">Start of the chat</p>}
            {msgs.map((m, i) => {
              const prev = msgs[i - 1];
              const newDay =
                !prev || new Date(prev.date).toDateString() !== new Date(m.date).toDateString();
              const quoted = m.replyTo ? byId.get(m.replyTo) : undefined;
              const pic = m.photo ? s.pics["m:" + chat.id + ":" + m.id] : undefined;
              return (
                <Fragment key={m.id}>
                  {newDay && (
                    <div className="day-divider">
                      <span>{dayLabel(m.date)}</span>
                    </div>
                  )}
                  {m.service ? (
                    <p className="tg-service">
                      {m.from ? m.from + " " : ""}
                      {m.service}
                    </p>
                  ) : (
                    <div
                      className={"message-row " + (m.out ? "outgoing" : "incoming")}
                      data-tg-id={m.id}
                    >
                      <div
                        className={
                          "message-bubble tg-bubble" +
                          (m.photo && !m.text && !m.replyTo ? " photo-only" : "")
                        }
                      >
                        {!m.out && chat.kind === "group" && prev?.fromId !== m.fromId && (
                          <span className="tg-from">{m.from}</span>
                        )}
                        {m.replyTo && (
                          <button
                            type="button"
                            className="tg-quote"
                            onClick={() =>
                              scroller.current
                                ?.querySelector(`[data-tg-id="${m.replyTo}"]`)
                                ?.scrollIntoView({ block: "center", behavior: "smooth" })
                            }
                          >
                            <b>{quoted ? (quoted.out ? "You" : quoted.from) : "Reply"}</b>
                            <span>{quoted ? preview({ ...quoted, from: "", out: false }, "user") : "Earlier message"}</span>
                          </button>
                        )}
                        {m.photo && <TgPhoto m={m} pic={pic} />}
                        {!m.photo && m.media && (
                          <span className="tg-media">
                            <FileText size={15} /> {m.media}
                          </span>
                        )}
                        {m.text && (
                          <p>
                            <Linked text={m.text} />
                          </p>
                        )}
                        <span className="message-meta">
                          <time>{clock(m.date)}</time>
                        </span>
                        {chat.canWrite && (
                          <button
                            type="button"
                            className="tg-reply-btn"
                            aria-label="Reply"
                            onClick={() => {
                              setReply(m);
                              box.current?.focus();
                            }}
                          >
                            <Reply size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
          </>
        )}
      </div>
      {chat.canWrite ? (
        <form className="composer tg-composer" onSubmit={submit} {...pasteToAttach(attach)}>
          {(reply || file) && (
            <div className="tg-compose-extra">
              {reply && (
                <span className="tg-replying">
                  <Reply size={14} /> {reply.out ? "You" : reply.from}:{" "}
                  {preview({ ...reply, from: "", out: false }, "user").slice(0, 80)}
                  <button type="button" aria-label="Cancel reply" onClick={() => setReply(null)}>
                    <X size={14} />
                  </button>
                </span>
              )}
              {file && (
                <span className="tg-replying">
                  {filePreview ? (
                    <img className="attachment-thumb" src={filePreview} alt="" />
                  ) : (
                    <FileText size={15} />
                  )}
                  {file.name}
                  <button type="button" aria-label="Remove attachment" onClick={() => setFile(null)}>
                    <X size={14} />
                  </button>
                </span>
              )}
            </div>
          )}
          <button
            type="button"
            className="icon-button attach-button"
            aria-label="Attach file"
            onClick={() => pick.current?.click()}
          >
            <Paperclip size={23} />
          </button>
          <input
            ref={pick}
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) attach(f);
              e.target.value = "";
            }}
          />
          <textarea
            ref={box}
            aria-label="Telegram message"
            placeholder={file ? "Add a caption…" : "Write a Telegram message…"}
            rows={1}
            maxLength={4096}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <button
            className="send-button"
            aria-label="Send Telegram message"
            disabled={sending || (!text.trim() && !file)}
          >
            {sending ? <span className="spinner" /> : <Send size={20} />}
          </button>
          {err && <p className="tg-error tg-send-error" role="alert">{err}</p>}
        </form>
      ) : (
        <p className="tg-readonly">Only admins can post in this channel.</p>
      )}
    </>
  );
}

export default function TelegramPane({
  vaultKey,
  owner,
  close,
}: {
  vaultKey: CryptoKey;
  owner: string;
  close: () => void;
}) {
  const s = useTg();
  const [open, setOpen] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (tgConfigured) void engine.boot(vaultKey, owner);
  }, [vaultKey, owner]);
  const chat = open === null ? undefined : s.chats.find((c) => c.id === open);
  useEffect(() => {
    if (open !== null && s.phase === "ready" && s.chats.length && !chat) setOpen(null);
  }, [open, chat, s.phase, s.chats.length]);
  const back = chat ? () => setOpen(null) : close;
  return (
    <div className="tg-pane">
      <header className="chat-header tg-header">
        <button
          className="icon-button"
          aria-label={chat ? "Back to Telegram chats" : "Back to messages"}
          onClick={back}
        >
          <ArrowLeft />
        </button>
        {chat ? (
          <>
            <TgAvatar chat={chat} pic={s.pics["a:" + chat.id]} />
            <div className="tg-title">
              <strong>{chat.title}</strong>
              <span>
                Telegram ·{" "}
                {chat.kind === "group" ? "group" : chat.kind === "channel" ? "channel" : chat.kind === "bot" ? "bot" : "chat"}
              </span>
            </div>
          </>
        ) : (
          <div className="tg-title">
            <strong>Telegram</strong>
            <span>
              {s.phase === "ready"
                ? "Connected as " + s.me
                : s.phase === "connecting"
                  ? "Connecting…"
                  : "Your Telegram chats, inside Quanto"}
            </span>
          </div>
        )}
        {!chat && s.phase === "ready" && (
          <div className="tg-header-actions">
            {leaving ? (
              <>
                <span>Disconnect Telegram?</span>
                <button
                  className="secondary danger"
                  onClick={() => {
                    setLeaving(false);
                    void engine.logout();
                  }}
                >
                  Disconnect
                </button>
                <button className="secondary" onClick={() => setLeaving(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button
                className="icon-button"
                aria-label="Disconnect Telegram"
                title="Disconnect Telegram"
                onClick={() => setLeaving(true)}
              >
                <LogOut size={19} />
              </button>
            )}
          </div>
        )}
      </header>
      {!tgConfigured ? (
        <div className="tg-connect">
          <div className="tg-connect-card">
            <h2>Telegram is coming</h2>
            <p className="tg-lede">
              Connecting Telegram accounts isn't switched on yet.
            </p>
          </div>
        </div>
      ) : s.phase === "idle" || s.phase === "connecting" ? (
        <div className="tg-connect">
          <span className="spinner" aria-label="Connecting to Telegram" />
        </div>
      ) : s.phase === "error" ? (
        <div className="tg-connect">
          <div className="tg-connect-card">
            <p className="tg-error" role="alert">{s.error}</p>
            <button className="primary" onClick={() => engine.retry()}>
              <RefreshCw size={15} /> Try again
            </button>
          </div>
        </div>
      ) : s.phase !== "ready" ? (
        <Connect vaultKey={vaultKey} owner={owner} />
      ) : chat ? (
        <ChatView key={chat.id} chat={chat} />
      ) : (
        <ChatList onOpen={setOpen} />
      )}
    </div>
  );
}
