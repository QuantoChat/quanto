import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Users,
  Plus,
  Send,
  Paperclip,
  Info,
  Download,
  LockKeyhole,
  X,
} from "lucide-react";
import { api } from "./api";
import { loadHistory, saveHistory } from "./history";
import { swipeToReply } from "./feel";
import { pasteToAttach, usePasteAnywhere } from "./paste";
import { isPhoto, PHOTO_TYPES } from "./Lightbox";
import { markRoomRead, roomUnread, useRoomRead } from "./unread";
import MessageActions from "./MessageActions";
import { cacheKey, uploadFile, rememberFile, describeFileError } from "./blobs";
import { fold, excerpt, nextExpiry, chatPref, setChatPref, type View, type Msg } from "./features";
import {
  MessageBody,
  MetaExtras,
  PinnedBar,
  ComposerBanner,
  ComposerMenu,
  PollDialog,
  ScheduleDialog,
  ScheduledBar,
  TypingLine,
  VoiceRecorder,
  VideoNoteRecorder,
} from "./MessageBits";
import { MuteButton } from "./Notifications";
import GroupSettings, { GroupRow } from "./GroupSettings";
import { usePins, useChatRows, ChatMenu } from "./ChatOrder";
import { useGroupPreviews, groupContextOK } from "./groupRoster";
import Reactions, { MessageFile, insertEmoji } from "./Reactions";
import { useFileAttach, UploadProgress } from "./FileBubble";
import {
  encryptMessage,
  decryptMessage,
  sign,
  sanitizeName,
  b64,
  un64,
  hash,
  validateCard,
  type Card,
  type Identity,
  type Contact,
  type Envelope,
  type Content,
} from "./crypto";
import {
  createGroup,
  groupCards,
  groupDigest,
  activeMembers,
  memberStateBody,
  groupCommit,
  batchBody,
  groupSalt,
  checkGroupCommit,
  GROUP_MAX,
  type Group,
} from "./social";
/** The relay rejects envelopes more than 15 minutes from its clock; re-encrypt older retries. */
const RETRY_WINDOW = 14 * 60 * 1000;
export default function Groups({
  identity,
  contacts,
  close,
  onForward,
  latest = {},
  vaultKey,
  sideSlot = null,
  filter = "",
}: {
  identity: Identity;
  contacts: Contact[];
  close: () => void;
  onForward: (c: Content) => void;
  /** Newest message number per group, from the main sync (for unread dots). */
  latest?: Record<string, number>;
  /** Encrypts this device's copy of group history. */
  vaultKey?: CryptoKey;
  /** Wide screens: the app sidebar element the group list renders into. */
  sideSlot?: HTMLElement | null;
  /** The sidebar search text (filters the sidebar list). */
  filter?: string;
}) {
  const readSeq = useRoomRead(identity.card.id);
  const [rooms, setRooms] = useState<Group[]>([]),
    [roomsLoaded, setRoomsLoaded] = useState(false),
    [selected, setSelected] = useState<string | null>(null),
    [creating, setCreating] = useState(false),
    [name, setName] = useState(""),
    [picked, setPicked] = useState<string[]>([]),
    [draft, setDraft] = useState(""),
    [file, setFile] = useState<Content["file"]>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [info, setInfo] = useState(false),
    [hidden, setHidden] = useState(0),
    [messages, setMessages] = useState<
      { envelope: Envelope; content: Content }[]
    >([]);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  // Up to 32 KB inline; larger files are encrypted once and every member gets the same reference.
  const files = useFileAttach(identity, setFile, setError, 32768);
  const alive = useRef(true),
    bottom = useRef<HTMLDivElement>(null),
    pending = useRef<{
      key: string;
      batch: string;
      envelopes: Envelope[];
      commit: string;
      commitProof: string;
      time: number;
      content: Content;
    } | null>(null),
    kickSync = useRef<() => void>(() => {}),
    lastScrollChat = useRef<string | null>(null),
    contactsRef = useRef(contacts),
    newGroup = useRef<ReturnType<typeof createGroup> | null>(null);
  const [fetched, setFetched] = useState<Card[]>([]),
    [replyTo, setReplyTo] = useState<View | null>(null),
    [editing, setEditing] = useState<View | null>(null),
    [ttl, setTtl] = useState(0),
    [silent, setSilent] = useState(false),
    [pollOpen, setPollOpen] = useState(false),
    [scheduleOpen, setScheduleOpen] = useState(false),
    [scheduled, setScheduled] = useState<
      { id: string; at: number; room: string; text: string }[]
    >([]),
    [typing, setTyping] = useState<string[]>([]),
    [tick, setTick] = useState(0),
    [videoNote, setVideoNote] = useState(false);
  const lastTyping = useRef(0);
  // Member cards come from the relay by identity id. An id is the hash of the card's keys,
  // so the relay cannot substitute different keys for a member the owner listed.
  const allContacts = useMemo(
    () => [
      ...contacts,
      ...fetched
        .filter((c) => !contacts.some((x) => x.card.id === c.id))
        .map((card) => ({ card, verified: false })),
    ],
    [contacts, fetched],
  );
  contactsRef.current = allContacts;
  const preview = useGroupPreviews(identity, rooms, allContacts);
  // Pinned groups first (in the order you set), then the latest activity.
  const gPins = usePins("quanto.gpins." + identity.card.id);
  const knownRoom = (id: string) => rooms.some((r) => r.id === id);
  const shownPins = gPins.pins.filter(knownRoom);
  const gRows = useChatRows(shownPins, gPins.save);
  const menuRoom = gRows.menu?.id || "";
  const nameOf = (id: string) =>
    id === identity.card.id
      ? "You"
      : allContacts.find((c) => c.card.id === id)?.card.name || "Member";
  const others = contacts.filter((c) => c.card.id !== identity.card.id);
  const group = rooms.find((r) => r.id === selected),
    me = group?.members.find((m) => m.id === identity.card.id),
    missing = (group?.members || []).filter(
      (m) =>
        m.id !== identity.card.id &&
        !allContacts.some((c) => c.card.id === m.id),
    );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function refresh() {
    const r = await api(identity, "groups", {});
    if (alive.current) {
      setRooms(r.rooms);
      setRoomsLoaded(true);
    }
    return r.rooms as Group[];
  }
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        await refresh();
      } catch (e) {
        if (!stopped) setError((e as Error).message);
      }
      if (!stopped) timer = setTimeout(run, 8000);
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [identity.card.id]);
  const roster = group ? JSON.stringify(group.members) : "";
  const memberIds = rooms
    .flatMap((r) => r.members.map((m) => m.id))
    .filter((id, i, a) => a.indexOf(id) === i)
    .join(",");
  useEffect(() => {
    let stop = false;
    const need = memberIds
      .split(",")
      .filter(
        (id) =>
          id &&
          id !== identity.card.id &&
          !contacts.some((c) => c.card.id === id) &&
          !fetched.some((c) => c.id === id),
      )
      .slice(0, 64);
    if (!need.length) return;
    void (async () => {
      const got: Card[] = [];
      for (const id of need) {
        try {
          const r = await api(identity, "contact", { id });
          const card = await validateCard(r.card);
          if (card.id === id) got.push(card);
        } catch {}
      }
      if (!stop && got.length) setFetched((old) => [...old, ...got]);
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberIds, contacts]);
  const folded = useMemo(
    () => fold(messages, identity.card.id, Date.now()),
    [messages, identity.card.id, tick],
  );
  useEffect(() => {
    const n = nextExpiry(folded.items);
    if (!n) return;
    const t = setTimeout(
      () => setTick((x) => x + 1),
      Math.max(250, n - Date.now() + 50),
    );
    return () => clearTimeout(t);
  }, [folded]);
  useEffect(() => {
    setReplyTo(null);
    setEditing(null);
    setSilent(false);
    setTyping([]);
    setTtl(selected ? chatPref(selected).ttl || 0 : 0);
    setInfo(false);
  }, [selected]);
  async function loadScheduled() {
    try {
      const r = await api(identity, "scheduled", {});
      const out: { id: string; at: number; room: string; text: string }[] = [];
      for (const it of r.items || []) {
        if (it.kind !== "group") continue;
        try {
          const c = await decryptMessage(identity, identity.card, it.envelope);
          out.push({ id: it.id, at: it.at, room: it.room, text: excerpt(c) });
        } catch {}
      }
      if (alive.current) setScheduled(out);
    } catch {}
  }
  useEffect(() => {
    void loadScheduled();
    const t = setInterval(() => void loadScheduled(), 60000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity.card.id]);
  useEffect(() => {
    setMessages([]);
    setHidden(0);
    if (!group || me?.state !== "active") return;
    const g = group;
    let stopped = false,
      working = false,
      again = false,
      waitNext = false,
      parked: AbortController | null = null,
      cursor = 0;
    let timer: ReturnType<typeof setTimeout>;
    const scope = "g:" + g.id;
    historyRoom.current = null;
    // Show this device's copy of the group at once; then fetch only what is new.
    const restored = (
      vaultKey
        ? loadHistory(vaultKey, identity.card.id, scope).then((h) => {
            if (!h || stopped) return;
            cursor = h.cursor;
            setMessages(h.items as Msg[]);
          })
        : Promise.resolve()
    )
      .catch(() => {})
      .finally(() => {
        if (!stopped)
          historyRoom.current = { scope, cursor: () => cursor };
      });
    const run = async () => {
      if (working) {
        again = true;
        return;
      }
      working = true;
      clearTimeout(timer);
      let aborted = false,
        failed = false;
      try {
        await restored;
        const cards = groupCards(g, identity, contactsRef.current);
        const ctl = new AbortController();
        parked = waitNext ? ctl : null;
        let result;
        try {
          // Caught up: wait on the relay until the next group message arrives.
          result = await api(
            identity,
            "group-sync",
            { room: g.id, after: cursor, ...(waitNext ? { wait: 25000 } : {}) },
            { timeout: waitNext ? 40000 : 15000, signal: ctl.signal },
          );
        } catch (e) {
          if (ctl.signal.aborted) {
            aborted = true;
            return;
          }
          throw e;
        } finally {
          parked = null;
        }
        if (!stopped && Array.isArray(result.typing))
          setTyping((old) =>
            old.length || result.typing.length ? result.typing : old,
          );
        const decoded: { envelope: Envelope; content: Content }[] = [];
        let bad = 0;
        // One bad item must not stall the group: hide it, count it and move past it.
        for (const item of result.messages as {
          seq: number;
          envelope: Envelope;
          commit?: unknown;
          commitProof?: unknown;
        }[]) {
          if (Number.isSafeInteger(item?.seq))
            cursor = Math.max(cursor, item.seq);
          try {
            const sender =
              cards.find((c) => c.id === item.envelope.from) ||
              contactsRef.current.find((c) => c.card.id === item.envelope.from)?.card;
            if (!sender) throw Error("Unknown group sender.");
            const content = await decryptMessage(
              identity,
              sender,
              item.envelope,
            );
            if (
              content.group?.id !== g.id ||
              !(await groupContextOK(
                identity,
                g,
                content.group.digest,
                sender.id,
                contactsRef.current,
              ))
            )
              throw Error("Group message context rejected.");
            checkGroupCommit(
              sender,
              g.id,
              content,
              item.commit,
              item.commitProof,
            );
            decoded.push({ envelope: item.envelope, content });
          } catch {
            bad++;
          }
        }
        if (!stopped) {
          if (decoded.length)
            setMessages((old) => {
              const ids = new Set(old.map((x) => x.envelope.id));
              return [...old, ...decoded.filter((x) => !ids.has(x.envelope.id))];
            });
          if (bad) setHidden((n) => n + bad);
          if (document.visibilityState === "visible")
            markRoomRead(identity.card.id, g.id, cursor);
          waitNext = (result.messages as unknown[]).length < 50;
        }
      } catch (e) {
        if (!stopped) setError((e as Error).message);
        failed = true;
        waitNext = false;
      } finally {
        working = false;
        const next = again || aborted ? 0 : failed ? 3000 : 120;
        again = false;
        if (!stopped) timer = setTimeout(run, next);
      }
    };
    kickSync.current = () => {
      // Cut a parked wait short so a just-sent message shows as delivered at once.
      if (parked) {
        again = true;
        parked.abort();
      } else void run();
    };
    const seen = () => {
      if (document.visibilityState === "visible" && cursor)
        markRoomRead(identity.card.id, g.id, cursor);
    };
    document.addEventListener("visibilitychange", seen);
    void run();
    return () => {
      stopped = true;
      kickSync.current = () => {};
      clearTimeout(timer);
      parked?.abort();
      document.removeEventListener("visibilitychange", seen);
      historyRoom.current = null;
    };
  }, [selected, roster, allContacts.length]);
  // Save this device's encrypted copy of the open group shortly after it changes.
  const historyRoom = useRef<{ scope: string; cursor: () => number } | null>(
    null,
  );
  useEffect(() => {
    const room = historyRoom.current;
    if (!vaultKey || !room) return;
    const t = setTimeout(() => {
      void saveHistory(vaultKey, identity.card.id, room.scope, {
        cursor: room.cursor(),
        items: messages,
        raw: [],
      }).catch(() => {});
    }, 1200);
    return () => clearTimeout(t);
  }, [messages]);
  // Chat opened: jump to the end. New message while reading the end (or one you sent):
  // glide to it. Reading older history: stay put.
  useEffect(() => {
    const box = bottom.current?.closest<HTMLElement>(".group-messages");
    const end = bottom.current;
    if (!end) return;
    const opened = lastScrollChat.current !== selected;
    lastScrollChat.current = selected;
    if (!box || opened) {
      end.scrollIntoView({ block: "end", behavior: "instant" });
      return;
    }
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 260;
    if (!near && !(messages[messages.length - 1]?.envelope.from === identity.card.id)) return;
    box.scrollTo({
      top: box.scrollHeight,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [messages.length, selected]);
  const openedAt = useMemo(() => Date.now(), [selected]);
  function choose(g: Group) {
    setSelected(g.id);
    setDraft("");
    setFile(undefined);
    pending.current = null;
    setError("");
  }
  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!newGroup.current)
        newGroup.current = createGroup(identity, name, picked);
      await api(identity, "group-create", newGroup.current);
      const id = newGroup.current.id;
      newGroup.current = null;
      await refresh();
      if (!alive.current) return;
      setSelected(id);
      setCreating(false);
      setName("");
      setPicked([]);
    } catch (e) {
      const msg = (e as Error).message;
      if (alive.current)
        setError(
          /add you as a contact/.test(msg)
            ? "Someone you picked hasn\u2019t added you back yet. Ask them to add you as a contact, then try again."
            : msg,
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function membership(action: "group-join" | "group-leave") {
    if (!group || busy) return;
    if (
      action === "group-leave" &&
      !confirm(
        "Leave this group? You will stop receiving new messages and cannot rejoin this version of the group.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      if (action === "group-join") groupCards(group, identity, allContacts);
      // The member signs their own join or leave; the relay cannot forge either.
      await api(identity, action, {
        room: group.id,
        proof: sign(
          identity,
          memberStateBody(
            group.id,
            identity.card.id,
            action === "group-join" ? "active" : "left",
          ),
        ),
      });
      await refresh();
      if (action === "group-leave" && alive.current) setSelected(null);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  /** Encrypts one content object for every active member; `at` schedules delivery. */
  async function sendGroup(
    base: Content,
    opts: { at?: number; cache?: boolean } = {},
  ) {
    if (!group) throw Error("Choose a group first.");
    const latest = (await refresh()).find((g) => g.id === group.id);
    if (!latest) throw Error("Group is unavailable.");
    // Only members whose join is signed by themselves (or the owner) receive copies.
    const all = groupCards(latest, identity, contactsRef.current),
      ids = activeMembers(latest, all),
      cards = all.filter((c) => ids.includes(c.id));
    const key = hash({ room: latest.id, members: ids, base, at: opts.at || 0 });
    const cached = opts.cache ? pending.current : null;
    let job = cached;
    if (cached?.key !== key || Date.now() - cached.time >= RETRY_WINDOW) {
      const batch = crypto.randomUUID();
      // One content object, committed to and encrypted identically for every member.
      const content: Content = {
        ...base,
        group: {
          id: latest.id,
          digest: groupDigest(latest),
          batch,
          salt: groupSalt(),
        },
      };
      const commit = groupCommit(content),
        commitProof = sign(identity, batchBody(latest.id, batch, commit));
      const envelopes = [];
      for (const card of cards)
        envelopes.push(await encryptMessage(identity, card, content, opts.at));
      job = { key, batch, envelopes, commit, commitProof, time: Date.now(), content };
      if (opts.cache) pending.current = job;
    }
    if (!alive.current || !job) return;
    if (JSON.stringify(job.envelopes).length > 2300000)
      throw Error(
        "This encrypted group message is too large. Shorten the text or choose a smaller attachment.",
      );
    const time = job.envelopes[0]?.time || Date.now();
    const expires = base.ttl ? time + base.ttl * 1000 : undefined;
    await api(identity, opts.at ? "group-schedule" : "group-send", {
      room: latest.id,
      batch: job.batch,
      envelopes: job.envelopes,
      commit: job.commit,
      commitProof: job.commitProof,
      ...(opts.at ? { at: opts.at } : {}),
      ...(expires ? { expires } : {}),
      ...(base.silent ? { silent: true } : {}),
    });
    if (opts.cache) pending.current = null;
    if (opts.at) await loadScheduled();
    kickSync.current();
    const own = job.envelopes.find((x) => x.to === identity.card.id);
    return own && !opts.at ? { envelope: own, content: job.content } : null;
  }
  /** Shows a group message the moment it is sent; swapped for the real copy once accepted. */
  async function sendShown(base: Content, opts: { cache?: boolean } = {}) {
    const temp: Msg = {
      envelope: {
        id: "local-" + crypto.randomUUID(),
        from: identity.card.id,
        to: identity.card.id,
        time: Date.now(),
      } as Envelope,
      content: base,
      pending: true,
    };
    setMessages((old) => [...old, temp]);
    try {
      const sent = await sendGroup(base, opts);
      setMessages((old) => {
        const rest = old.filter((x) => x !== temp);
        return sent && !rest.some((x) => x.envelope.id === sent.envelope.id)
          ? [...rest, sent]
          : rest;
      });
    } catch (e) {
      setMessages((old) => old.filter((x) => x !== temp));
      throw e;
    }
  }
  function control(c: Omit<Content, "text">) {
    void sendShown({ text: "", ...c }).catch((e) =>
      setError((e as Error).message),
    );
  }
  async function deleteForEveryone(v: View) {
    if (!group) return;
    try {
      await sendGroup({ text: "", del: { id: v.id } });
      await api(identity, "group-unsend", { room: group.id, batch: v.id }).catch(
        () => {},
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function composed(extra: Partial<Content> = {}): Content {
    return {
      text: draft.trim(),
      ...(file ? { file } : {}),
      ...(replyTo
        ? {
            reply: {
              id: replyTo.id,
              from: replyTo.m.envelope.from,
              text: excerpt({ ...replyTo.m.content, text: replyTo.text }),
            },
          }
        : {}),
      ...(ttl ? { ttl } : {}),
      ...(silent ? { silent: true } : {}),
      ...extra,
    };
  }
  function jumpTo(id: string) {
    const el = document.querySelector(
      `.group-messages [data-message-id="${CSS.escape(id)}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1400);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!group || busy || files.busy || (!draft.trim() && !file)) return;
    setError("");
    // Show it and clear the composer now; restore everything if the relay refuses it.
    const was = { draft, file, replyTo, editing };
    try {
      if (editing) {
        setEditing(null);
        setDraft("");
        await sendShown({ text: "", edit: { id: editing.id, text: draft.trim() } });
        return;
      }
      const content = composed();
      setDraft("");
      setFile(undefined);
      setReplyTo(null);
      await sendShown(content, { cache: true });
    } catch (e) {
      if (alive.current) {
        setError((e as Error).message);
        setDraft((d) => d || was.draft);
        setFile((f) => f || was.file);
        setReplyTo((r) => r || was.replyTo);
        if (was.editing) setEditing((x) => x || was.editing);
      }
    }
  }
  async function sendVoice(f: File, ms: number) {
    if (!group) return;
    try {
      const meta = { name: f.name, type: f.type };
      // Small clips travel inline; longer ones are encrypted once and every member gets the reference.
      const ref =
        f.size <= 32768
          ? { ...meta, size: f.size, data: b64(new Uint8Array(await f.arrayBuffer())) }
          : await uploadFile(identity, f, meta);
      if (ref.blob) rememberFile(cacheKey(ref.blob), f);
      await sendShown(composed({ text: "", file: ref, voice: { ms: Math.round(ms) } }));
      setReplyTo(null);
    } catch (e) {
      setError(describeFileError(e));
    }
  }

  async function attach(f?: File) {
    await files.attach(f);
  }
  usePasteAnywhere(
    !!group && me?.state === "active" && !info,
    (f) => void attach(f),
  );
  function download(f: NonNullable<Content["file"]>) {
    const bytes = un64(f.data ?? ""),
      url = URL.createObjectURL(
        new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }),
      );
    const a = document.createElement("a");
    a.href = url;
    a.download = sanitizeName(f.name);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // Wide screens list groups in the app sidebar (filtered by its search); phones list them here.
  const sideQuery = filter.trim().replace(/^@/, "").toLowerCase();
  const sortedRooms = [...rooms]
    .filter(
      (g) => !sideSlot || !sideQuery || g.name.toLowerCase().includes(sideQuery),
    )
    .sort((a, b) => {
      const pa = gRows.order.indexOf(a.id),
        pb = gRows.order.indexOf(b.id);
      if (pa >= 0 || pb >= 0) return (pa < 0 ? 1e9 : pa) - (pb < 0 ? 1e9 : pb);
      return (
        (preview(b.id)?.time || b.last?.time || b.created) -
        (preview(a.id)?.time || a.last?.time || a.created)
      );
    });
  const roomRows = (
    <>
      {sortedRooms.map((g) => (
        <GroupRow
          key={g.id}
          g={g}
          me={identity.card.id}
          preview={preview(g.id)}
          nameOf={nameOf}
          unread={g.id !== selected && roomUnread(readSeq, latest, g.id)}
          pinned={shownPins.includes(g.id)}
          extraClass={
            (gRows.dragging === g.id ? " dragging" : "") +
            (sideSlot && g.id === selected ? " selected" : "")
          }
          rowProps={gRows.props(g.id)}
          onOpen={() => gRows.blocked() || choose(g)}
        />
      ))}
      {gRows.menu && (
        <ChatMenu
          menu={gRows.menu}
          pinned={gPins.pins.includes(menuRoom)}
          index={shownPins.indexOf(menuRoom)}
          count={shownPins.length}
          unread={false}
          onPin={() => gPins.toggle(menuRoom)}
          onMove={(by) => gPins.move(menuRoom, by, knownRoom)}
          close={gRows.close}
        />
      )}
    </>
  );
  return (
    <div className="groups-view">
      <header className="chat-header">
        <button
          className="icon-button"
          aria-label={group ? "Back to groups" : "Back to messages"}
          onClick={() => (group ? setSelected(null) : close())}
        >
          <ArrowLeft />
        </button>
        {group ? (
          <button
            className="group-heading gs-heading"
            title="Group info"
            onClick={() => setInfo(true)}
          >
            <strong>{group.name}</strong>
            <span>
              {`${group.members.filter((m) => m.state === "active").length} joined`}
              {group.members.some((m) => m.state === "invited")
                ? ` · ${group.members.filter((m) => m.state === "invited").length} invited`
                : ""}
              {" · tap for info"}
            </span>
          </button>
        ) : (
          <div className="group-heading">
            <strong>Groups</strong>
            <span>A shared space for your contacts</span>
          </div>
        )}
        {group && <MuteButton identity={identity} chat={group.id} />}
        {group ? (
          <button
            className="icon-button"
            title="Group info"
            aria-label="Group info"
            onClick={() => setInfo(true)}
          >
            <Info />
          </button>
        ) : (
          <button
            className="icon-button"
            aria-label="New group"
            onClick={() => {
              setCreating(!creating);
              newGroup.current = null;
            }}
          >
            <Plus />
          </button>
        )}
      </header>
      {error && (
        <div className="social-error" role="alert">
          {error}
          <button aria-label="Dismiss error" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {!group && (
        <div className="group-directory">
          {creating && (
            <form className="group-create" onSubmit={create}>
              <h3>New group</h3>
              <label>
                Group name
                <input
                  required
                  maxLength={60}
                  value={name}
                  disabled={busy}
                  onChange={(e) => {
                    setName(e.target.value);
                    newGroup.current = null;
                  }}
                  placeholder="Give your conversation a name"
                />
              </label>
              <p className="small muted">
                Choose up to {GROUP_MAX - 1} contacts; admins can add more
                later. Everyone must accept their invitation. The relay can see
                group names and membership.
              </p>
              {!others.length && (
                <p className="group-hint" role="status">
                  You don’t have any contacts yet. Add someone from Chats
                  first, then come back here.
                </p>
              )}
              <div className="group-picks">
                {others.map((c) => (
                    <label className="checkbox" key={c.card.id}>
                      <input
                        type="checkbox"
                        disabled={
                          busy ||
                          (!picked.includes(c.card.id) && picked.length >= GROUP_MAX - 1)
                        }
                        checked={picked.includes(c.card.id)}
                        onChange={(e) => {
                          newGroup.current = null;
                          setPicked((old) =>
                            e.target.checked
                              ? [...old, c.card.id]
                              : old.filter((id) => id !== c.card.id),
                          );
                        }}
                      />
                      {c.card.name}
                      {c.verified && (
                        <span className="group-pick-note">verified</span>
                      )}
                    </label>
                ))}
              </div>
              <button
                className="primary"
                disabled={busy || !picked.length || !name.trim()}
              >
                {busy ? "Creating…" : "Create group"}
              </button>
              {!busy && !!others.length && (!name.trim() || !picked.length) && (
                <p className="small muted">
                  {!name.trim()
                    ? "Give the group a name to continue."
                    : "Pick at least one contact to continue."}
                </p>
              )}
            </form>
          )}
          {!rooms.length && !creating && (
            <div className="group-empty">
              <Users size={40} />
              <h2>Bring everyone together.</h2>
              <p>
                Create a group with up to {GROUP_MAX} people. Messages are
                encrypted separately for each member.
              </p>
              <button className="primary" onClick={() => setCreating(true)}>
                New group
              </button>
            </div>
          )}
          {sideSlot ? (
            !!rooms.length &&
            !creating && (
              <div className="group-empty side-pick">
                <Users size={40} />
                <h2>Pick a group.</h2>
                <p>Open one from the list on the left, or start a new one.</p>
                <button className="primary" onClick={() => setCreating(true)}>
                  New group
                </button>
              </div>
            )
          ) : (
            roomRows
          )}
        </div>
      )}
      {group && info && (
        <GroupSettings
          identity={identity}
          group={group}
          contacts={allContacts}
          candidates={others}
          refresh={refresh}
          leave={() => void membership("group-leave")}
          deleted={() => {
            setInfo(false);
            setSelected(null);
          }}
          close={() => setInfo(false)}
        />
      )}
      {group && (
        <>
          <div
            className="privacy-strip group-strip"
            title="Owner and admins sign every member change"
          >
            <LockKeyhole size={13} />
            <span>Encrypted group · experimental</span>
            <span className="strip-roster">
              {group.members
                .map(
                  (m) =>
                    (m.id === identity.card.id
                      ? "You"
                      : contacts.find((c) => c.card.id === m.id)?.card.name ||
                        m.id.slice(0, 8)) +
                    (m.state !== "active" ? ` (${m.state})` : ""),
                )
                .join(", ")}
            </span>
          </div>
          {!!hidden && (
            <div className="sync-error" role="status">
              <span>
                {hidden === 1
                  ? "1 message failed verification and was hidden."
                  : hidden + " messages failed verification and were hidden."}
              </span>
            </div>
          )}
          {me?.state === "invited" ? (
            <div className="group-empty">
              <Users size={40} />
              <h2>You’re invited.</h2>
              <p>
                Messages are encrypted separately for each member. New members
                only receive messages sent after they join.
              </p>
              {!!missing.length && (
                <p className="group-hint" role="status">
                  Loading {missing.length === 1 ? "a member’s" : missing.length + " members’"} contact card…
                </p>
              )}
              <button
                className="primary"
                disabled={busy || !!missing.length}
                onClick={() => void membership("group-join")}
              >
                Accept invitation
              </button>
            </div>
          ) : (
            <>
              <PinnedBar
                pinned={folded.pinned}
                onJump={jumpTo}
                onUnpin={(id) => control({ pin: { id, on: false } })}
              />
              <div className="group-messages" aria-live="polite">
                {folded.items.map((v) => {
                  const m = v.m;
                  const mine = v.reactions.find((r) => r.mine)?.emoji;
                  const isPinned = folded.pinned.some((p) => p.id === v.id);
                  return (
                    <article
                      className={
                        "group-bubble " +
                        (v.own ? "own" : "") +
                        (isPhoto(m.content) &&
                        !v.text &&
                        !v.replyTo &&
                        !m.content.forwarded
                          ? " photo-only"
                          : "") +
                        (m.pending ? " pending" : "") +
                        (m.envelope.time > openedAt ? " msg-in" : "")
                      }
                      key={v.id}
                      data-message-id={v.id}
                      {...swipeToReply(() => {
                        setEditing(null);
                        setReplyTo(v);
                        messageInput.current?.focus();
                      })}
                    >
                      <MessageActions
                        content={{ ...m.content, text: v.text }}
                        onForward={onForward}
                        onReply={() => {
                          setEditing(null);
                          setReplyTo(v);
                          messageInput.current?.focus();
                        }}
                        onEdit={
                          v.own && v.text && !m.content.poll
                            ? () => {
                                setReplyTo(null);
                                setEditing(v);
                                setDraft(v.text);
                                messageInput.current?.focus();
                              }
                            : undefined
                        }
                        onDelete={v.own ? () => void deleteForEveryone(v) : undefined}
                        onPin={() => control({ pin: { id: v.id, on: !isPinned } })}
                        pinned={isPinned}
                        onReact={(emoji) => control({ react: { id: v.id, emoji } })}
                        myReaction={mine}
                      />
                      {m.content.forwarded && (
                        <span className="forward-label">Forwarded</span>
                      )}
                      <strong>{nameOf(m.envelope.from)}</strong>
                      <MessageBody
                        v={v}
                        me={identity.card.handle}
                        nameOf={nameOf}
                        onJump={jumpTo}
                        onVote={(opts) => control({ vote: { id: v.id, opts } })}
                        onReact={(emoji) => control({ react: { id: v.id, emoji } })}
                        fileView={(f) => <MessageFile file={f} />}
                      />
                      <time>
                        <MetaExtras v={v} />
                        {new Date(m.envelope.time).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    </article>
                  );
                })}
                {!folded.items.length && (
                  <p className="group-chat-empty">
                    Your group conversation starts here.
                  </p>
                )}
                <div ref={bottom} />
              </div>
              <TypingLine names={typing.map(nameOf)} />
              <ScheduledBar
                items={scheduled.filter((x) => x.room === group?.id)}
                onCancel={(id) =>
                  void api(identity, "schedule-cancel", { id })
                    .then(loadScheduled)
                    .catch((e) => setError((e as Error).message))
                }
              />
              {(replyTo || editing) && (
                <ComposerBanner
                  mode={editing ? "edit" : "reply"}
                  name={replyTo ? nameOf(replyTo.m.envelope.from) : undefined}
                  text={excerpt({
                    ...(editing || replyTo)!.m.content,
                    text: (editing || replyTo)!.text,
                  })}
                  onCancel={() => {
                    if (editing) setDraft("");
                    setEditing(null);
                    setReplyTo(null);
                  }}
                />
              )}
              {videoNote && (
                <VideoNoteRecorder
                  close={() => setVideoNote(false)}
                  onDone={(f, ms) => void sendVoice(f, ms)}
                  onError={setError}
                />
              )}
              {pollOpen && (
                <PollDialog
                  close={() => setPollOpen(false)}
                  onCreate={(poll) =>
                    sendShown(composed({ text: "", file: undefined, poll })).catch(
                      (e) => setError((e as Error).message),
                    )
                  }
                />
              )}
              {scheduleOpen && (
                <ScheduleDialog
                  close={() => setScheduleOpen(false)}
                  onPick={async (at) => {
                    if (!draft.trim() && !file)
                      throw Error("Write the message first, then schedule it.");
                    await sendGroup(composed(), { at });
                    setDraft("");
                    setFile(undefined);
                    setReplyTo(null);
                  }}
                />
              )}
              {file && (
                <div className="group-roster">
                  {files.preview && PHOTO_TYPES.includes(file.type) && (
                    <img className="attachment-thumb" src={files.preview} alt="" />
                  )}
                  {sanitizeName(file.name)}
                  <button
                    onClick={() => setFile(undefined)}
                    aria-label="Remove attachment"
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              <UploadProgress state={files} />
              <form
                className="group-composer"
                onSubmit={submit}
                {...pasteToAttach((f) => void attach(f))}
              >
                <ComposerMenu
                  disabled={busy || !!editing}
                  ttl={ttl}
                  silent={silent}
                  onTtl={(t) => {
                    setTtl(t);
                    if (selected) setChatPref(selected, { ttl: t });
                  }}
                  onSilent={setSilent}
                  onPoll={() => setPollOpen(true)}
                  onSchedule={() => setScheduleOpen(true)}
                  canSchedule
                  onVideoNote={() => setVideoNote(true)}
                />
                <Reactions
                  key={selected}
                  disabled={busy}
                  onEmoji={(e) =>
                    insertEmoji(messageInput.current, draft, e, 3000, setDraft)
                  }
                  onFile={(f) => void attach(f)}
                />
                <label
                  className="icon-button"
                  title="Attach a file up to 100 MB"
                >
                  <Paperclip />
                  <input
                    aria-label="Group attachment"
                    type="file"
                    hidden
                    onChange={(e) => {
                      void attach(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
                <textarea
                  aria-label="Group message"
                  ref={messageInput}
                  placeholder={editing ? "Edit your message…" : "Message the group…"}
                  maxLength={3000}
                  value={draft}
                  disabled={busy}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    if (
                      group &&
                      e.target.value.trim() &&
                      Date.now() - lastTyping.current > 3000
                    ) {
                      lastTyping.current = Date.now();
                      void api(identity, "typing", { room: group.id }).catch(
                        () => {},
                      );
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                {!draft.trim() && !file && !editing && !busy && !files.busy ? (
                  <VoiceRecorder
                    maxMs={600000}
                    onDone={(f, ms) => void sendVoice(f, ms)}
                    onError={setError}
                  />
                ) : (
                  <button
                    className="primary"
                    aria-label={editing ? "Save edit" : "Send group message"}
                    disabled={busy || files.busy || (!draft.trim() && !file)}
                  >
                    <Send size={20} />
                  </button>
                )}
              </form>
            </>
          )}
        </>
      )}
      {sideSlot &&
        createPortal(
          <>
            <div className="list-tabs">
              <span>
                Groups <b>{rooms.length}</b>
              </span>
              <Users size={15} />
            </div>
            <div className="conversations side-rows">
              {roomRows}
              {roomsLoaded && !rooms.length && (
                <p className="side-empty">No groups yet.</p>
              )}
              {!!rooms.length && !sortedRooms.length && (
                <p className="side-empty">No groups match your search.</p>
              )}
            </div>
          </>,
          sideSlot,
        )}
    </div>
  );
}
