import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  X,
  Reply,
  Pencil,
  Pin,
  Mic,
  Square,
  Play,
  Pause,
  BarChart3,
  Clock,
  Timer,
  BellOff,
  Plus,
  Trash2,
  CalendarClock,
  Video,
  Wallet,
} from "lucide-react";
import { un64, type Content } from "./crypto";
import { cacheKey, downloadFile, fileIdentity, recallFile, rememberFile } from "./blobs";
import {
  TIMERS,
  timerLabel,
  excerpt,
  type View,
  type ReactionSummary,
} from "./features";
import RichText from "./RichText";

export function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className="modal"
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button className="icon-button" aria-label="Close dialog" onClick={close}>
          <X />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

export function ReplyQuote({
  reply,
  name,
  onJump,
}: {
  reply: NonNullable<View["replyTo"]>;
  name: string;
  onJump: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="reply-quote"
      onClick={() => onJump(reply.id)}
      disabled={reply.gone}
    >
      <strong>{name}</strong>
      <span>{reply.gone ? "Message deleted" : reply.text}</span>
    </button>
  );
}

export function ReactionBar({
  reactions,
  onToggle,
}: {
  reactions: ReactionSummary[];
  onToggle: (emoji: string) => void;
}) {
  if (!reactions.length) return null;
  return (
    <div className="reaction-bar">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          className={"reaction-chip" + (r.mine ? " mine" : "")}
          aria-pressed={r.mine}
          aria-label={`${r.emoji} ${r.count}${r.mine ? ", including you" : ""}`}
          onClick={() => onToggle(r.mine ? "" : r.emoji)}
        >
          <span>{r.emoji}</span>
          <small>{r.count}</small>
        </button>
      ))}
    </div>
  );
}

export function PollCard({
  poll,
  state,
  onVote,
  disabled,
}: {
  poll: NonNullable<Content["poll"]>;
  state: NonNullable<View["poll"]>;
  onVote: (opts: number[]) => void;
  disabled?: boolean;
}) {
  const voted = state.mine.length > 0;
  const total = state.counts.reduce((a, b) => a + b, 0) || 1;
  return (
    <div className="poll-card">
      <div className="poll-head">
        <BarChart3 size={15} />
        <span>{poll.multi ? "Poll · multiple answers" : "Poll"}</span>
      </div>
      <strong className="poll-q">{poll.q}</strong>
      <ul>
        {poll.opts.map((o, i) => {
          const mine = state.mine.includes(i);
          const pct = Math.round((state.counts[i] / total) * 100);
          return (
            <li key={i}>
              <button
                type="button"
                className={"poll-opt" + (mine ? " mine" : "")}
                disabled={disabled}
                aria-pressed={mine}
                onClick={() => {
                  if (poll.multi)
                    onVote(
                      mine
                        ? state.mine.filter((x) => x !== i)
                        : [...state.mine, i].sort(),
                    );
                  else onVote(mine ? [] : [i]);
                }}
              >
                {voted && (
                  <span className="poll-fill" style={{ width: pct + "%" }} />
                )}
                <span className="poll-label">{o}</span>
                {voted && <small>{pct}%</small>}
              </button>
            </li>
          );
        })}
      </ul>
      <small className="poll-foot">
        {state.voters === 1 ? "1 vote" : state.voters + " votes"}
        {voted ? " · tap your answer again to retract" : ""}
      </small>
    </div>
  );
}

export function PinnedBar({
  pinned,
  onJump,
  onUnpin,
}: {
  pinned: View[];
  onJump: (id: string) => void;
  onUnpin: (id: string) => void;
}) {
  const [i, setI] = useState(0);
  if (!pinned.length) return null;
  const v = pinned[Math.min(i, pinned.length - 1)];
  return (
    <div className="pinned-bar">
      <Pin size={15} />
      <button
        type="button"
        className="pinned-text"
        onClick={() => {
          onJump(v.id);
          setI((i + 1) % pinned.length);
        }}
      >
        <strong>
          Pinned message{pinned.length > 1 ? ` ${i + 1} of ${pinned.length}` : ""}
        </strong>
        <span>{excerpt({ ...v.m.content, text: v.text }) || "Attachment"}</span>
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Unpin message"
        onClick={() => onUnpin(v.id)}
      >
        <X size={15} />
      </button>
    </div>
  );
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};

export function VoicePlayer({
  file,
  ms,
}: {
  file: NonNullable<Content["file"]>;
  ms: number;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState(""),
    [playing, setPlaying] = useState(false),
    [pos, setPos] = useState(0);
  const [loading, setLoading] = useState(false),
    [failed, setFailed] = useState("");
  const wantPlay = useRef(false);
  useEffect(() => {
    if (!file.data) {
      const cached = file.blob && recallFile(cacheKey(file.blob));
      if (!cached) return;
      const u = URL.createObjectURL(cached);
      setUrl(u);
      return () => URL.revokeObjectURL(u);
    }
    const u = URL.createObjectURL(
      new Blob([new Uint8Array(un64(file.data))], { type: file.type }),
    );
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file.data, file.type, file.blob?.id]);
  async function fetchBlob() {
    const me = fileIdentity();
    if (!file.blob || !me || loading) return;
    setLoading(true);
    setFailed("");
    try {
      const blob = await downloadFile(me, file);
      rememberFile(cacheKey(file.blob), blob);
      wantPlay.current = true;
      setUrl(URL.createObjectURL(blob));
    } catch {
      setFailed("Voice message is no longer available.");
    } finally {
      setLoading(false);
    }
  }
  const bars = useRef(
    Array.from({ length: 28 }, (_, i) =>
      0.3 + 0.7 * Math.abs(Math.sin(i * 1.7 + file.size)),
    ),
  ).current;
  const progress = ms ? Math.min(1, pos / ms) : 0;
  return (
    <div className="voice-player">
      <button
        type="button"
        className="voice-play"
        aria-label={playing ? "Pause voice message" : "Play voice message"}
        disabled={loading || !!failed}
        onClick={() => {
          const a = audio.current;
          if (!a) return void fetchBlob();
          if (a.paused) void a.play();
          else a.pause();
        }}
      >
        {loading ? (
          <span className="spinner" />
        ) : playing ? (
          <Pause size={18} />
        ) : (
          <Play size={18} />
        )}
      </button>
      <div className="voice-wave" aria-hidden="true">
        {bars.map((h, i) => (
          <span
            key={i}
            style={{ height: Math.round(h * 100) + "%" }}
            className={i / bars.length < progress ? "on" : ""}
          />
        ))}
      </div>
      <small>{failed || fmt(playing || pos ? pos : ms)}</small>
      {url && (
        <audio
          ref={audio}
          src={url}
          preload="metadata"
          onCanPlay={(e) => {
            if (wantPlay.current) {
              wantPlay.current = false;
              void e.currentTarget.play();
            }
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPos(0);
          }}
          onTimeUpdate={(e) => setPos(e.currentTarget.currentTime * 1000)}
        />
      )}
    </div>
  );
}

/** Records a voice message with the browser's own encoder (Opus where available). */
export function VoiceRecorder({
  disabled,
  maxMs,
  onDone,
  onError,
}: {
  disabled?: boolean;
  maxMs: number;
  onDone: (file: File, ms: number) => void;
  onError: (msg: string) => void;
}) {
  const [rec, setRec] = useState<{
    r: MediaRecorder;
    start: number;
    stream: MediaStream;
  } | null>(null);
  const [now, setNow] = useState(0);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n - rec.start >= maxMs) rec.r.stop();
    }, 200);
    return () => clearInterval(t);
  }, [rec, maxMs]);
  useEffect(
    () => () => {
      rec?.stream.getTracks().forEach((t) => t.stop());
    },
    [rec],
  );
  async function start() {
    if (typeof MediaRecorder === "undefined")
      return onError("Voice messages are not supported in this browser.");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find(
        (t) => MediaRecorder.isTypeSupported(t),
      );
      const r = new MediaRecorder(stream, {
        ...(type ? { mimeType: type } : {}),
        audioBitsPerSecond: 24000,
      });
      const chunks: Blob[] = [];
      const begun = Date.now();
      cancelled.current = false;
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRec(null);
        if (cancelled.current) return;
        const ms = Date.now() - begun;
        if (ms < 700) return;
        const mime = (r.mimeType || type || "audio/webm").split(";")[0];
        const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
        onDone(new File(chunks, `voice-${new Date(begun).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${ext}`, { type: mime }), ms);
      };
      r.start(250);
      setRec({ r, start: begun, stream });
      setNow(begun);
    } catch {
      onError("Microphone permission is needed to record a voice message.");
    }
  }
  if (rec)
    return (
      <div className="voice-recording" role="status">
        <span className="rec-dot" />
        <span>{fmt(now - rec.start)}</span>
        <button
          type="button"
          className="icon-button"
          aria-label="Cancel recording"
          onClick={() => {
            cancelled.current = true;
            rec.r.stop();
          }}
        >
          <Trash2 size={18} />
        </button>
        <button
          type="button"
          className="send-button"
          aria-label="Stop and send voice message"
          onClick={() => rec.r.stop()}
        >
          <Square size={16} />
        </button>
      </div>
    );
  return (
    <button
      type="button"
      className="send-button voice-button"
      aria-label="Record voice message"
      disabled={disabled}
      onClick={() => void start()}
    >
      <Mic size={20} />
    </button>
  );
}

export function ComposerBanner({
  mode,
  name,
  text,
  onCancel,
}: {
  mode: "reply" | "edit";
  name?: string;
  text: string;
  onCancel: () => void;
}) {
  return (
    <div className="composer-banner">
      {mode === "reply" ? <Reply size={16} /> : <Pencil size={16} />}
      <div>
        <strong>{mode === "reply" ? `Reply to ${name || "message"}` : "Edit message"}</strong>
        <span>{text}</span>
      </div>
      <button type="button" aria-label="Cancel" onClick={onCancel}>
        <X size={16} />
      </button>
    </div>
  );
}

export function ComposerMenu({
  disabled,
  ttl,
  silent,
  onTtl,
  onSilent,
  onPoll,
  onSchedule,
  canSchedule,
  onVideoNote,
  onPay,
}: {
  disabled?: boolean;
  ttl: number;
  silent: boolean;
  onTtl: (s: number) => void;
  onSilent: (v: boolean) => void;
  onPoll: () => void;
  onSchedule: () => void;
  canSchedule: boolean;
  onVideoNote?: () => void;
  /** Direct chats only: send or request crypto. */
  onPay?: () => void;
}) {
  const [open, setOpen] = useState<"" | "main" | "timer">("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen("");
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen("");
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="composer-menu" ref={root}>
      <button
        type="button"
        className={"icon-button" + (ttl || silent ? " active" : "")}
        aria-label="More message options"
        aria-expanded={!!open}
        disabled={disabled}
        onClick={() => setOpen(open ? "" : "main")}
      >
        {ttl ? <Timer size={21} /> : <Plus size={22} />}
      </button>
      {open === "main" && (
        <div className="message-menu composer-options" role="group">
          <button type="button" onClick={() => (setOpen(""), onPoll())}>
            <BarChart3 size={16} /> Poll
          </button>
          {onPay && (
            <button type="button" onClick={() => (setOpen(""), onPay())}>
              <Wallet size={16} /> Crypto
            </button>
          )}
          {onVideoNote && (
            <button type="button" onClick={() => (setOpen(""), onVideoNote())}>
              <Video size={16} /> Video message
            </button>
          )}
          {canSchedule && (
            <button type="button" onClick={() => (setOpen(""), onSchedule())}>
              <CalendarClock size={16} /> Schedule message
            </button>
          )}
          <button type="button" onClick={() => setOpen("timer")}>
            <Timer size={16} /> Disappearing: {ttl ? timerLabel(ttl) : "Off"}
          </button>
          <button type="button" onClick={() => (setOpen(""), onSilent(!silent))}>
            <BellOff size={16} /> {silent ? "Silent send: on" : "Send without sound"}
          </button>
        </div>
      )}
      {open === "timer" && (
        <div className="message-menu composer-options" role="group" aria-label="Disappearing messages">
          {TIMERS.map((t) => (
            <button
              type="button"
              key={t.s}
              aria-pressed={ttl === t.s}
              onClick={() => {
                onTtl(t.s);
                setOpen("");
              }}
            >
              <Clock size={16} /> {t.label}
              {ttl === t.s ? " ✓" : ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function PollDialog({
  close,
  onCreate,
}: {
  close: () => void;
  onCreate: (p: NonNullable<Content["poll"]>) => Promise<void> | void;
}) {
  const [q, setQ] = useState(""),
    [opts, setOpts] = useState(["", ""]),
    [multi, setMulti] = useState(false),
    [busy, setBusy] = useState(false);
  const clean = opts.map((o) => o.trim()).filter(Boolean);
  return (
    <Dialog title="New poll" close={close}>
      <form
        className="poll-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!q.trim() || clean.length < 2 || busy) return;
          setBusy(true);
          try {
            await onCreate({ q: q.trim(), opts: clean, multi });
            close();
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Question
          <input
            value={q}
            maxLength={300}
            required
            autoFocus
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ask something"
          />
        </label>
        {opts.map((o, i) => (
          <div className="poll-form-opt" key={i}>
            <input
              value={o}
              maxLength={100}
              aria-label={`Option ${i + 1}`}
              placeholder={`Option ${i + 1}`}
              onChange={(e) =>
                setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))
              }
            />
            {opts.length > 2 && (
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove option ${i + 1}`}
                onClick={() => setOpts(opts.filter((_, j) => j !== i))}
              >
                <X size={15} />
              </button>
            )}
          </div>
        ))}
        {opts.length < 10 && (
          <button
            type="button"
            className="secondary"
            onClick={() => setOpts([...opts, ""])}
          >
            <Plus size={15} /> Add option
          </button>
        )}
        <label className="checkbox">
          <input
            type="checkbox"
            checked={multi}
            onChange={(e) => setMulti(e.target.checked)}
          />
          Allow multiple answers
        </label>
        <button
          className="primary"
          disabled={busy || !q.trim() || clean.length < 2}
        >
          {busy ? "Sending…" : "Send poll"}
        </button>
      </form>
    </Dialog>
  );
}

const localInput = (t: number) => {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};
export function ScheduleDialog({
  close,
  onPick,
}: {
  close: () => void;
  onPick: (at: number) => Promise<void> | void;
}) {
  const [value, setValue] = useState(localInput(Date.now() + 3600000)),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  return (
    <Dialog title="Schedule message" close={close}>
      <form
        className="poll-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const at = new Date(value).getTime();
          if (!Number.isFinite(at) || at < Date.now() + 60000)
            return setErr("Pick a time at least a minute from now.");
          setBusy(true);
          setErr("");
          try {
            await onPick(at);
            close();
          } catch (x) {
            setErr((x as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Send at
          <input
            type="datetime-local"
            value={value}
            min={localInput(Date.now() + 60000)}
            onChange={(e) => setValue(e.target.value)}
            required
          />
        </label>
        <p className="small muted">
          The relay holds the encrypted message and delivers it at this time,
          even if this device is offline.
        </p>
        {err && <p className="social-error" role="alert">{err}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "Scheduling…" : "Schedule"}
        </button>
      </form>
    </Dialog>
  );
}

export function ScheduledBar({
  items,
  onCancel,
}: {
  items: { id: string; at: number; text: string }[];
  onCancel: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className="scheduled-bar">
      <button type="button" className="scheduled-toggle" onClick={() => setOpen(!open)}>
        <CalendarClock size={15} />
        {items.length === 1 ? "1 scheduled message" : items.length + " scheduled messages"}
      </button>
      {open && (
        <ul>
          {items.map((s) => (
            <li key={s.id}>
              <time>
                {new Date(s.at).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
              <span>{s.text}</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Cancel scheduled message"
                onClick={() => onCancel(s.id)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TypingLine({ names }: { names: string[] }) {
  if (!names.length) return null;
  return (
    <div className="typing-line" aria-live="polite">
      <span className="typing-dots">
        <i />
        <i />
        <i />
      </span>
      {names.length === 1
        ? `${names[0]} is typing…`
        : names.length === 2
          ? `${names[0]} and ${names[1]} are typing…`
          : `${names.length} people are typing…`}
    </div>
  );
}

/** Message body shared by direct chats and groups. */
export function MessageBody({
  v,
  me,
  nameOf,
  onJump,
  onVote,
  onReact,
  fileView,
}: {
  v: View;
  me?: string;
  nameOf: (id: string) => string;
  onJump: (id: string) => void;
  onVote: (opts: number[]) => void;
  onReact: (emoji: string) => void;
  fileView: (file: NonNullable<Content["file"]>) => ReactNode;
}) {
  const c = v.m.content;
  return (
    <>
      {v.replyTo && (
        <ReplyQuote reply={v.replyTo} name={nameOf(v.replyTo.from)} onJump={onJump} />
      )}
      {c.file &&
        (c.voice && c.file.type.startsWith("audio/") ? (
          <VoicePlayer file={c.file} ms={c.voice.ms} />
        ) : c.voice && c.file.type.startsWith("video/") ? (
          <VideoNote file={c.file} ms={c.voice.ms} />
        ) : (
          fileView(c.file)
        ))}
      {c.poll && v.poll && <PollCard poll={c.poll} state={v.poll} onVote={onVote} />}
      {v.text && (
        <p>
          <RichText text={v.text} me={me} />
        </p>
      )}
      <ReactionBar reactions={v.reactions} onToggle={onReact} />
    </>
  );
}
export function MetaExtras({ v }: { v: View }) {
  return (
    <>
      {v.edited && <small className="edited-mark">edited</small>}
      {v.expiresAt && (
        <span className="ttl-mark" title="Disappearing message">
          <Timer size={12} />
        </span>
      )}
      {v.m.content.silent && (
        <span className="ttl-mark" title="Sent silently">
          <BellOff size={12} />
        </span>
      )}
    </>
  );
}

/** Round video message. Plays inline; tap to pause. */
export function VideoNote({
  file,
  ms,
}: {
  file: NonNullable<Content["file"]>;
  ms: number;
}) {
  const [url, setUrl] = useState(""),
    [loading, setLoading] = useState(false),
    [failed, setFailed] = useState(false),
    [playing, setPlaying] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let u = "";
    if (file.data)
      u = URL.createObjectURL(
        new Blob([new Uint8Array(un64(file.data))], { type: file.type }),
      );
    else if (file.blob) {
      const cached = recallFile(cacheKey(file.blob));
      if (cached) u = URL.createObjectURL(cached);
    }
    if (u) setUrl(u);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [file.data, file.blob?.id, file.type]);
  async function load() {
    const me = fileIdentity();
    if (!file.blob || !me || loading) return;
    setLoading(true);
    try {
      const blob = await downloadFile(me, file);
      rememberFile(cacheKey(file.blob), blob);
      setUrl(URL.createObjectURL(blob));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="video-note">
      {url ? (
        <video
          ref={video}
          src={url}
          playsInline
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onClick={(e) =>
            e.currentTarget.paused
              ? void e.currentTarget.play()
              : e.currentTarget.pause()
          }
        />
      ) : (
        <button
          type="button"
          className="video-note-load"
          onClick={() => void load()}
          disabled={loading || failed}
        >
          {failed ? "Unavailable" : loading ? <span className="spinner" /> : <Play size={28} />}
        </button>
      )}
      {url && !playing && (
        <span className="video-note-badge" aria-hidden="true">
          <Play size={16} /> {fmt(ms)}
        </span>
      )}
    </div>
  );
}

/** Records a short round video message (front camera, up to a minute). */
export function VideoNoteRecorder({
  close,
  onDone,
  onError,
}: {
  close: () => void;
  onDone: (file: File, ms: number) => void;
  onError: (msg: string) => void;
}) {
  const preview = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null),
    [rec, setRec] = useState<{ r: MediaRecorder; start: number } | null>(null),
    [now, setNow] = useState(0);
  useEffect(() => {
    let s: MediaStream | null = null;
    navigator.mediaDevices
      .getUserMedia({
        audio: true,
        video: { facingMode: "user", width: 480, height: 480 },
      })
      .then((m) => {
        s = m;
        setStream(m);
        if (preview.current) preview.current.srcObject = m;
      })
      .catch(() => {
        onError("Camera and microphone permission are needed for a video message.");
        close();
      });
    return () => s?.getTracks().forEach((t) => t.stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n - rec.start >= 60000) rec.r.stop();
    }, 200);
    return () => clearInterval(t);
  }, [rec]);
  function start() {
    if (!stream) return;
    const type = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/mp4"].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    const r = new MediaRecorder(stream, {
      ...(type ? { mimeType: type } : {}),
      videoBitsPerSecond: 600000,
      audioBitsPerSecond: 32000,
    });
    const chunks: Blob[] = [];
    const begun = Date.now();
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      const ms = Date.now() - begun;
      const mime = (r.mimeType || type || "video/webm").split(";")[0];
      stream.getTracks().forEach((t) => t.stop());
      close();
      if (ms < 700) return;
      onDone(
        new File(chunks, `video-note-${begun}.${mime.includes("mp4") ? "mp4" : "webm"}`, {
          type: mime,
        }),
        ms,
      );
    };
    r.start(500);
    setRec({ r, start: begun });
    setNow(begun);
  }
  return (
    <Dialog title="Video message" close={close}>
      <div className="video-note-rec">
        <video ref={preview} autoPlay muted playsInline />
        {rec ? (
          <button type="button" className="primary" onClick={() => rec.r.stop()}>
            <Square size={16} /> Stop &amp; send · {fmt(now - rec.start)}
          </button>
        ) : (
          <button type="button" className="primary" disabled={!stream} onClick={start}>
            <Video size={16} /> Start recording
          </button>
        )}
      </div>
    </Dialog>
  );
}
