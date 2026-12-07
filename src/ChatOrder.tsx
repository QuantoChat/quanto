import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { ArrowDown, ArrowUp, CheckCheck, Pin, PinOff, Trash2 } from "lucide-react";

/** Pinned chats, in the order shown, kept on this device. */
export function usePins(key: string) {
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(v)
        ? v.filter((x): x is string => typeof x === "string").slice(0, 50)
        : [];
    } catch {
      return [];
    }
  };
  const [pins, setPins] = useState<string[]>(read);
  useEffect(() => {
    setPins(read());
    const on = (e: StorageEvent) => {
      if (e.key === key) setPins(read());
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const save = (next: string[]) => {
    setPins(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  };
  return {
    pins,
    save,
    toggle: (id: string) =>
      save(pins.includes(id) ? pins.filter((x) => x !== id) : [id, ...pins]),
    /** Swaps a pinned chat with its visible neighbour (pins of deleted chats are skipped). */
    move: (id: string, by: number, known: (id: string) => boolean = () => true) => {
      const shown = pins.filter(known),
        i = shown.indexOf(id),
        other = shown[i + by];
      if (i < 0 || !other) return;
      const next = [...pins];
      next[next.indexOf(id)] = other;
      next[pins.indexOf(other)] = id;
      save(next);
    },
  };
}

const vibrate = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {}
};
type Gesture = {
  id: string;
  pointerId: number;
  mouse: boolean;
  pinned: boolean;
  x: number;
  y: number;
  rowH: number;
  from: number;
  mode: "pending" | "held" | "drag";
  timer?: ReturnType<typeof setTimeout>;
};
/** Distance from one row to the next, gaps included. */
const pitch = (el: HTMLElement) => {
  const r = el.getBoundingClientRect(),
    next = el.nextElementSibling?.getBoundingClientRect();
  return (next && next.top > r.top ? next.top - r.top : r.height) || 72;
};
export type RowMenu = { id: string; x: number; y: number } | null;

/**
 * Chat list gestures, Telegram-style: right-click or long-press a chat for its menu;
 * drag pinned chats (mouse: press and move; touch: hold, then move) to reorder them.
 */
export function useChatRows(pins: string[], save: (ids: string[]) => void) {
  const [menu, setMenu] = useState<RowMenu>(null),
    [order, setOrder] = useState<string[] | null>(null),
    [drag, setDrag] = useState<{ id: string; offset: number } | null>(null);
  const g = useRef<Gesture | null>(null),
    suppress = useRef(0),
    live = useRef<string[] | null>(null);
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  // While holding or dragging on a touch screen, the page must not scroll.
  useEffect(() => {
    const block = (e: TouchEvent) => {
      if (g.current && g.current.mode !== "pending") e.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, []);
  function stop() {
    const st = g.current;
    if (st?.timer) clearTimeout(st.timer);
    g.current = null;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
  }
  function begin(st: Gesture) {
    st.mode = "drag";
    live.current = [...pinsRef.current];
    setOrder(live.current);
    setDrag({ id: st.id, offset: 0 });
  }
  function move(e: globalThis.PointerEvent) {
    const st = g.current;
    if (!st || e.pointerId !== st.pointerId) return;
    const dx = e.clientX - st.x,
      dy = e.clientY - st.y;
    if (st.mode === "pending") {
      if (st.mouse) {
        if (st.pinned && Math.abs(dy) > 6) begin(st);
      } else if (Math.hypot(dx, dy) > 8) stop();
      return;
    }
    if (st.mode === "held") {
      if (st.pinned && Math.abs(dy) > 6) begin(st);
      else if (!st.pinned && Math.hypot(dx, dy) > 12) stop();
      return;
    }
    const list = pinsRef.current.filter((x) => x !== st.id);
    const to = Math.max(
      0,
      Math.min(list.length, st.from + Math.round(dy / st.rowH)),
    );
    list.splice(to, 0, st.id);
    if (live.current?.join() !== list.join()) {
      live.current = list;
      setOrder(list);
    }
    setDrag({ id: st.id, offset: dy - (to - st.from) * st.rowH });
  }
  function up(e: globalThis.PointerEvent) {
    const st = g.current;
    if (!st || e.pointerId !== st.pointerId) return;
    if (st.mode === "drag") {
      if (live.current) save(live.current);
      suppress.current = Date.now() + 400;
    } else if (st.mode === "held") {
      setMenu({ id: st.id, x: e.clientX, y: e.clientY });
      suppress.current = Date.now() + 400;
    }
    live.current = null;
    setOrder(null);
    setDrag(null);
    stop();
  }
  function cancel() {
    live.current = null;
    setOrder(null);
    setDrag(null);
    stop();
  }
  useEffect(() => () => stop(), []);
  /** Props for one chat row. Reordering is off while the list is filtered. */
  function props(id: string, canDrag = true) {
    const pinned = canDrag && pins.includes(id);
    const style: CSSProperties | undefined =
      drag?.id === id
        ? { transform: `translateY(${drag.offset}px)` }
        : undefined;
    return {
      style,
      "data-chat-id": id,
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (e.button !== 0 || g.current) return;
        const st: Gesture = {
          id,
          pointerId: e.pointerId,
          mouse: e.pointerType === "mouse",
          pinned,
          x: e.clientX,
          y: e.clientY,
          rowH: pitch(e.currentTarget),
          from: pins.indexOf(id),
          mode: "pending",
        };
        g.current = st;
        if (!st.mouse)
          st.timer = setTimeout(() => {
            if (g.current !== st || st.mode !== "pending") return;
            st.mode = "held";
            vibrate(12);
          }, 380);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
      },
      onContextMenu(e: MouseEvent<HTMLElement>) {
        e.preventDefault();
        // A touch hold opens the menu on release (or turns into a drag), not here.
        if (g.current && !g.current.mouse && g.current.mode !== "pending") return;
        cancel();
        let { clientX: x, clientY: y } = e;
        if (!x && !y) {
          const r = e.currentTarget.getBoundingClientRect();
          x = r.left + 24;
          y = r.bottom - 8;
        }
        setMenu({ id, x, y });
        suppress.current = Date.now() + 400;
      },
    };
  }
  return {
    menu,
    close: () => setMenu(null),
    order: order ?? pins,
    dragging: drag?.id ?? null,
    props,
    /** True right after a drag or a menu opened, so that tap does not also open the chat. */
    blocked: () => Date.now() < suppress.current,
  };
}

/** The small menu for one chat: pin, move, mark as read. */
export function ChatMenu({
  menu,
  pinned,
  index,
  count,
  unread,
  onPin,
  onMove,
  onRead,
  onDelete,
  deleteLabel = "Delete chat",
  close,
}: {
  menu: NonNullable<RowMenu>;
  pinned: boolean;
  index: number;
  count: number;
  unread: boolean;
  onPin: () => void;
  onMove: (by: number) => void;
  onRead?: () => void;
  onDelete?: () => void;
  deleteLabel?: string;
  close: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });
  useEffect(() => {
    const el = box.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({
        left: Math.max(8, Math.min(menu.x, innerWidth - r.width - 8)),
        top: Math.max(8, Math.min(menu.y, innerHeight - r.height - 8)),
      });
      el.querySelector<HTMLButtonElement>("button")?.focus();
    }
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);
  const act = (fn: () => void) => () => {
    fn();
    close();
  };
  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll("button") || [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]
      ?.focus();
  };
  return (
    <div
      ref={box}
      className="message-menu chat-menu"
      role="menu"
      style={pos}
      onKeyDown={arrows}
    >
      <button type="button" role="menuitem" onClick={act(onPin)}>
        {pinned ? <PinOff size={16} /> : <Pin size={16} />}
        {pinned ? "Unpin" : "Pin to top"}
      </button>
      {pinned && index > 0 && (
        <button type="button" role="menuitem" onClick={act(() => onMove(-1))}>
          <ArrowUp size={16} /> Move up
        </button>
      )}
      {pinned && index < count - 1 && (
        <button type="button" role="menuitem" onClick={act(() => onMove(1))}>
          <ArrowDown size={16} /> Move down
        </button>
      )}
      {unread && onRead && (
        <button type="button" role="menuitem" onClick={act(onRead)}>
          <CheckCheck size={16} /> Mark as read
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          role="menuitem"
          className="menu-danger"
          onClick={act(onDelete)}
        >
          <Trash2 size={16} /> {deleteLabel}
        </button>
      )}
    </div>
  );
}

/** Drag handle between the chat list and the open chat. Double-click resets the width. */
export function ListResizer({
  width,
  setWidth,
}: {
  width: number | null;
  setWidth: (w: number | null) => void;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const max = () => Math.max(300, Math.min(640, innerWidth - 84 - 420));
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, 260), max()));
  const current = (el: HTMLElement) =>
    width ??
    (el.previousElementSibling as HTMLElement | null)?.getBoundingClientRect()
      .width ??
    340;
  const end = () => {
    start.current = null;
    document.body.classList.remove("resizing-list");
  };
  return (
    <div
      className="list-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat list"
      aria-valuemin={260}
      aria-valuemax={640}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        start.current = { x: e.clientX, w: current(e.currentTarget) };
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add("resizing-list");
      }}
      onPointerMove={(e) => {
        if (start.current)
          setWidth(clamp(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={end}
      onLostPointerCapture={end}
      onDoubleClick={() => setWidth(null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          setWidth(
            clamp(
              current(e.currentTarget) + (e.key === "ArrowLeft" ? -step : step),
            ),
          );
        }
      }}
    />
  );
}
