import { useEffect, useRef, useState } from "react";
import {
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Play,
  RefreshCw,
  X,
} from "lucide-react";
import { b64, sanitizeName, type Identity } from "./crypto";
import {
  BLOB_MAX_BYTES,
  INLINE_MAX_BYTES,
  formatBytes,
  type FileRef,
} from "./fileRef";
import { cacheKey,
  describeFileError,
  downloadFile,
  fileIdentity,
  mediaKind,
  recallFile,
  rememberFile,
  safeType,
  setFileIdentity,
  uploadFile,
  FileError,
} from "./blobs";
import "./files.css";
import { openImage, PHOTO_TYPES } from "./Lightbox";

/** Makes the unlocked identity available to file bubbles; locking drops decrypted files. */
export function useFileSession(identity?: Identity) {
  setFileIdentity(identity);
  useEffect(() => () => setFileIdentity(undefined), []);
}
export type FileAttach = {
  attach: (f?: File) => Promise<void>;
  cancel: () => void;
  upload: { name: string; size: number; done: number } | null;
  busy: boolean;
  /** Local picture of the last attached image, for the composer thumbnail. */
  preview: string;
};
/**
 * Attachment picker logic shared by chats, groups and channels. Small files stay inline;
 * larger ones are encrypted once and uploaded, and `onReady` receives the blob reference.
 */
export function useFileAttach(
  identity: Identity | undefined,
  onReady: (f: FileRef) => void,
  onError: (message: string) => void,
  inlineMax = INLINE_MAX_BYTES,
): FileAttach {
  const [upload, setUpload] = useState<FileAttach["upload"]>(null);
  const ctrl = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState("");
  useEffect(() => () => ctrl.current?.abort(), []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  async function attach(file?: File) {
    if (!file || !identity) return;
    setPreview(PHOTO_TYPES.includes(file.type) ? URL.createObjectURL(file) : "");
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    try {
      if (file.name.length > 180) throw Error("Use a shorter file name.");
      if (file.size > BLOB_MAX_BYTES)
        throw Error(
          "Files can be up to " +
            formatBytes(BLOB_MAX_BYTES) +
            ". This one is " +
            formatBytes(file.size) +
            ".",
        );
      const meta = {
        name: file.name,
        type: (file.type || "application/octet-stream").slice(0, 150),
      };
      if (file.size <= inlineMax) {
        const data = b64(new Uint8Array(await file.arrayBuffer()));
        if (!c.signal.aborted) onReady({ ...meta, size: file.size, data });
        return;
      }
      setUpload({ name: file.name, size: file.size, done: 0 });
      const ref = await uploadFile(identity, file, meta, {
        signal: c.signal,
        onProgress: (done) => {
          if (ctrl.current === c)
            setUpload({ name: file.name, size: file.size, done });
        },
      });
      if (c.signal.aborted) return;
      rememberFile(cacheKey(ref.blob!), file);
      onReady(ref);
    } catch (e) {
      if (!c.signal.aborted) onError(describeFileError(e));
    } finally {
      if (ctrl.current === c) {
        ctrl.current = null;
        setUpload(null);
      }
    }
  }
  function cancel() {
    const c = ctrl.current;
    ctrl.current = null;
    c?.abort();
    setUpload(null);
  }
  return { attach, cancel, upload, busy: upload !== null, preview };
}
function Meter({
  label,
  done,
  total,
  onCancel,
  cancelLabel,
}: {
  label: string;
  done: number;
  total: number;
  onCancel: () => void;
  cancelLabel: string;
}) {
  const pct = total ? Math.min(100, Math.floor((done / total) * 100)) : 100;
  return (
    <div className="file-meter">
      <div className="file-meter-row">
        <span>{label}</span>
        <small>
          {formatBytes(done)} of {formatBytes(total)}
        </small>
        <button type="button" aria-label={cancelLabel} onClick={onCancel}>
          <X size={14} />
        </button>
      </div>
      <div
        className="file-meter-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <i style={{ width: pct + "%" }} />
      </div>
    </div>
  );
}
/** Upload progress with cancel, shown above a composer while a large file is sent. */
export function UploadProgress({ state }: { state: FileAttach }) {
  if (!state.upload) return null;
  return (
    <div className="file-upload" role="status">
      <Meter
        label={"Encrypting and sending " + (sanitizeName(state.upload.name) || "file")}
        done={state.upload.done}
        total={state.upload.size}
        onCancel={state.cancel}
        cancelLabel="Cancel upload"
      />
    </div>
  );
}
type View =
  | { s: "idle" }
  | { s: "loading"; done: number }
  | { s: "ready"; url: string }
  | { s: "error"; msg: string; retry: boolean };
/** Images up to this size load automatically; everything else waits for a tap. */
const AUTO_PREVIEW = 6 * 1048576;
/** A large attachment stored encrypted on the relay. Decrypts in this browser only. */
export function BlobFile({ file }: { file: FileRef }) {
  const id = cacheKey(file.blob!);
  const name = sanitizeName(file.name) || "file";
  const kind = mediaKind(file.type),
    gif = file.type === "image/gif";
  const [view, setView] = useState<View>({ s: "idle" }),
    [paused, setPaused] = useState(false),
    [broken, setBroken] = useState(false);
  const ctrl = useRef<AbortController | null>(null),
    url = useRef(""),
    save = useRef(false),
    link = useRef<HTMLAnchorElement>(null);
  function show(blob: Blob) {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = URL.createObjectURL(
      new Blob([blob], { type: safeType(file.type) }),
    );
    setView({ s: "ready", url: url.current });
  }
  async function load(andSave: boolean) {
    save.current = andSave;
    setPaused(false);
    const cached = recallFile(id);
    if (cached) return show(cached);
    const identity = fileIdentity();
    if (!identity)
      return setView({
        s: "error",
        msg: "Unlock Quanto to open this file.",
        retry: false,
      });
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setView({ s: "loading", done: 0 });
    try {
      const blob = await downloadFile(identity, file, {
        signal: c.signal,
        onProgress: (done) => {
          if (!c.signal.aborted) setView({ s: "loading", done });
        },
      });
      if (c.signal.aborted) return;
      rememberFile(id, blob);
      show(blob);
    } catch (e) {
      if (c.signal.aborted) return;
      const code = e instanceof FileError ? e.code : "";
      setView({
        s: "error",
        msg: describeFileError(e),
        retry: !["expired", "tampered", "invalid", "403", "404"].includes(code),
      });
    } finally {
      if (ctrl.current === c) ctrl.current = null;
    }
  }
  function cancel() {
    ctrl.current?.abort();
    ctrl.current = null;
    setView({ s: "idle" });
  }
  useEffect(() => {
    if (recallFile(id)) void load(false);
    else if (kind === "image" && !gif && file.size <= AUTO_PREVIEW)
      void load(false);
    return () => {
      ctrl.current?.abort();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = "";
    };
  }, [id]);
  useEffect(() => {
    if (view.s === "ready" && save.current) {
      save.current = false;
      link.current?.click();
    }
  }, [view]);
  const Icon =
    kind === "image"
      ? ImageIcon
      : kind === "video"
        ? Film
        : kind === "audio"
          ? Music
          : FileText;
  const ready = view.s === "ready" ? view.url : "";
  const preview = ready && !broken && !(gif && paused);
  return (
    <div className={"message-file blob-file" + (kind ? " is-" + kind : "")}>
      {preview && kind === "image" && (
        <div className="media-frame">
          <button
            type="button"
            className="photo-open"
            aria-label={"Open " + name}
            onClick={() => openImage(ready, name)}
          >
            <img src={ready} alt={name} onError={() => setBroken(true)} />
          </button>
          {gif && (
            <button
              type="button"
              className="gif-stop"
              onClick={() => setPaused(true)}
            >
              Stop GIF
            </button>
          )}
        </div>
      )}
      {preview && kind === "video" && (
        <div className="media-frame">
          <video
            src={ready}
            controls
            playsInline
            preload="metadata"
            onError={() => setBroken(true)}
          />
        </div>
      )}
      {preview && kind === "audio" && (
        <audio
          className="file-audio"
          src={ready}
          controls
          preload="metadata"
          onError={() => setBroken(true)}
        />
      )}
      {ready && gif && paused && (
        <button
          type="button"
          className="gif-play"
          onClick={() => setPaused(false)}
        >
          <Play size={24} />
          <strong>Play GIF</strong>
          <small>{name}</small>
        </button>
      )}
      {ready && broken && (
        <p className="file-note">
          This browser cannot preview the file. Download it instead.
        </p>
      )}
      {view.s === "loading" && (
        <Meter
          label={"Decrypting " + name}
          done={view.done}
          total={file.size}
          onCancel={cancel}
          cancelLabel="Cancel download"
        />
      )}
      {view.s === "error" && (
        <p className="file-error" role="alert">
          <span>{view.msg}</span>
          {view.retry && (
            <button type="button" onClick={() => void load(save.current)}>
              <RefreshCw size={13} />
              Retry
            </button>
          )}
        </p>
      )}
      {ready ? (
        <a
          ref={link}
          className="file-download"
          download={name}
          href={ready}
          hidden={kind === "image" && !!preview}
        >
          <Download size={15} />
          <span>{name}</span>
          <small>{formatBytes(file.size)}</small>
        </a>
      ) : (
        view.s !== "loading" && (
          <button
            type="button"
            className="file-download file-fetch"
            onClick={() => void load(!kind)}
          >
            <Icon size={15} />
            <span>{name}</span>
            <small>
              {formatBytes(file.size)} ·{" "}
              {kind === "image"
                ? gif
                  ? "Play GIF"
                  : "Show image"
                : kind
                  ? "Load " + kind
                  : "Download"}
            </small>
          </button>
        )
      )}
    </div>
  );
}
