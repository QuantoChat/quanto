import {
  InputMedia,
  MemoryStorage,
  TelegramClient,
  type DeleteMessageUpdate,
  type Dialog,
  type HistoryReadUpdate,
  type Message,
  type Peer,
  type User,
} from "@mtcute/web";
import { TG_API_HASH, TG_API_ID, TG_TEST } from "./config";
import { clearTgSession, loadTgSession, saveTgSession } from "./session";
import { registerTgEngine, setTgSummary } from "./summary";

export type TgKind = "user" | "bot" | "group" | "channel";
export type TgMsg = {
  id: number;
  chat: number;
  out: boolean;
  date: number;
  text: string;
  from: string;
  fromId: number;
  /** Label for media we don't show inline ("Video", "File: x.pdf"); "" if none. */
  media: string;
  photo: boolean;
  replyTo: number | null;
  /** Service line such as "pinned a message"; "" for normal messages. */
  service: string;
};
export type TgChat = {
  id: number;
  title: string;
  kind: TgKind;
  unread: number;
  pinned: boolean;
  muted: boolean;
  last: TgMsg | null;
  date: number;
  hasPhoto: boolean;
  canWrite: boolean;
};
export type Phase =
  | "idle"
  | "connecting"
  | "login"
  | "code"
  | "password"
  | "ready"
  | "error";
export type TgState = {
  phase: Phase;
  error: string;
  /** Login link to show as a QR code ("" while waiting). */
  qr: string;
  scanned: boolean;
  hint: string;
  codeInfo: string;
  me: string;
  chats: TgChat[];
  msgs: Record<number, TgMsg[]>;
  full: Record<number, boolean>;
  /** Downloaded pictures: "a:<chat>" avatars, "m:<chat>:<msg>" photos. */
  pics: Record<string, string>;
};
const initial: TgState = {
  phase: "idle",
  error: "",
  qr: "",
  scanned: false,
  hint: "",
  codeInfo: "",
  me: "",
  chats: [],
  msgs: {},
  full: {},
  pics: {},
};
const PAGE = 40;

const rpc = (e: unknown) =>
  String((e as { text?: unknown })?.text ?? (e as Error)?.message ?? "");
const AUTH_GONE =
  /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/;
export function describe(e: unknown): string {
  const t = rpc(e);
  const wait = /FLOOD_WAIT_(\d+)/.exec(t);
  if (wait)
    return `Telegram asks you to wait ${Math.ceil(Number(wait[1]) / 60)} min before trying again.`;
  if (/PHONE_NUMBER_INVALID/.test(t))
    return "That phone number isn't valid. Include the country code, e.g. +44 7700 900123.";
  if (/PHONE_CODE_INVALID/.test(t)) return "Wrong code. Check it and try again.";
  if (/PHONE_CODE_EXPIRED/.test(t)) return "That code expired. Send a new one.";
  if (/PASSWORD_HASH_INVALID/.test(t)) return "Wrong password. Try again.";
  if (/PHONE_NUMBER_UNOCCUPIED/.test(t))
    return "No Telegram account uses that number. Create one in the Telegram app first.";
  if (/PHONE_NUMBER_BANNED|USER_DEACTIVATED/.test(t))
    return "Telegram says this account is banned or deleted.";
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(t))
    return "Telegram rejected this app's registration.";
  if (/CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_SEND_.*FORBIDDEN/.test(t))
    return "You can't post in this chat.";
  if (/USER_IS_BLOCKED|YOU_BLOCKED_USER/.test(t))
    return "This person blocked you, or you blocked them.";
  if (/AbortError|aborted/i.test(t)) return "";
  if (/network|websocket|timeout|connect|fetch/i.test(t))
    return "Can't reach Telegram. Check your connection and try again.";
  return "Telegram error: " + (t.slice(0, 120) || "unknown");
}

function mediaOf(m: Message): { media: string; photo: boolean } {
  const md = m.media;
  if (!md) return { media: "", photo: false };
  switch (md.type) {
    case "photo":
      return { media: "Photo", photo: true };
    case "video":
      return {
        media: md.isRound ? "Video message" : md.isAnimation ? "GIF" : "Video",
        photo: false,
      };
    case "voice":
      return { media: "Voice message", photo: false };
    case "audio":
      return { media: "Audio", photo: false };
    case "sticker":
      return { media: (md.emoji ? md.emoji + " " : "") + "Sticker", photo: false };
    case "document":
      return { media: "File: " + (md.fileName || "document"), photo: false };
    case "poll":
      return { media: "Poll: " + String(md.question), photo: false };
    case "dice":
      return { media: md.emoji, photo: false };
    case "location":
    case "live_location":
    case "venue":
      return { media: "Location", photo: false };
    case "contact":
      return { media: "Contact", photo: false };
    case "webpage":
      return { media: "", photo: false };
    default:
      return { media: "Attachment", photo: false };
  }
}
const SERVICE: Record<string, string> = {
  chat_created: "created the group",
  channel_created: "created the channel",
  user_joined_link: "joined",
  user_joined_approved: "joined",
  users_added: "added members",
  user_left: "left",
  user_removed: "removed a member",
  title_changed: "changed the name",
  photo_changed: "changed the photo",
  photo_deleted: "removed the photo",
  message_pinned: "pinned a message",
  call: "Call",
  screenshot_taken: "took a screenshot",
};
function msgOf(m: Message): TgMsg {
  const { media, photo } = mediaOf(m);
  const action = m.action as { type?: string } | null;
  return {
    id: m.id,
    chat: m.chat.id,
    out: m.isOutgoing,
    date: m.date.getTime(),
    text: m.text || "",
    from: m.sender?.displayName || "",
    fromId: m.sender?.id ?? 0,
    media,
    photo,
    replyTo: m.replyToMessage?.id ?? null,
    service: m.isService ? SERVICE[action?.type || ""] || "Service message" : "",
  };
}
function chatOf(d: Dialog): TgChat {
  const p = d.peer;
  let kind: TgKind = "user",
    canWrite = true;
  if (p.type === "user") kind = p.isBot ? "bot" : "user";
  else if (p.chatType === "channel") {
    kind = "channel";
    canWrite = p.isCreator || !!p.adminRights?.postMessages;
  } else kind = "group";
  const last = d.lastMessage ? msgOf(d.lastMessage) : null;
  return {
    id: p.id,
    title: p.displayName || "Deleted account",
    kind,
    unread: d.unreadCount || (d.isManuallyUnread ? 1 : 0),
    pinned: d.isPinned,
    muted: !!d.isMuted,
    last,
    date: last?.date ?? 0,
    hasPhoto: !!p.photo,
    canWrite,
  };
}
/** Telegram's order: pinned chats (their order), then newest activity first. */
const sortChats = (list: TgChat[]) => [
  ...list.filter((c) => c.pinned),
  ...list.filter((c) => !c.pinned).sort((a, b) => b.date - a.date),
];

class Engine {
  state: TgState = initial;
  private subs = new Set<() => void>();
  private client: TelegramClient | null = null;
  private key: CryptoKey | null = null;
  private owner = "";
  private peers = new Map<number, Peer>();
  private raw = new Map<string, Message>();
  private pending: ((pw: string) => void) | null = null;
  private phone = "";
  private codeHash = "";
  private abort: AbortController | null = null;
  private viewing: number | null = null;
  private readTimer = new Map<number, ReturnType<typeof setTimeout>>();
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private wanted = new Set<string>();
  private queue: string[] = [];
  private active = 0;
  private generation = 0;

  subscribe = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };
  get = () => this.state;
  private set(p: Partial<TgState>) {
    this.state = { ...this.state, ...p };
    this.subs.forEach((f) => f());
    setTgSummary({
      connected: this.state.phase === "ready",
      unread: this.state.chats.some((c) => c.unread > 0 && !c.muted),
    });
  }
  private fresh(key: CryptoKey, owner: string) {
    this.key = key;
    this.owner = owner;
    this.generation++;
    this.client = new TelegramClient({
      apiId: TG_API_ID,
      apiHash: TG_API_HASH,
      storage: new MemoryStorage(),
      testMode: TG_TEST,
      logLevel: 1,
      initConnectionOptions: {
        deviceModel: "Quanto",
        systemVersion: "Web",
        appVersion: "1.0",
      },
    });
    return this.client;
  }

  /** Reconnects the saved login, or shows the connect screen if there is none. */
  async boot(key: CryptoKey, owner: string) {
    if (this.owner === owner && this.client && this.state.phase !== "error")
      return;
    await this.shutdown();
    const saved = await loadTgSession(key, owner);
    if (!saved) {
      this.key = key;
      this.owner = owner;
      this.set({ ...initial, phase: "login" });
      return;
    }
    this.set({ ...initial, phase: "connecting" });
    const c = this.fresh(key, owner),
      gen = this.generation;
    try {
      await c.importSession(saved);
      await c.connect();
      const me = await c.getMe();
      if (gen === this.generation) await this.ready(me);
    } catch (e) {
      if (gen !== this.generation) return;
      if (AUTH_GONE.test(rpc(e))) {
        await clearTgSession(owner);
        await this.drop();
        this.set({
          ...initial,
          phase: "login",
          error: "Your Telegram login ended (it was removed in Telegram). Connect again.",
        });
      } else {
        await this.drop();
        this.set({ ...initial, phase: "error", error: describe(e) });
      }
    }
  }
  retry() {
    if (this.key) {
      const key = this.key,
        owner = this.owner;
      this.owner = "";
      void this.boot(key, owner);
    }
  }

  // ---- Sign in -------------------------------------------------------------
  async loginQr(key: CryptoKey, owner: string) {
    await this.drop();
    const c = this.fresh(key, owner),
      gen = this.generation;
    this.abort = new AbortController();
    this.set({ ...initial, phase: "login" });
    try {
      const me = await c.signInQr({
        onUrlUpdated: (url) => gen === this.generation && this.set({ qr: url, scanned: false }),
        onQrScanned: () => gen === this.generation && this.set({ scanned: true }),
        password: () => this.askPassword(c),
        invalidPasswordCallback: () => this.set({ error: "Wrong password. Try again." }),
        abortSignal: this.abort.signal,
      });
      if (gen === this.generation) await this.ready(me);
    } catch (e) {
      if (gen === this.generation && !this.abort?.signal.aborted)
        this.set({ phase: "login", qr: "", error: describe(e) });
    }
  }
  private async askPassword(c: TelegramClient) {
    const hint = await c.getPasswordHint().catch(() => null);
    this.set({ phase: "password", hint: hint || "" });
    return new Promise<string>((resolve) => (this.pending = resolve));
  }
  async sendCode(key: CryptoKey, owner: string, phone: string) {
    await this.drop();
    const c = this.fresh(key, owner);
    this.set({ ...initial, phase: "login" });
    try {
      const r = await c.sendCode({ phone });
      if (!("phoneCodeHash" in r)) return await this.ready(r);
      this.phone = phone;
      this.codeHash = r.phoneCodeHash;
      this.set({
        phase: "code",
        error: "",
        codeInfo:
          r.type === "app"
            ? "Telegram sent a code to your Telegram app (check the chat from “Telegram”)."
            : r.type === "sms"
              ? "Telegram sent the code by SMS."
              : "Telegram sent you a code.",
      });
    } catch (e) {
      this.set({ phase: "login", error: describe(e) });
    }
  }
  async submitCode(code: string) {
    const c = this.client;
    if (!c) return;
    try {
      const me = await c.signIn({
        phone: this.phone,
        phoneCodeHash: this.codeHash,
        phoneCode: code.replace(/\D/g, ""),
      });
      await this.ready(me);
    } catch (e) {
      if (/SESSION_PASSWORD_NEEDED/.test(rpc(e))) {
        const hint = await c.getPasswordHint().catch(() => null);
        this.set({ phase: "password", hint: hint || "", error: "" });
      } else this.set({ error: describe(e) });
    }
  }
  async submitPassword(pw: string) {
    this.set({ error: "" });
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p(pw);
      return;
    }
    try {
      const me = await this.client!.checkPassword(pw);
      await this.ready(me);
    } catch (e) {
      this.set({ error: describe(e) });
    }
  }
  /** Stops a sign-in that is in progress and returns to the connect screen. */
  async cancelLogin() {
    await this.drop();
    this.set({ ...initial, phase: "login" });
  }

  private async ready(me: User) {
    const c = this.client!,
      gen = this.generation;
    await saveTgSession(this.key!, this.owner, await c.exportSession());
    this.set({ phase: "ready", me: me.displayName, error: "", qr: "", hint: "" });
    c.onNewMessage.add((m) => gen === this.generation && this.onNew(m));
    c.onEditMessage.add((m) => gen === this.generation && this.onEdit(m));
    c.onDeleteMessage.add((u) => gen === this.generation && this.onDelete(u));
    c.onHistoryRead.add((u) => gen === this.generation && this.onRead(u));
    await c.startUpdatesLoop();
    await this.loadChats();
  }

  // ---- Chats and messages --------------------------------------------------
  async loadChats() {
    const c = this.client;
    if (!c) return;
    const list: TgChat[] = [];
    try {
      for await (const d of c.iterDialogs({ limit: 300 })) {
        this.peers.set(d.peer.id, d.peer);
        if (d.lastMessage) this.raw.set(d.peer.id + ":" + d.lastMessage.id, d.lastMessage);
        list.push(chatOf(d));
      }
      this.set({ chats: sortChats(list) });
    } catch (e) {
      this.set({ error: describe(e) });
    }
  }
  private keep(m: Message) {
    this.raw.set(m.chat.id + ":" + m.id, m);
    if (!this.peers.has(m.chat.id)) this.peers.set(m.chat.id, m.chat);
  }
  async open(id: number) {
    const c = this.client,
      peer = this.peers.get(id);
    if (!c || !peer) return;
    if (!this.state.msgs[id]) {
      try {
        const page = await c.getHistory(peer, { limit: PAGE });
        page.forEach((m) => this.keep(m));
        this.set({
          msgs: { ...this.state.msgs, [id]: [...page].reverse().map(msgOf) },
          full: { ...this.state.full, [id]: page.length < PAGE },
        });
      } catch (e) {
        this.set({ error: describe(e) });
      }
    }
  }
  private loadingOlder = new Set<number>();
  async older(id: number) {
    const c = this.client,
      peer = this.peers.get(id),
      cur = this.state.msgs[id];
    if (!c || !peer || !cur?.length || this.state.full[id] || this.loadingOlder.has(id))
      return;
    this.loadingOlder.add(id);
    try {
      const first = cur[0];
      const page = await c.getHistory(peer, {
        limit: PAGE,
        offset: { id: first.id, date: Math.floor(first.date / 1000) },
      });
      page.forEach((m) => this.keep(m));
      const have = new Set(cur.map((m) => m.id));
      const add = [...page].reverse().map(msgOf).filter((m) => !have.has(m.id));
      this.set({
        msgs: { ...this.state.msgs, [id]: [...add, ...this.state.msgs[id]] },
        full: { ...this.state.full, [id]: page.length < PAGE },
      });
    } catch (e) {
      this.set({ error: describe(e) });
    } finally {
      this.loadingOlder.delete(id);
    }
  }
  /** The chat on screen (page visible), or null. New messages there are marked read. */
  setViewing(id: number | null) {
    this.viewing = id;
    if (id !== null) this.markRead(id);
  }
  private markRead(id: number) {
    const chat = this.state.chats.find((c) => c.id === id);
    if (!chat?.unread) return;
    this.set({
      chats: this.state.chats.map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
    });
    if (this.readTimer.has(id)) return;
    this.readTimer.set(
      id,
      setTimeout(() => {
        this.readTimer.delete(id);
        const peer = this.peers.get(id);
        if (peer) void this.client?.readHistory(peer).catch(() => {});
      }, 600),
    );
  }
  async send(id: number, text: string, replyTo: number | null, file?: File) {
    const c = this.client,
      peer = this.peers.get(id);
    if (!c || !peer) throw new Error("Not connected to Telegram.");
    try {
      const params = replyTo ? { replyTo } : {};
      const m = file
        ? await c.sendMedia(
            peer,
            /^image\/(jpeg|png|webp)$/.test(file.type)
              ? InputMedia.photo(file, { caption: text })
              : InputMedia.document(file, { caption: text, fileName: file.name }),
            params,
          )
        : await c.sendText(peer, text, params);
      this.onNew(m);
    } catch (e) {
      throw new Error(describe(e) || "Couldn't send.");
    }
  }

  // ---- Live updates --------------------------------------------------------
  private onNew(m: Message) {
    this.keep(m);
    const msg = msgOf(m),
      id = msg.chat;
    const list = this.state.msgs[id];
    if (list?.some((x) => x.id === msg.id)) return;
    const i = this.state.chats.findIndex((c) => c.id === id);
    const p: Partial<TgState> = {};
    if (i < 0) this.reloadSoon();
    else {
      const chats = [...this.state.chats];
      const ch = { ...chats[i], last: msg, date: msg.date };
      if (msg.out) ch.unread = 0;
      else if (this.viewing !== id) ch.unread += 1;
      chats[i] = ch;
      p.chats = sortChats(chats);
    }
    if (list) p.msgs = { ...this.state.msgs, [id]: [...list, msg] };
    this.set(p);
    if (!msg.out && this.viewing === id) {
      const peer = this.peers.get(id);
      if (peer) void this.client?.readHistory(peer).catch(() => {});
    }
  }
  private onEdit(m: Message) {
    this.keep(m);
    const msg = msgOf(m),
      id = msg.chat,
      list = this.state.msgs[id];
    this.set({
      msgs: list
        ? { ...this.state.msgs, [id]: list.map((x) => (x.id === msg.id ? msg : x)) }
        : this.state.msgs,
      chats: this.state.chats.map((c) =>
        c.id === id && c.last?.id === msg.id ? { ...c, last: msg } : c,
      ),
    });
  }
  private onDelete(u: DeleteMessageUpdate) {
    const gone = new Set(u.messageIds);
    const only = u.channelId ? -1000000000000 - u.channelId : null;
    const msgs: Record<number, TgMsg[]> = {};
    for (const [k, list] of Object.entries(this.state.msgs)) {
      const id = Number(k);
      msgs[id] =
        only === null ? (id < -1000000000000 ? list : list.filter((m) => !gone.has(m.id)))
        : id === only ? list.filter((m) => !gone.has(m.id)) : list;
    }
    this.set({ msgs });
  }
  private onRead(u: HistoryReadUpdate) {
    if (u.isOutbox) return;
    this.set({
      chats: this.state.chats.map((c) =>
        c.id === u.chatId ? { ...c, unread: Math.max(0, u.unreadCount || 0) } : c,
      ),
    });
  }
  private reloadSoon() {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => void this.loadChats(), 800);
  }

  // ---- Pictures --------------------------------------------------------------
  /** Asks for an avatar ("a:<chat>") or a photo ("m:<chat>:<msg>"); at most 3 downloads at a time. */
  want(k: string) {
    if (this.state.pics[k] || this.wanted.has(k) || !this.client) return;
    this.wanted.add(k);
    this.queue.push(k);
    this.pump();
  }
  private pump() {
    while (this.active < 3 && this.queue.length) {
      const k = this.queue.shift()!;
      this.active++;
      const gen = this.generation;
      void this.fetchPic(k)
        .then((url) => {
          if (url && gen === this.generation)
            this.set({ pics: { ...this.state.pics, [k]: url } });
          else if (url) URL.revokeObjectURL(url);
        })
        .catch(() => {})
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
  private async fetchPic(k: string): Promise<string> {
    const c = this.client;
    if (!c) return "";
    const [kind, a, b] = k.split(":");
    let bytes: Uint8Array | null = null;
    let type = "image/jpeg";
    if (kind === "a") {
      const photo = this.peers.get(Number(a))?.photo;
      if (photo) bytes = await c.downloadAsBuffer(photo.small);
    } else {
      const media = this.raw.get(a + ":" + b)?.media;
      if (media?.type === "photo")
        bytes = await c.downloadAsBuffer(media.getThumbnail("x") ?? media);
      type = "image/jpeg";
    }
    if (!bytes?.length) return "";
    return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  }

  // ---- Leaving -----------------------------------------------------------------
  /** Disconnects but keeps the saved login (lock, switching accounts). */
  async shutdown() {
    await this.drop();
    this.owner = "";
    this.key = null;
    this.set({ ...initial });
  }
  /** Logs this device out of Telegram and forgets the saved login. */
  async logout() {
    const owner = this.owner,
      key = this.key;
    try {
      await this.client?.logOut();
    } catch {}
    await clearTgSession(owner);
    await this.drop();
    this.key = key;
    this.set({ ...initial, phase: "login" });
  }
  private async drop() {
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.pending = null;
    const c = this.client;
    this.client = null;
    clearTimeout(this.reloadTimer);
    this.readTimer.forEach((t) => clearTimeout(t));
    this.readTimer.clear();
    this.peers.clear();
    this.raw.clear();
    this.wanted.clear();
    this.queue = [];
    Object.values(this.state.pics).forEach((u) => URL.revokeObjectURL(u));
    this.state = { ...this.state, pics: {} };
    try {
      await c?.destroy();
    } catch {}
  }
}

export const engine = new Engine();
registerTgEngine(engine);
