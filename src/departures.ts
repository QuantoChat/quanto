/**
 * Signed departures this browser has seen: group leaves and private-channel removals.
 * Neither can be undone (a group cannot be rejoined and a removed member cannot request
 * access again), so a relay that later replays the member's old join or grant is ignored.
 * Limitation: a relay can still withhold a departure this browser never saw.
 */
type Kind = "group" | "channel";
const memory = new Map<string, string>();
const store = {
  get: (k: string) => {
    try {
      return typeof localStorage === "undefined" ? (memory.get(k) ?? null) : localStorage.getItem(k);
    } catch {
      return memory.get(k) ?? null;
    }
  },
  set: (k: string, v: string) => {
    memory.set(k, v);
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(k, v);
    } catch {
      /* private mode or full storage: keep the in-memory copy for this session */
    }
  },
};
const key = (kind: Kind, id: string) => "quanto.departed." + kind + "." + id;
export function departed(kind: Kind, id: string): Set<string> {
  try {
    const v = JSON.parse(store.get(key(kind, id)) || "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
export function noteDeparted(kind: Kind, id: string, members: string[]) {
  if (!members.length) return;
  const seen = departed(kind, id), before = seen.size;
  for (const m of members) seen.add(m);
  if (seen.size !== before) store.set(key(kind, id), JSON.stringify([...seen].slice(-500)));
}

/** Highest group roster version this browser accepted; older versions are refused. */
const vkey = (room: string) => "quanto.group.version." + room;
export function seenVersion(room: string): number {
  const n = Number(store.get(vkey(room)));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}
export function noteVersion(room: string, version: number) {
  if (Number.isSafeInteger(version) && version > seenVersion(room))
    store.set(vkey(room), String(version));
}
