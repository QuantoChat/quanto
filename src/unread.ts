import { useSyncExternalStore } from "react";

/**
 * Per-group "read up to" markers, kept on this device. The chat list and the Groups tab
 * compare them with the newest message number the relay reports for each group.
 */
const listeners = new Set<() => void>();
let owner = "",
  data: Record<string, number> | null = null;
const key = (id: string) => "quanto.roomread." + id;
function load(id: string) {
  if (owner === id) return data;
  owner = id;
  try {
    const v = JSON.parse(localStorage.getItem(key(id)) || "null");
    data = v && typeof v === "object" ? v : null;
  } catch {
    data = null;
  }
  return data;
}
function save(id: string, next: Record<string, number>) {
  owner = id;
  data = next;
  try {
    localStorage.setItem(key(id), JSON.stringify(next));
  } catch {}
  for (const l of listeners) l();
}
/** First run on this device: everything already received counts as read. */
export function initRoomRead(id: string, latest: Record<string, number>) {
  if (!load(id)) save(id, { ...latest });
}
export function markRoomRead(id: string, room: string, seq: number) {
  const d = load(id);
  if (!d || (d[room] ?? 0) >= seq) return;
  save(id, { ...d, [room]: seq });
}
export function useRoomRead(id: string) {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => load(id),
  );
}
export const roomUnread = (
  read: Record<string, number> | null,
  latest: Record<string, number>,
  room: string,
) => !!read && (latest[room] ?? 0) > (read[room] ?? 0);
