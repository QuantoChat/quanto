import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import type { Content } from "./crypto";

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
/** A picture sent on its own (not a voice note or video note). */
export const isPhoto = (c: Content) =>
  !!c.file && !c.voice && PHOTO_TYPES.includes(c.file.type);

type Shown = { url: string; name: string };
/** Opens a picture full screen. */
export function openImage(url: string, name: string) {
  window.dispatchEvent(
    new CustomEvent<Shown>("quanto:image", { detail: { url, name } }),
  );
}

/** Full-screen picture viewer: tap the picture to zoom, Esc or tap outside to close. */
export default function Lightbox() {
  const [shown, setShown] = useState<Shown | null>(null),
    [zoom, setZoom] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<Shown>).detail;
      if (d?.url) {
        setZoom(false);
        setShown(d);
      }
    };
    window.addEventListener("quanto:image", on);
    return () => window.removeEventListener("quanto:image", on);
  }, []);
  useEffect(() => {
    if (!shown) return;
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setShown(null);
      }
    };
    document.addEventListener("keydown", key, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", key, true);
      document.body.style.overflow = overflow;
      back?.focus?.();
    };
  }, [shown]);
  if (!shown) return null;
  const dismiss = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) setShown(null);
  };
  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={shown.name}
      onClick={dismiss}
    >
      <div className="lightbox-bar">
        <span>{shown.name}</span>
        <a href={shown.url} download={shown.name} aria-label="Save image">
          <Download size={20} />
        </a>
        <button
          ref={close}
          type="button"
          aria-label="Close"
          onClick={() => setShown(null)}
        >
          <X size={22} />
        </button>
      </div>
      <div
        className={"lightbox-stage" + (zoom ? " zoomed" : "")}
        onClick={dismiss}
      >
        <img
          src={shown.url}
          alt={shown.name}
          onClick={() => setZoom((z) => !z)}
        />
      </div>
    </div>
  );
}
