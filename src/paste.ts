import { useEffect, useRef, type ClipboardEvent, type DragEvent } from "react";

/** The first file in a paste or drop, with a readable name for screenshots. */
function fileFrom(data: DataTransfer | null): File | undefined {
  if (!data) return;
  const file =
    data.files[0] ??
    [...data.items].find((i) => i.kind === "file")?.getAsFile() ??
    undefined;
  if (!file) return;
  // Copied screenshots arrive as "image.png" (or nameless); give them a useful name.
  if (file.name && !/^image\.\w+$/i.test(file.name)) return file;
  const ext = (file.type.split("/")[1] || "bin")
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 8);
  const d = new Date(),
    p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  return new File([file], `Pasted ${stamp}.${ext}`, { type: file.type });
}

/**
 * Props for a composer: paste an image or file (Ctrl/Cmd+V) or drop one onto it to attach it.
 * Plain text that comes with an image (e.g. cells copied from a spreadsheet) is pasted as text.
 */
export function pasteToAttach(attach: (f: File) => void) {
  return {
    onPaste(e: ClipboardEvent<HTMLElement>) {
      const text = e.clipboardData.getData("text/plain").trim();
      const file = fileFrom(e.clipboardData);
      if (!file) return;
      if (text && !/^https?:\/\/\S+$/.test(text)) return;
      e.preventDefault();
      attach(file);
    },
    onDragOver(e: DragEvent<HTMLElement>) {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    },
    onDrop(e: DragEvent<HTMLElement>) {
      const file = fileFrom(e.dataTransfer);
      if (!file) return;
      e.preventDefault();
      attach(file);
    },
  };
}

/** While a chat is open, pasting outside any text field attaches the file too. */
export function usePasteAnywhere(active: boolean, attach: (f: File) => void) {
  const latest = useRef(attach);
  latest.current = attach;
  useEffect(() => {
    if (!active) return;
    const on = (e: globalThis.ClipboardEvent) => {
      if (e.defaultPrevented || !e.clipboardData) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, [contenteditable], .lightbox, dialog"))
        return;
      const text = e.clipboardData.getData("text/plain").trim();
      const file = fileFrom(e.clipboardData);
      if (!file || (text && !/^https?:\/\/\S+$/.test(text))) return;
      e.preventDefault();
      latest.current(file);
    };
    document.addEventListener("paste", on);
    return () => document.removeEventListener("paste", on);
  }, [active]);
}
