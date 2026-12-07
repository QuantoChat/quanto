import { useEffect, useRef, useState } from "react";
import { Smile, X, Search, Upload, Play, Download } from "lucide-react";
import { un64, sanitizeName, type Content } from "./crypto";
import { BlobFile } from "./FileBubble";
import { openImage } from "./Lightbox";
const emojiSets = {
  Faces:
    "😀 😃 😄 😁 😆 😅 😂 🤣 😊 🙂 🙃 😉 😍 🥰 😘 😎 🤩 🥳 😭 🥹 🥺 🤔 🤨 😐 😶 😴 😮 😱 😤 😡 🤯 🫠 🤗 🤫 🫡",
  Gestures: "👍 👎 👋 🙌 👏 🤝 ✌️ 🤞 🤟 🤘 👌 🫶 💪 🙏 👀 🧠 🫵",
  Love: "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💕 💖 💘 💔 💌 💋 🌹 🥀",
  Life: "🔥 ✨ 🎉 🎊 💯 ✅ ❌ 🚀 ⭐ 🌙 ☀️ 🌈 🌊 🐈 🐕 🦋 🌸 🍀 🏆 🎯 💎 🎮 🎧 🎵 📸 ☕ 🍕 🍿 🍻",
};
const gifs = [
  ["yes", "Yes!", "celebrate yes agree"],
  ["lol", "LOL", "laugh funny lol"],
  ["love", "Love", "heart love thanks"],
  ["wow", "Wow", "surprise wow"],
  ["brb", "BRB", "away brb wait"],
  ["nope", "Nope", "no nope disagree"],
  ["party", "Let's go", "party celebrate go"],
  ["hello", "Hey", "hello hi wave"],
];
export function insertEmoji(
  input: HTMLTextAreaElement | null,
  value: string,
  emoji: string,
  limit: number,
  onChange: (s: string) => void,
) {
  const start = input?.selectionStart ?? value.length,
    end = input?.selectionEnd ?? start;
  const next = value.slice(0, start) + emoji + value.slice(end);
  if (next.length > limit) return;
  onChange(next);
  requestAnimationFrame(() => {
    input?.focus();
    input?.setSelectionRange(start + emoji.length, start + emoji.length);
  });
}
export default function Reactions({
  onEmoji,
  onFile,
  disabled = false,
  maxBytes = 262144,
}: {
  onEmoji: (v: string) => void;
  onFile: (f: File) => void;
  disabled?: boolean;
  maxBytes?: number;
}) {
  const [open, setOpen] = useState(false),
    [tab, setTab] = useState<"emoji" | "gif">("emoji"),
    [category, setCategory] = useState<keyof typeof emojiSets>("Faces"),
    [search, setSearch] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    upload = useRef<HTMLInputElement>(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  async function chooseGif(id: string) {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/reactions/" + id + ".gif");
      if (!res.ok) throw Error("Could not load this GIF.");
      const blob = await res.blob();
      if (blob.size > maxBytes)
        throw Error("This GIF is too large for this conversation.");
      if (alive.current) {
        onFile(
          new File([blob], "quanto-" + id + ".gif", { type: "image/gif" }),
        );
        setOpen(false);
      }
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }
  return (
    <div className="reactions" ref={root}>
      <button
        ref={trigger}
        className={"icon-button reaction-toggle " + (open ? "chosen" : "")}
        type="button"
        aria-label="Emoji and GIFs"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Smile size={22} />
      </button>
      {open && (
        <div
          className="reaction-popover"
          role="dialog"
          aria-label="Emoji and GIF picker"
        >
          <header>
            <div className="reaction-tabs">
              <button
                type="button"
                aria-pressed={tab === "emoji"}
                onClick={() => setTab("emoji")}
              >
                Emoji
              </button>
              <button
                type="button"
                aria-pressed={tab === "gif"}
                onClick={() => setTab("gif")}
              >
                GIFs
              </button>
            </div>
            <button
              type="button"
              aria-label="Close picker"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <X size={18} />
            </button>
          </header>
          {tab === "emoji" ? (
            <>
              <nav aria-label="Emoji categories">
                {Object.keys(emojiSets).map((k) => (
                  <button
                    type="button"
                    key={k}
                    className={category === k ? "active" : ""}
                    onClick={() => setCategory(k as keyof typeof emojiSets)}
                  >
                    {k}
                  </button>
                ))}
              </nav>
              <div className="emoji-grid">
                {emojiSets[category].split(" ").map((e) => (
                  <button
                    type="button"
                    aria-label={"Insert " + e}
                    key={e}
                    onClick={() => onEmoji(e)}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <label className="gif-search">
                <Search size={16} />
                <input
                  aria-label="Search built-in GIFs"
                  placeholder="Search reactions"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="gif-grid">
                {gifs
                  .filter((g) =>
                    g.join(" ").toLowerCase().includes(search.toLowerCase()),
                  )
                  .map(([id, label]) => (
                    <button
                      type="button"
                      disabled={loading}
                      key={id}
                      onClick={() => void chooseGif(id)}
                      aria-label={"Attach " + label + " GIF"}
                    >
                      <img src={"/reactions/" + id + ".png"} alt={label} />
                      <span>GIF</span>
                    </button>
                  ))}
              </div>
              <button
                type="button"
                className="gif-upload"
                onClick={() => upload.current?.click()}
              >
                <Upload size={16} />
                Upload your own GIF <small>Up to {maxBytes / 1024} KB</small>
              </button>
              <input
                ref={upload}
                type="file"
                hidden
                accept="image/gif"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) {
                    if (f.size > maxBytes) {
                      setError("GIF is too large.");
                      return;
                    }
                    onFile(f);
                    setOpen(false);
                  }
                }}
              />
              <footer>
                Original Quanto reactions. No third-party search tracking.
              </footer>
            </>
          )}
          {error && (
            <p role="alert" className="picker-error">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
export function MessageFile({ file }: { file: NonNullable<Content["file"]> }) {
  // Large attachments are encrypted relay blobs; small and older ones are inline.
  return file.blob ? <BlobFile file={file} /> : <InlineFile file={file} />;
}
function InlineFile({ file }: { file: NonNullable<Content["file"]> }) {
  const [url, setUrl] = useState(""),
    [playing, setPlaying] = useState(false),
    [failed, setFailed] = useState(false);
  // Strip control and bidi-override characters so a name cannot disguise its extension.
  const name = sanitizeName(file.name) || "file";
  const isGif = file.type === "image/gif",
    image = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
      file.type,
    );
  useEffect(() => {
    const bytes = new Uint8Array(un64(file.data ?? ""));
    const u = URL.createObjectURL(
      new Blob([bytes], {
        type: image ? file.type : "application/octet-stream",
      }),
    );
    setUrl(u);
    setFailed(false);
    return () => URL.revokeObjectURL(u);
  }, [file.data, file.type]);
  const photo = image && !failed;
  return (
    <div className={"message-file" + (photo ? " is-photo" : "")}>
      {photo && url && (!isGif || playing) ? (
        <div className="media-frame">
          <button
            type="button"
            className="photo-open"
            aria-label={"Open " + name}
            onClick={() => openImage(url, name)}
          >
            <img src={url} alt={name} onError={() => setFailed(true)} />
          </button>
          {isGif && (
            <button
              type="button"
              className="gif-stop"
              onClick={() => setPlaying(false)}
            >
              Stop GIF
            </button>
          )}
        </div>
      ) : isGif && !playing ? (
        <button
          type="button"
          className="gif-play"
          onClick={() => setPlaying(true)}
        >
          <Play size={24} />
          <strong>Play GIF</strong>
          <small>{name}</small>
        </button>
      ) : null}
      {!photo && (
        <a className="file-download" download={name} href={url}>
          <Download size={15} />
          <span>{name}</span>
          <small>{Math.max(1, Math.round(file.size / 1024))} KB</small>
        </a>
      )}
    </div>
  );
}
