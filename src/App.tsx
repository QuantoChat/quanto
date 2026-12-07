import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type { CSSProperties } from "react";
import { Pin as PinMark } from "lucide-react";
import { usePins, useChatRows, ChatMenu, ListResizer } from "./ChatOrder";
import { clearHistory, loadHistory, saveHistory, type Raw } from "./history";
import { clearTgSession } from "./telegram/session";
import { tgConfigured } from "./telegram/config";
import { initRoomRead, roomUnread, useRoomRead } from "./unread";
import { pasteToAttach, usePasteAnywhere } from "./paste";
import Lightbox, { isPhoto, PHOTO_TYPES } from "./Lightbox";
import type { Pay } from "./payments/types";
import {
  chime,
  unlockAudio,
  swipeToReply,
  soundOn,
  setSoundOn,
} from "./feel";
import {
  MessageCircle,
  Bell,
  Wallet as WalletIcon,
  Users,
  Phone,
  Video,
  Search,
  Plus,
  LockKeyhole,
  ShieldCheck,
  Settings,
  Send,
  Paperclip,
  ChevronLeft,
  X,
  Check,
  CheckCheck,
  Copy,
  Share2,
  Link,
  Download,
  FileText,
  Wallet,
  Info,
  Bookmark,
  LogOut,
  Upload,
  KeyRound,
  AlertCircle,
  RefreshCw,
  Eye,
  Trash2,
  Radio,
  Ban,
} from "lucide-react";
import { stringToHex } from "viem";
import {
  createIdentity,
  createVault,
  packVault,
  unlockVault,
  unlockVaultWithKey,
  updateProfile,
  validateCard,
  encryptMessage,
  decryptMessage,
  isControl,
  linkWallet,
  walletMessage,
  fingerprint,
  b64,
  un64,
  hash,
  request,
  sanitizeName,
  type Identity,
  type Unlocked,
  type Card,
  type Contact,
  type Content,
  type Envelope,
  type Vault,
} from "./crypto";
import {
  loginAccount,
  enrollAccount,
  checkRev,
  noteRev,
  changePassword,
  username as normalizeUsername,
} from "./account";
import { sessionKey } from "./session";
import { apiFetch, siteOrigin, NATIVE_APP } from "./endpoint";
import { api, register, send } from "./api";
import { isCallSignalText } from "./social";
// Loaded on first use so the first screen arrives sooner.
const Groups = lazy(() => import("./Groups"));
const TelegramPane = lazy(() => import("./telegram/TelegramPane"));
import { bootTelegram, stopTelegram, useTgSummary } from "./telegram/summary";
// In-chat crypto payments load only when a payment shows up or is opened.
const payUi = () => import("./payments/ui");
const PaySheet = lazy(() => payUi().then((m) => ({ default: m.PaySheet })));
const PaymentCard = lazy(() => payUi().then((m) => ({ default: m.PaymentCard })));
const PaymentSettings = lazy(() =>
  payUi().then((m) => ({ default: m.PaymentSettings })),
);
import PeopleSearch from "./PeopleSearch";
import { NotificationSettings, MuteButton } from "./Notifications";
import { usePushSession } from "./push";
import Calls, { type CallHandle } from "./Calls";
import "./social.css";
import "./messenger.css";
import "./afterlight.css";
import "./afterlight-app.css";
import "./afterlight-polish.css";
import "./features.css";
import Brand, { EclipseMark } from "./Brand";
const Landing = lazy(() => import("./Landing"));
import Reactions, { MessageFile, insertEmoji } from "./Reactions";
import ProfileEditor from "./ProfileEditor";
import { SettingsSheet, SharePage, Toggle, Choice } from "./Settings";
import DeleteChatDialog from "./DeleteChat";
const Channels = lazy(() => import("./Channels"));
import MessageActions from "./MessageActions";
import ForwardDialog from "./ForwardDialog";
import { useReadReceipts } from "./useReadReceipts";
import {
  fold,
  excerpt,
  nextExpiry,
  pruneGone,
  chatPref,
  setChatPref,
  lastSeen,
  plain,
  type View,
} from "./features";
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
import { useFileAttach, useFileSession, UploadProgress } from "./FileBubble";
import { cacheKey, uploadFile, rememberFile, describeFileError } from "./blobs";

const STORAGE = "quanto.vault.v1";
/** The relay rejects envelopes more than 15 minutes from its clock; re-encrypt older retries. */
const RETRY_WINDOW = 14 * 60 * 1000;
const IDLE_LOCK = 10 * 60 * 1000;
/** Like api.register, but marks the relay's "newer profile already registered" answer. */
async function registerCard(i: Identity) {
  const res = await apiFetch("register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request(i, "register", { card: i.card })),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res
    .json()
    .catch(() => ({ error: "Relay returned an invalid response." }));
  if (!res.ok) {
    const e = Error(body.error || "Relay unavailable.");
    if (res.status === 409 && body.code === "stale-card") e.name = "StaleCard";
    throw e;
  }
  return body;
}
/** Makes sure the relay knows this identity; a newer card already registered is fine here. */
const ensureRegistered = (i: Identity) =>
  registerCard(i).catch((e: Error) => {
    if (e.name !== "StaleCard") throw e;
  });
/** `pending`: shown the moment it was sent, before the relay confirmed it. */
type Message = { envelope: Envelope; content: Content; pending?: boolean };
type Panel = "identity" | "contact" | "security" | "new" | null;
const short = (s: string) => s.slice(0, 8) + "…" + s.slice(-6);
function download(data: BlobPart, name: string, type = "application/json") {
  const u = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}
const Logo = Brand;
function Avatar({
  name,
  id,
  saved = false,
  photo,
}: {
  name: string;
  id: string;
  saved?: boolean;
  photo?: string;
}) {
  return (
    <span className={"avatar color-" + (parseInt(id.slice(0, 2), 16) % 5)}>
      {saved ? (
        <Bookmark size={22} />
      ) : photo ? (
        <img src={photo} alt="" />
      ) : (
        name.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}
function Modal({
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
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
function Security() {
  return (
    <div className="security-copy">
      <div className="security-icon">
        <ShieldCheck size={34} />
      </div>
      <h3>
        Private content.
        <br />
        Clear boundaries.
      </h3>
      <p>
        Quanto encrypts direct messages, group messages and private channel
        posts on your device. Public channel posts are readable by anyone on
        Quanto. This experimental release uses ML-KEM-768, ML-DSA-65 and
        AES-256-GCM.
      </p>
      <dl>
        <dt>What the relay stores</dt>
        <dd>
          Encrypted messages, password-encrypted account backups, login
          verifiers, public identity keys, contact permissions, sender and
          recipient IDs, timestamps and message sizes. It can observe
          connections and IP addresses.
        </dd>
        <dt>What stays on your device</dt>
        <dd>
          Your password decrypts your private keys and contacts on your device.
          The relay stores their encrypted backup. Staying logged in saves a
          non-extractable decryption key in this browser; anyone with access to
          this browser can open your account until you log out. Messages are
          decrypted in memory.
        </dd>
        <dt>Verify the person</dt>
        <dd>
          Compare your contact’s full fingerprint using another trusted channel.
          A signed name or Ethereum wallet link alone does not establish
          someone’s real identity.
        </dd>
        <dt>Ethereum</dt>
        <dd>
          Wallet links are optional off-chain signatures. There is no gas fee or
          on-chain registration in this build. Wallets do not control your
          messaging keys or recover them.
        </dd>
        <dt>Groups and calls</dt>
        <dd>
          Groups have a signed, fixed invitation list of up to eight people.
          Messages are encrypted separately for each joined member; the relay
          sees group names and membership. Voice and video calls use standard
          WebRTC encryption, not post-quantum media encryption, with an
          authenticated relay. Both people must keep Quanto open and unlocked.
          Calls are not recorded.
        </dd>
        <dt>Current limitations</dt>
        <dd>
          No forward secrecy, post-compromise recovery, multi-device key
          rotation or independent security audit. A stolen identity key can
          expose stored conversations. This build is not ready for sensitive or
          mainnet production use.
        </dd>
        <dt>Backups and passwords</dt>
        <dd>
          Keep an encrypted backup and a strong password. There is no password
          reset. Logging out removes saved sign-in from this browser and clears
          the app view; JavaScript cannot guarantee complete memory erasure.
        </dd>
      </dl>
    </div>
  );
}
/** True while the chat list and the open chat sit side by side (wider than the phone layout in style.css). */
function useWide() {
  const query = "(min-width: 621px)";
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const update = () => setWide(m.matches);
    m.addEventListener("change", update);
    update();
    return () => m.removeEventListener("change", update);
  }, []);
  return wide;
}
export default function App() {
  const [showGroups, setShowGroups] = useState(false);
  const wide = useWide();
  // Wide screens: Groups and Channels render their own list into this sidebar element.
  const [sideSlot, setSideSlot] = useState<HTMLDivElement | null>(null);
  const [showTelegram, setShowTelegram] = useState(false);
  const [forwarding, setForwarding] = useState<Content | null>(null);
  const [showChannels, setShowChannels] = useState(false);
  const [channelLink, setChannelLink] = useState(
    () => new URLSearchParams(location.hash.slice(1)).get("channel") || "",
  );
  const [loginMode, setLoginMode] = useState(true);
  const [username, setUsername] = useState(
    () => localStorage.getItem("quanto.username") || "",
  );
  const [legacyMode, setLegacyMode] = useState(false);
  const [migration, setMigration] = useState<Unlocked | null>(null);
  const [remember, setRemember] = useState(true);
  const [resuming, setResuming] = useState(true);
  const cloud = useRef<{ id: string; version: number } | null>(null);
  const calls = useRef<CallHandle>(null);
  const [pendingContact, setPendingContact] = useState(() => {
    const id = new URLSearchParams(location.hash.slice(1)).get("contact");
    return id && /^[a-f0-9]{64}$/.test(id) ? id : "";
  });

  const [vault, setVault] = useState<Vault | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE) || "null");
    } catch {
      return null;
    }
  });
  const [showLanding, setShowLanding] = useState(
    () =>
      // The iPhone app opens straight to sign-in; the marketing page is for the website.
      !NATIVE_APP &&
      (new URLSearchParams(location.search).has("home") ||
      (!vault &&
        !pendingContact &&
        !channelLink &&
        !new URLSearchParams(location.search).has("app"))),
  );
  function openEntry(mode: "create" | "login") {
    setLoginMode(mode === "login");
    setLegacyMode(false);
    setMigration(null);
    setError("");
    setShowLanding(false);
    const url = new URL(location.href);
    url.searchParams.delete("home");
    url.searchParams.set("app", "1");
    history.replaceState(null, "", url);
    window.scrollTo(0, 0);
  }
  function openLanding() {
    setShowLanding(true);
    const url = new URL(location.href);
    url.searchParams.delete("app");
    url.searchParams.set("home", "1");
    history.replaceState(null, "", url);
    window.scrollTo(0, 0);
  }
  const [u, setU] = useState<Unlocked | null>(null),
    [name, setName] = useState(""),
    [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [toast, setToast] = useState(""),
    [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState<string | null>(null),
    [messages, setMessages] = useState<Message[]>([]),
    [query, setQuery] = useState(""),
    [draft, setDraft] = useState("");
  const [attachment, setAttachment] = useState<Content["file"]>(),
    [online, setOnline] = useState(false),
    [syncError, setSyncError] = useState(""),
    [details, setDetails] = useState(false),
    [mobileChat, setMobileChat] = useState(false);
  const [cardText, setCardText] = useState(""),
    [candidate, setCandidate] = useState<Card | null>(null),
    [verified, setVerified] = useState(false);
  const [blockedIds, setBlockedIds] = useState<string[] | null>(null);
  const [sending, setSending] = useState(false),
    [chatSearch, setChatSearch] = useState(false),
    [chatQuery, setChatQuery] = useState(""),
    [ignored, setIgnored] = useState(0),
    [hidden, setHidden] = useState(0);
  const [replyTo, setReplyTo] = useState<View | null>(null),
    [editing, setEditing] = useState<View | null>(null),
    [ttl, setTtl] = useState(0),
    [silent, setSilent] = useState(false),
    [pollOpen, setPollOpen] = useState(false),
    [payOpen, setPayOpen] = useState<null | { initial?: Pay }>(null),
    [scheduleOpen, setScheduleOpen] = useState(false),
    [scheduled, setScheduled] = useState<
      { id: string; at: number; to: string | null; text: string }[]
    >([]),
    [typingFrom, setTypingFrom] = useState<Record<string, number>>({}),
    [presence, setPresence] = useState<
      Record<string, { seen: number | null; online: boolean }>
    >({}),
    [hideSeen, setHideSeen] = useState(false),
    [dmClosed, setDmClosed] = useState<boolean | null>(null),
    [historyReady, setHistoryReady] = useState(false),
    [synced, setSynced] = useState(false),
    [readAt, setReadAt] = useState<Record<string, number>>({}),
    [roomLatest, setRoomLatest] = useState<Record<string, number>>({}),
    [sound, setSound] = useState(soundOn),
    [pageVisible, setPageVisible] = useState(
      () => document.visibilityState === "visible",
    ),
    [tick, setTick] = useState(0),
    [videoNote, setVideoNote] = useState(false);
  const lastTyping = useRef(0);
  const triedStrangers = useRef(new Set<string>());
  const contactsRef = useRef<Contact[]>([]),
    uRef = useRef<Unlocked | null>(null),
    rawMail = useRef<Raw[]>([]),
    historyCursor = useRef(0),
    pollAbort = useRef<AbortController | null>(null),
    /** Deleted chats: contact id → messages at or before this time stay hidden. */
    clearedRef = useRef<Record<string, number>>({});
  const [deleting, setDeleting] = useState<Contact | null>(null);
  const [pw, setPw] = useState({ old: "", next: "", confirm: "" }),
    [pwBusy, setPwBusy] = useState(false);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null),
    root = useRef<HTMLDivElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    restoreInput = useRef<HTMLInputElement>(null),
    cardInput = useRef<HTMLInputElement>(null);
  const epoch = useRef(0),
    syncNow = useRef<() => void>(() => {}),
    sendCache = useRef<{ key: string; envelope: Envelope } | null>(null);
  const identity = u?.profile.identity,
    contact = u?.profile.contacts.find((c) => c.card.id === selected),
    saved = selected === identity?.card.id;
  usePushSession(identity);
  usePasteAnywhere(
    !!contact &&
      !showGroups &&
      !showChannels &&
      !showTelegram &&
      !panel &&
      !details,
    (f) => void attach(f),
  );
  const chat = messages.filter(
    (m) =>
      (m.envelope.from === selected || m.envelope.to === selected) &&
      (selected !== identity?.card.id ||
        (m.envelope.from === selected && m.envelope.to === selected)),
  );
  const folded = useMemo(
    () => fold(chat, identity?.card.id || "", Date.now()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messages, selected, identity?.card.id, tick],
  );
  const visible = folded.items.filter(
    (v) =>
      !chatQuery ||
      (
        v.text +
        " " +
        (v.m.content.file?.name || "") +
        " " +
        (v.m.content.poll?.q || "")
      )
        .toLowerCase()
        .includes(chatQuery.toLowerCase()),
  );
  // Disappearing messages are erased from memory and this device's history copy, not just hidden.
  useEffect(() => {
    const t = setInterval(() => setMessages((old) => pruneGone(old)), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (tick) setMessages((old) => pruneGone(old));
  }, [tick]);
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
    setTtl(selected ? chatPref(selected).ttl || 0 : 0);
  }, [selected]);
  const typingHere =
    !!selected && (typingFrom[selected] || 0) > Date.now() && selected !== identity?.card.id;
  async function loadScheduled() {
    const me = u?.profile.identity;
    if (!me) return;
    try {
      const r = await api(me, "scheduled", {});
      const out: { id: string; at: number; to: string | null; text: string }[] = [];
      for (const it of r.items || []) {
        if (it.kind !== "dm") continue;
        try {
          const c = await decryptMessage(me, me.card, it.envelope);
          out.push({ id: it.id, at: it.at, to: it.to, text: excerpt(c) });
        } catch {}
      }
      setScheduled(out);
    } catch {}
  }
  useEffect(() => {
    if (!u) return;
    void loadScheduled();
    const t = setInterval(() => void loadScheduled(), 60000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [u?.profile.identity.card.id]);
  useEffect(() => {
    const me = u?.profile.identity;
    if (!me) return;
    let stop = false;
    const ids = u.profile.contacts
      .map((c) => c.card.id)
      .filter((id) => id !== me.card.id)
      .slice(0, 200);
    const run = async () => {
      if (!ids.length) return;
      try {
        const r = await api(me, "presence", { ids });
        if (!stop) {
          setPresence(r.presence || {});
          setHideSeen(!!r.hidden);
        }
      } catch {}
    };
    void run();
    const t = setInterval(run, 30000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [u?.profile.identity.card.id, u?.profile.contacts]);
  const myId = identity?.card.id;
  uRef.current = u;
  contactsRef.current = u?.profile.contacts || [];
  /** A message stays hidden if its chat was deleted after it was sent. */
  const keepMsg = (m: { envelope: Envelope }, me: string) => {
    const peer = m.envelope.from === me ? m.envelope.to : m.envelope.from;
    const at = Math.max(
      contactsRef.current.find((c) => c.card.id === peer)?.cleared ?? 0,
      clearedRef.current[peer] ?? 0,
    );
    return m.envelope.time > at;
  };
  const messageScroll = useRef<HTMLDivElement>(null);
  const readIds = useReadReceipts(
    identity,
    u?.profile.contacts || [],
    selected,
    messages,
    messageScroll,
  );
  useFileSession(identity);
  const files = useFileAttach(identity, setAttachment, setError);
  // The fingerprint checkbox is shared; never carry a tick over to another person.
  useEffect(() => setVerified(false), [candidate, selected]);
  useEffect(() => {
    const incoming = () => {
      const channel = new URLSearchParams(location.hash.slice(1)).get(
        "channel",
      );
      if (channel && /^[a-f0-9-]{36}$/.test(channel)) {
        setShowLanding(false);
        setChannelLink(channel);
        setShowChannels(true);
        setShowGroups(false);
        setMobileChat(true);
      }
      const id = new URLSearchParams(location.hash.slice(1)).get("contact");
      if (id && /^[a-f0-9]{64}$/.test(id)) {
        setShowLanding(false);
        setPendingContact(id);
      }
    };
    window.addEventListener("hashchange", incoming);
    return () => window.removeEventListener("hashchange", incoming);
  }, []);
  useEffect(() => {
    if (!u || !pendingContact) return;
    setPanel("new");
    setCardText(siteOrigin() + "/#contact=" + pendingContact);
    setCandidate(null);
    setPendingContact("");
    history.replaceState(null, "", location.pathname + location.search);
    void inspectCard(siteOrigin() + "/#contact=" + pendingContact);
  }, [!!u, pendingContact]);
  useEffect(() => {
    if (u && channelLink) {
      setShowChannels(true);
      setShowGroups(false);
      setMobileChat(true);
      history.replaceState(null, "", location.pathname + location.search);
    }
  }, [!!u, channelLink]);
  async function shareContact() {
    if (!identity) return;
    const url = siteOrigin() + "/#contact=" + identity.card.id;
    try {
      if (navigator.share)
        await navigator.share({
          title: "Add " + identity.card.name + " on Quanto",
          url,
        });
      else await copy(url);
    } catch (e) {
      if ((e as Error).name !== "AbortError") await copy(url);
    }
  }
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === STORAGE || e.key === "quanto.loggedout") {
        location.reload();
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  // Chat opened: jump to the end. New message while reading the end (or one you sent):
  // glide to it. Reading older history: stay put.
  const lastScrollChat = useRef<string | null>(null);
  useEffect(() => {
    const box = messageScroll.current;
    const end = bottom.current;
    if (!end) return;
    const opened = lastScrollChat.current !== selected;
    lastScrollChat.current = selected;
    if (!box || opened) {
      const divider = box?.querySelector<HTMLElement>(".unread-divider");
      if (divider) divider.scrollIntoView({ block: "start", behavior: "instant" });
      else end.scrollIntoView({ block: "end", behavior: "instant" });
      return;
    }
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 260;
    if (!near && !(messages[messages.length - 1]?.envelope.from === myId)) return;
    box.scrollTo({
      top: box.scrollHeight,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [messages.length, selected]);
  // Messages newer than the moment this chat was opened get the entrance animation.
  const openedAt = useMemo(() => Date.now(), [selected]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // ---- Unread counts (kept on this device): last-read time per chat.
  const readKey = "quanto.read." + (myId || "");
  useEffect(() => {
    if (!myId) return;
    try {
      const saved = localStorage.getItem(readKey);
      // First run: everything already received counts as read.
      setReadAt(saved ? JSON.parse(saved) : { "*": Date.now() });
    } catch {
      setReadAt({ "*": Date.now() });
    }
  }, [myId]);
  const readTime = (chat: string) => readAt[chat] ?? readAt["*"] ?? 0;
  const unread = useMemo(() => {
    const n: Record<string, number> = {};
    for (const m of messages) {
      const from = m.envelope.from;
      if (from === myId || m.envelope.to !== myId || isControl(m.content))
        continue;
      if (m.envelope.time > readTime(from)) n[from] = (n[from] || 0) + 1;
    }
    return n;
  }, [messages, readAt, myId]);
  const totalUnread = Object.values(unread).reduce((a, b) => a + b, 0);
  // ---- Telegram (lazy): reconnect a saved login after unlock; groups/channels close it.
  const tg = useTgSummary();
  useEffect(() => {
    if (u?.key && myId) void bootTelegram(u.key, myId).catch(() => {});
  }, [u?.key, myId]);
  useEffect(() => {
    if (showGroups || showChannels) setShowTelegram(false);
  }, [showGroups, showChannels]);
  // ---- Chat list: pinned chats first (in the order you set), then the latest activity.
  const latestBy = useMemo(() => {
    const last: Record<string, (typeof messages)[number]> = {};
    for (const m of messages) {
      if (isControl(m.content)) continue;
      last[m.envelope.from === myId ? m.envelope.to : m.envelope.from] = m;
    }
    return last;
  }, [messages, myId]);
  const dmPins = usePins("quanto.pins." + (myId || ""));
  const knownChat = (id: string) =>
    !!u?.profile.contacts.some((c) => c.card.id === id);
  const shownPins = dmPins.pins.filter(knownChat);
  const rows = useChatRows(shownPins, dmPins.save);
  const menuId = rows.menu?.id || "";
  function orderChats(list: Contact[]) {
    const rank = new Map(rows.order.map((id, i) => [id, i]));
    const t = (c: Contact) => latestBy[c.card.id]?.envelope.time ?? 0;
    return list
      .map((c, i) => ({ c, i }))
      .sort((a, b) => {
        const pa = rank.get(a.c.card.id),
          pb = rank.get(b.c.card.id);
        if (pa !== undefined || pb !== undefined)
          return (pa ?? 1e9) - (pb ?? 1e9);
        return t(b.c) - t(a.c) || a.i - b.i;
      })
      .map((x) => x.c);
  }
  function markChatRead(id: string) {
    let last = Date.now();
    for (const m of messages)
      if (m.envelope.from === id) last = Math.max(last, m.envelope.time);
    setReadAt((old) => {
      const next = { ...old, [id]: last };
      try {
        localStorage.setItem(readKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }
  // Chat list width (drag the divider; double-click it to reset), kept on this device.
  const [listWidth, setListWidth] = useState<number | null>(() => {
    const w = Number(localStorage.getItem("quanto.listw"));
    return w >= 260 && w <= 640 ? w : null;
  });
  useEffect(() => {
    try {
      if (listWidth) localStorage.setItem("quanto.listw", String(listWidth));
      else localStorage.removeItem("quanto.listw");
    } catch {}
  }, [listWidth]);
  const roomRead = useRoomRead(myId || "");
  useEffect(() => {
    if (myId && synced) initRoomRead(myId, roomLatest);
  }, [myId, synced, roomLatest]);
  const groupsUnread = Object.keys(roomLatest).some((r) =>
    roomUnread(roomRead, roomLatest, r),
  );
  // Where "New messages" starts in the chat just opened (fixed while it stays open).
  const unreadFrom = useMemo(() => {
    if (!selected || selected === myId) return null;
    const since = readTime(selected);
    return (
      messages.find(
        (m) =>
          m.envelope.from === selected &&
          m.envelope.time > since &&
          !isControl(m.content),
      )?.envelope.id ?? null
    );
  }, [selected, historyReady]);
  useEffect(() => {
    const seen = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", seen);
    const unlock = () => unlockAudio();
    document.addEventListener("pointerdown", unlock);
    document.addEventListener("keydown", unlock);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      document.removeEventListener("pointerdown", unlock);
      document.removeEventListener("keydown", unlock);
    };
  }, []);
  // Reading a chat (open and on screen) marks it read.
  useEffect(() => {
    if (
      !myId ||
      !selected ||
      !pageVisible ||
      showGroups ||
      showChannels ||
      showTelegram
    )
      return;
    if (!mobileChat && matchMedia("(max-width: 760px)").matches) return;
    let last = 0;
    for (const m of messages)
      if (m.envelope.from === selected && m.envelope.to === myId)
        last = Math.max(last, m.envelope.time);
    if (last <= readTime(selected)) return;
    setReadAt((old) => {
      const next = { ...old, [selected]: last };
      try {
        localStorage.setItem(readKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [
    selected,
    messages,
    pageVisible,
    mobileChat,
    showGroups,
    showChannels,
    showTelegram,
  ]);
  useEffect(() => {
    const base = "Quanto";
    document.title = totalUnread ? `(${totalUnread}) ${base}` : base;
  }, [totalUnread]);
  /** Locks the app. `wipe` (the Log out buttons, not the idle lock) also removes this
   * account's traces from the device: read markers, pins, chat settings, payment details,
   * the history copy and the Telegram login. The encrypted vault, the device login token and
   * the replay/rollback guards stay. */
  function lock(wipe = false) {
    const owner = myId;
    void stopTelegram().then(() =>
      wipe && owner ? clearTgSession(owner).catch(() => {}) : undefined,
    );
    if (wipe) {
      try {
        for (const k of Object.keys(localStorage))
          if (
            /^quanto\.(read|roomread|pins|gpins|chat|payout|payv|sigcursor)\./.test(k)
          )
            localStorage.removeItem(k);
      } catch {}
      void clearHistory();
    }
    void sessionKey(null)
      .then(() => localStorage.setItem("quanto.loggedout", String(Date.now())))
      .catch(() =>
        setError(
          "Could not clear saved sign-in. Clear this site’s browser data on a shared device.",
        ),
      );
    cloud.current = null;
    // Forget which account used this browser. Per-device login tokens are kept.
    localStorage.removeItem("quanto.username");
    setUsername("");
    setPw({ old: "", next: "", confirm: "" });
    setPwBusy(false);
    setLoginMode(true);
    setLegacyMode(false);
    setMigration(null);
    setForwarding(null);
    setShowChannels(false);
    setShowGroups(false);
    setShowTelegram(false);
    epoch.current++;
    setU(null);
    setMessages([]);
    setDraft("");
    setAttachment(undefined);
    setPassword("");
    setConfirm("");
    setPanel(null);
    setError("");
    setOnline(false);
    setBlockedIds(null);
    sendCache.current = null;
    setBusy(false);
    setSending(false);
  }
  // Without "stay logged in", lock after 10 minutes without input (an active call counts).
  useEffect(() => {
    if (!u || remember) return;
    let last = Date.now();
    const touch = () => {
      last = Date.now();
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
    events.forEach((e) =>
      window.addEventListener(e, touch, { capture: true, passive: true }),
    );
    const t = setInterval(() => {
      if (calls.current?.active()) touch();
      else if (Date.now() - last >= IDLE_LOCK) {
        lock();
        setError("Logged out after 10 minutes of inactivity.");
      }
    }, 15000);
    return () => {
      clearInterval(t);
      events.forEach((e) =>
        window.removeEventListener(e, touch, { capture: true }),
      );
    };
  }, [!!u, remember]);
  useEffect(() => {
    let cancelled = false;
    const session = epoch.current;
    let rollback = "";
    void (async () => {
      try {
        const key = await sessionKey();
        if (!key || !vault) return;
        let next = await unlockVaultWithKey(vault, key);
        const remote = await api(next.profile.identity, "account-load", {});
        next = await unlockVaultWithKey(remote.vault, key);
        try {
          checkRev(next.profile);
        } catch (e) {
          rollback = (e as Error).message;
          throw e;
        }
        noteRev(next.profile);
        if (cancelled || session !== epoch.current) return;
        cloud.current = {
          id: next.profile.identity.card.id,
          version: remote.version,
        };
        localStorage.setItem(STORAGE, JSON.stringify(remote.vault));
        localStorage.setItem("quanto.username", remote.username);
        setUsername(remote.username);
        setVault(remote.vault);
        setU(next);
        if (!new URLSearchParams(location.search).has("home"))
          setShowLanding(false);
        setSelected(next.profile.identity.card.id);
      } catch {
        if (!cancelled)
          setError(
            rollback || "Could not restore your session. Log in to continue.",
          );
      } finally {
        if (!cancelled) setResuming(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!u) return;
    const session = epoch.current;
    let stopped = false,
      working = false,
      again = false,
      cursor = 0,
      registered = false,
      reloaded = false,
      allowedKey = "",
      seenContacts: Contact[] | null = null,
      waitNext = false,
      t: ReturnType<typeof setTimeout>;
    const owner = u.profile.identity.card.id,
      startedAt = Date.now();
    setMessages([]);
    setIgnored(0);
    setHidden(0);
    setHistoryReady(false);
    setSynced(false);
    rawMail.current = [];
    historyCursor.current = 0;
    clearedRef.current = {};
    // Show this device's encrypted copy of the history at once; then fetch only what's new.
    const restored = loadHistory(u.key, owner, "dm")
      .then((h) => {
        if (!h || stopped || session !== epoch.current) return;
        cursor = h.cursor;
        historyCursor.current = h.cursor;
        rawMail.current = h.raw;
        setMessages(pruneGone(h.items.filter((m) => keepMsg(m, owner))));
      })
      .catch(() => {})
      .finally(() => {
        if (!stopped) setHistoryReady(true);
      });
    // The relay holds a newer signed profile (changed on another device): reload the
    // account instead of overwriting it with this browser's older card.
    const reloadAccount = async (stale: Error) => {
      const account = cloud.current;
      if (reloaded || account?.id !== u.profile.identity.card.id) throw stale;
      reloaded = true;
      const remote = await api(u.profile.identity, "account-load", {});
      let next: Unlocked;
      try {
        next = await unlockVaultWithKey(remote.vault, u.key);
      } catch {
        throw Error(
          "Your account changed on another device. Log out and log in again.",
        );
      }
      checkRev(next.profile);
      if (stopped || session !== epoch.current) return;
      if (
        next.profile.identity.card.id !== u.profile.identity.card.id ||
        next.profile.identity.card.proof === u.profile.identity.card.proof
      )
        throw stale;
      noteRev(next.profile);
      account.version = remote.version;
      localStorage.setItem(STORAGE, JSON.stringify(remote.vault));
      setVault(remote.vault);
      setU(next);
    };
    const sync = async () => {
      if (stopped) return;
      // Asked to sync while one is running (e.g. right after sending): run again at once.
      if (working) {
        again = true;
        return;
      }
      clearTimeout(t);
      working = true;
      let delay = 150;
      let aborted = false;
      try {
        await restored;
        if (!registered) {
          try {
            await registerCard(u.profile.identity);
          } catch (e) {
            if ((e as Error).name !== "StaleCard") throw e;
            await reloadAccount(e as Error);
            return;
          }
          if (stopped || session !== epoch.current) return;
          registered = true;
        }
        // Keep the relay's allow list in step with accepted contacts (not requests).
        const contacts = contactsRef.current;
        const accepted = contacts.filter((c) => !c.request).map((c) => c.card.id);
        if (accepted.join(",") !== allowedKey) {
          await api(u.profile.identity, "allow", { senders: accepted });
          allowedKey = accepted.join(",");
        }
        // Mail from people who were unknown earlier may be readable now.
        const retry: Raw[] = [];
        if (contacts !== seenContacts) {
          seenContacts = contacts;
          retry.push(...rawMail.current);
          rawMail.current = [];
        }
        // Held mail is decoded right after this request, so it should not wait on the relay.
        const wait = waitNext && !retry.length;
        const poll = new AbortController();
        pollAbort.current = wait ? poll : null;
        let result: {
          blocked?: string[];
          messages: { seq: number; envelope: Envelope }[];
          rooms?: { room: string; latest: number }[];
        };
        try {
          result = await api(
            u.profile.identity,
            "sync",
            { after: cursor, ...(wait ? { wait: 25000 } : {}) },
            { timeout: wait ? 40000 : 15000, signal: poll.signal },
          );
        } catch (e) {
          // Put held mail back so it is tried again on the next pass.
          if (retry.length) {
            rawMail.current = [...retry, ...rawMail.current];
            seenContacts = null;
          }
          if (poll.signal.aborted) {
            aborted = true;
            delay = 0;
            return;
          }
          throw e;
        } finally {
          pollAbort.current = null;
        }
        if (
          !stopped &&
          session === epoch.current &&
          Array.isArray(result.blocked)
        )
          setBlockedIds(result.blocked);
        const typingNow = (result as { typing?: string[] }).typing;
        if (!stopped && session === epoch.current && Array.isArray(typingNow))
          setTypingFrom((old) => {
            const now = Date.now();
            if (!typingNow.length && !Object.keys(old).length) return old;
            const next: Record<string, number> = {};
            for (const [k, v] of Object.entries(old)) if (v > now) next[k] = v;
            for (const id of typingNow) next[id] = now + 6000;
            return next;
          });
        const decoded: Message[] = [];
        const strangers = new Set<string>();
        let unknown = 0,
          bad = 0;
        // One bad item must not stall sync: hide it, count it and move past it.
        for (const item of [...retry, ...result.messages]) {
          if (Number.isSafeInteger(item?.seq))
            cursor = Math.max(cursor, item.seq);
          try {
            const envelope = item.envelope;
            const sender =
              envelope.from === u.profile.identity.card.id
                ? u.profile.identity.card
                : contacts.find((c) => c.card.id === envelope.from)?.card;
            if (!sender) {
              unknown++;
              if (rawMail.current.length < 300) rawMail.current.push(item);
              if (/^[a-f0-9]{64}$/.test(String(envelope.from)))
                strangers.add(envelope.from);
              continue;
            }
            const content = await decryptMessage(
              u.profile.identity,
              sender,
              envelope,
            );
            // Group, channel and call-signal payloads never belong in a direct chat.
            if (
              content.group ||
              content.channel ||
              isCallSignalText(content.text)
            )
              throw Error("Out-of-context message.");
            decoded.push({ envelope, content });
          } catch {
            bad++;
          }
        }
        if (stopped || session !== epoch.current) return;
        // "Delete chat for both", from either side (or from my other device):
        // everything up to that point disappears here too.
        const clears: Record<string, number> = {};
        for (const m of decoded)
          if (m.content.clear) {
            const peer =
              m.envelope.from === owner ? m.envelope.to : m.envelope.from;
            const when = Math.min(m.envelope.time, Date.now());
            if (when > (clears[peer] ?? 0)) clears[peer] = when;
          }
        if (Object.keys(clears).length)
          void applyCleared(clears).catch(() => {});
        const shown = decoded.filter((m) => keepMsg(m, owner));
        const at = cursor;
        setMessages((old) => {
          historyCursor.current = at;
          if (!shown.length) return old;
          const ids = new Set(old.map((m) => m.envelope.id));
          const got = new Map(shown.map((m) => [m.envelope.id, m]));
          return pruneGone([
            ...old.map((m) => (m.pending && got.get(m.envelope.id)) || m),
            ...shown.filter((m) => !ids.has(m.envelope.id)),
          ]);
        });
        setIgnored(rawMail.current.length);
        if (Array.isArray(result.rooms))
          setRoomLatest((old) => {
            const next: Record<string, number> = {};
            for (const r of result.rooms!)
              if (typeof r?.room === "string" && Number.isSafeInteger(r.latest))
                next[r.room] = r.latest;
            const grew = Object.keys(next).some((k) => next[k] > (old[k] ?? 0));
            if (grew && Object.keys(old).length) chime(true);
            return JSON.stringify(old) === JSON.stringify(next) ? old : next;
          });
        // A sound for new messages from others (not the history loaded at start).
        const arrived = shown.filter(
          (m) =>
            m.envelope.from !== owner &&
            m.envelope.time > startedAt &&
            !isControl(m.content),
        );
        if (arrived.length)
          chime(arrived.some((m) => m.envelope.from !== selectedRef.current));
        // Someone who isn't a contact messaged us: fetch their public card and show the
        // chat as a message request. The held mail is decrypted on the next pass.
        const blockedNow = new Set(
          Array.isArray(result.blocked) ? result.blocked : [],
        );
        const fresh = [...strangers].filter(
          (id) => !blockedNow.has(id) && !triedStrangers.current.has(id),
        );
        const room = Math.min(
          30 - contactsRef.current.filter((c) => c.request).length,
          100 - contactsRef.current.length,
        );
        if (fresh.length && room > 0) {
          const added: Contact[] = [];
          for (const id of fresh.slice(0, room)) {
            triedStrangers.current.add(id);
            try {
              const r = await api(u.profile.identity, "contact", { id });
              const card = await validateCard(r.card);
              if (card.id === id)
                added.push({ card, verified: false, request: true });
            } catch {}
          }
          const latest = uRef.current;
          if (
            added.length &&
            latest &&
            !stopped &&
            session === epoch.current
          ) {
            await persist({
              ...latest,
              profile: {
                ...latest.profile,
                contacts: [...latest.profile.contacts, ...added],
              },
            });
            again = true;
          }
        }
        if (bad) setHidden((old) => old + bad);
        setOnline(true);
        setSyncError("");
        setSynced(true);
        // Caught up: the next request waits on the relay until something arrives.
        waitNext = result.messages.length < 50;
        delay = waitNext ? 150 : 0;
      } catch (e) {
        if (!stopped && session === epoch.current) {
          setOnline(false);
          setSyncError((e as Error).message);
        }
        waitNext = false;
        delay = 6000;
      } finally {
        working = false;
        const next = again || aborted ? 0 : delay;
        again = false;
        if (!stopped) t = setTimeout(sync, next);
      }
    };
    syncNow.current = () => {
      // Cut a parked long-poll short so the new request goes out at once.
      if (pollAbort.current) {
        again = true;
        pollAbort.current.abort();
        return;
      }
      void sync();
    };
    void sync();
    return () => {
      stopped = true;
      clearTimeout(t);
      pollAbort.current?.abort();
    };
  }, [myId, u?.profile.identity.card.proof]);
  // Save this device's encrypted history copy shortly after it changes.
  useEffect(() => {
    if (!u || !historyReady) return;
    const key = u.key,
      owner = u.profile.identity.card.id;
    const t = setTimeout(() => {
      void saveHistory(key, owner, "dm", {
        cursor: historyCursor.current,
        items: messages,
        raw: rawMail.current,
      }).catch(() => {});
    }, 1200);
    return () => clearTimeout(t);
  }, [messages, historyReady]);
  // When contacts change (a request accepted, someone added), re-check held mail now.
  useEffect(() => {
    syncNow.current();
  }, [u?.profile.contacts]);
  function setDmPrivacy(closed: boolean) {
    if (!u) return;
    const before = dmClosed;
    setDmClosed(closed);
    api(u.profile.identity, "dm-privacy", { closed }).catch((x) => {
      setDmClosed(before);
      setError((x as Error).message);
    });
  }
  useEffect(() => {
    if (!u) return;
    let off = false;
    api(u.profile.identity, "dm-privacy", {})
      .then((r: { closed?: boolean }) => {
        if (!off) setDmClosed(r.closed === true);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [myId]);
  async function persist(update: Unlocked) {
    const session = epoch.current;
    // Every saved copy gets a higher encrypted revision so a relay cannot serve an old one.
    const next: Unlocked = {
      ...update,
      profile: { ...update.profile, rev: (update.profile.rev || 0) + 1 },
    };
    const packed = await packVault(next);
    if (session !== epoch.current)
      throw Error("Session locked. Unlock to continue.");
    if (cloud.current?.id === next.profile.identity.card.id) {
      const saved = await api(next.profile.identity, "account-save", {
        vault: packed,
        version: cloud.current.version,
      });
      if (session !== epoch.current)
        throw Error("Signed out. Log in to continue.");
      cloud.current.version = saved.version;
    }
    localStorage.setItem(STORAGE, JSON.stringify(packed));
    noteRev(next.profile);
    setVault(packed);
    setU(next);
  }
  async function updatePassword(e: FormEvent) {
    e.preventDefault();
    if (!u || !cloud.current || pwBusy) return;
    const session = epoch.current;
    setPwBusy(true);
    setError("");
    try {
      if (pw.next !== pw.confirm) throw Error("New passwords do not match.");
      const result = await changePassword(
        u,
        username,
        pw.old,
        pw.next,
        cloud.current.version,
      );
      if (session !== epoch.current || !cloud.current) return;
      cloud.current.version = result.version;
      const packed = await packVault(result.unlocked);
      if (session !== epoch.current) return;
      localStorage.setItem(STORAGE, JSON.stringify(packed));
      setVault(packed);
      setU(result.unlocked);
      setPw({ old: "", next: "", confirm: "" });
      if (remember) {
        try {
          await sessionKey(result.unlocked.key);
        } catch {
          setToast(
            "Password changed. This browser could not update its saved sign-in; log in again next time.",
          );
          return;
        }
      }
      setToast("Password changed. Other devices must log in again.");
    } catch (e) {
      if (session === epoch.current) setError((e as Error).message);
    } finally {
      if (session === epoch.current) setPwBusy(false);
    }
  }
  async function enter(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const session = epoch.current;
    try {
      await new Promise((r) => setTimeout(r, 30));
      let next: Unlocked;
      let handle = username;
      let version: number;
      if (legacyMode && !migration) {
        if (!vault) throw Error("Choose your old encrypted backup first.");
        next = await unlockVault(vault, password);
        await ensureRegistered(next.profile.identity);
        const status = await api(next.profile.identity, "account-status", {});
        if (!status.username) {
          setMigration(next);
          setUsername(next.profile.identity.card.handle || "");
          return;
        }
        const account = await loginAccount(status.username, password);
        next = account.unlocked;
        handle = account.username;
        version = account.version;
      } else if (loginMode && !migration) {
        const account = await loginAccount(username, password);
        next = account.unlocked;
        handle = account.username;
        version = account.version;
      } else {
        handle = normalizeUsername(username);
        if (!migration && password !== confirm)
          throw Error("Passwords do not match.");
        const identity = await updateProfile(
          migration?.profile.identity || createIdentity(name),
          {
            name: migration?.profile.identity.card.name || name,
            handle,
          },
        );
        next = migration
          ? {
              ...migration,
              profile: {
                ...migration.profile,
                identity,
                contacts: migration.profile.contacts.map((c) =>
                  c.card.id === identity.card.id
                    ? { ...c, card: identity.card }
                    : c,
                ),
              },
            }
          : await createVault(
              { identity, contacts: [{ card: identity.card, verified: true }] },
              password,
            );
        // Keep the generated identity available for a retry if enrollment fails.
        setMigration(next);
        const account = await enrollAccount(next, password);
        version = account.version;
      }
      cloud.current = { id: next.profile.identity.card.id, version };
      if (session !== epoch.current) return;
      await persist(next);
      localStorage.setItem("quanto.username", handle);
      setUsername(handle);
      try {
        await sessionKey(remember ? next.key : null);
      } catch {
        setToast("Logged in, but this browser could not save your sign-in.");
      }
      setMigration(null);
      setLegacyMode(false);
      setPassword("");
      setConfirm("");
      setSelected(next.profile.identity.card.id);
      setMobileChat(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function restore(file?: File) {
    if (!file) return;
    setError("");
    const previous = localStorage.getItem(STORAGE);
    if (previous) {
      if (
        !window.confirm(
          "Restoring replaces the identity on this browser. Download a backup of the current identity and continue?",
        )
      )
        return;
      download(previous, "quanto-previous-identity-backup.json");
    }
    try {
      if (file.size > 1500000) throw Error("Backup file is too large.");
      const v = JSON.parse(await file.text());
      if (
        v.v !== 1 ||
        v.iterations !== 600000 ||
        typeof v.cipher !== "string" ||
        typeof v.salt !== "string" ||
        typeof v.nonce !== "string"
      )
        throw Error("This is not a Quanto backup.");
      setVault(v);
      setLoginMode(true);
      setLegacyMode(true);
      setMigration(null);
      setPassword("");
      setConfirm("");
      setToast("Backup loaded. Enter your password to log in.");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setToast("Copied to clipboard.");
    } catch {
      setError("Clipboard unavailable. Download the contact card instead.");
    }
  }
  function choose(c: Contact) {
    setShowChannels(false);
    setShowGroups(false);
    setShowTelegram(false);
    setSelected(c.card.id);
    setMobileChat(true);
    setDraft("");
    setAttachment(undefined);
    setChatQuery("");
    setChatSearch(false);
    setVerified(false);
    sendCache.current = null;
  }
  async function inspectCard(value = cardText) {
    const session = epoch.current;
    setBusy(true);
    setError("");
    try {
      if (value.length > 25000) throw Error("Contact card is too large.");
      let raw: unknown;
      let expectedId: string | null = null,
        requestedHandle: string | null = null;
      if (
        value.trim().startsWith("https://") ||
        value.trim().startsWith("http://")
      ) {
        const url = new URL(value.trim());
        if (url.origin !== siteOrigin())
          throw Error("Use a contact link from this Quanto site.");
        expectedId = new URLSearchParams(url.hash.slice(1)).get("contact");
        if (!expectedId || !/^[a-f0-9]{64}$/.test(expectedId))
          throw Error("Invalid contact link.");
        if (!identity) throw Error("Unlock Quanto to open this contact.");
        await ensureRegistered(identity);
        raw = (await api(identity, "contact", { id: expectedId })).card;
      } else if (/^@[a-z][a-z0-9_]{3,23}$/i.test(value.trim())) {
        if (!identity) throw Error("Log in first.");
        await ensureRegistered(identity);
        requestedHandle = value.trim().slice(1).toLowerCase();
        raw = (await api(identity, "contact", { id: "@" + requestedHandle }))
          .card;
      } else raw = JSON.parse(value);
      const c = await validateCard(raw as Card);
      if (expectedId && c.id !== expectedId)
        throw Error("The contact does not match this link.");
      if (requestedHandle !== null && c.handle !== requestedHandle)
        throw Error(
          "The relay returned a card that does not belong to @" +
            requestedHandle +
            ". It was not opened.",
        );
      // A card that claims a username must be the identity that owns it on this relay.
      if (requestedHandle === null && c.handle) {
        if (!identity) throw Error("Log in first.");
        let owner: Card | undefined;
        try {
          owner = (await api(identity, "contact", { id: "@" + c.handle })).card;
        } catch (e) {
          throw Error(
            "Could not confirm that @" +
              c.handle +
              " belongs to this card: " +
              (e as Error).message,
          );
        }
        if (owner?.id !== c.id)
          throw Error(
            "This card claims @" +
              c.handle +
              ", but that username belongs to a different identity. It was not added.",
          );
      }
      if (c.id === identity?.card.id)
        throw Error(
          "This is your own identity. Use another person's link, or a separate identity on your test phone.",
        );
      if (session !== epoch.current) return;
      setCandidate(c);
      setVerified(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function addContact() {
    if (!u || !candidate) return;
    setBusy(true);
    setError("");
    try {
      const found = u.profile.contacts.find((c) => c.card.id === candidate.id);
      if (found) {
        await persist({
          ...u,
          profile: {
            ...u.profile,
            contacts: u.profile.contacts.map((c) =>
              c.card.id === candidate.id
                ? { card: candidate, verified: c.verified || verified }
                : c,
            ),
          },
        });
        choose({
          ...found,
          card: candidate,
          verified: found.verified || verified,
        });
        setPanel(null);
        setCandidate(null);
        setCardText("");
        setToast("Contact profile updated.");
        return;
      }
      if (u.profile.contacts.length >= 100)
        throw Error("Prototype contact limit reached.");
      const c = { card: candidate, verified };
      await persist({
        ...u,
        profile: { ...u.profile, contacts: [...u.profile.contacts, c] },
      });
      choose(c);
      setPanel(null);
      setCardText("");
      setCandidate(null);
      setToast("Contact added. You can message them now.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function acceptRequest() {
    if (!u || !contact?.request || busy) return;
    setBusy(true);
    setError("");
    try {
      await persist({
        ...u,
        profile: {
          ...u.profile,
          contacts: u.profile.contacts.map((c) =>
            c.card.id === contact.card.id
              ? { card: c.card, verified: c.verified }
              : c,
          ),
        },
      });
      setToast("Added to your contacts.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleBlock() {
    if (!u || !contact || saved || busy || blockedIds === null) return;
    const session = epoch.current;
    const blocked = !blockedIds.includes(contact.card.id);
    if (
      !window.confirm(
        blocked
          ? "Block this contact? New messages in either direction will be rejected. Existing history remains."
          : "Unblock this contact and allow messaging again?",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(u.profile.identity, "block", {
        sender: contact.card.id,
        blocked,
      });
      if (session !== epoch.current) return;
      setBlockedIds((old) =>
        blocked
          ? [...(old || []), contact.card.id]
          : (old || []).filter((id) => id !== contact.card.id),
      );
      setToast(
        blocked ? "Contact blocked on this relay." : "Contact unblocked.",
      );
    } catch (e) {
      if (session === epoch.current)
        setError(
          (e as Error).message +
            " The relay may have applied the change; retry to confirm.",
        );
    } finally {
      if (session === epoch.current) setBusy(false);
    }
  }
  async function markVerified() {
    if (!u || !contact) return;
    setBusy(true);
    try {
      await persist({
        ...u,
        profile: {
          ...u.profile,
          contacts: u.profile.contacts.map((c) =>
            c.card.id === contact.card.id ? { ...c, verified: true } : c,
          ),
        },
      });
      setToast("Fingerprint marked as verified.");
      setVerified(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function attach(file?: File) {
    // Up to 256 KB inline; larger files are encrypted once and uploaded (FileBubble.tsx).
    await files.attach(file);
  }
  /** Shows a just-sent message at once; the relay's copy replaces it on the next sync. */
  function showSent(envelope: Envelope, content: Content) {
    setMessages((old) =>
      old.some((m) => m.envelope.id === envelope.id)
        ? old
        : [...old, { envelope, content, pending: true }],
    );
  }
  function settleSent(id: string, ok: boolean) {
    setMessages((old) =>
      ok
        ? old.map((m) =>
            m.envelope.id === id && m.pending ? { ...m, pending: false } : m,
          )
        : old.filter((m) => !(m.envelope.id === id && m.pending)),
    );
  }
  /** Encrypts and sends one direct message; `at` schedules relay-held delivery. */
  async function sendDirect(content: Content, at?: number) {
    if (!u || !contact) throw Error("Choose a conversation first.");
    if (blockedIds === null || blockedIds.includes(contact.card.id))
      throw Error("This conversation is blocked.");
    const envelope = await encryptMessage(
      u.profile.identity,
      contact.card,
      content,
      at,
    );
    const expires = content.ttl
      ? envelope.time + content.ttl * 1000
      : undefined;
    if (at) {
      await api(u.profile.identity, "schedule", { envelope, at, expires });
      await loadScheduled();
      return;
    }
    showSent(envelope, content);
    try {
      await api(u.profile.identity, "send", {
        envelope,
        ...(expires ? { expires } : {}),
        ...(content.silent ? { silent: true } : {}),
      });
    } catch (e) {
      settleSent(envelope.id, false);
      throw e;
    }
    settleSent(envelope.id, true);
    syncNow.current();
  }
  function control(c: Omit<Content, "text">) {
    void sendDirect({ text: "", ...c }).catch((e) =>
      setError((e as Error).message),
    );
  }
  async function deleteForEveryone(v: View) {
    if (!u) return;
    try {
      await sendDirect({ text: "", del: { id: v.id } });
      await api(u.profile.identity, "unsend", { id: v.id }).catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    }
  }
  /** Hides chats up to the given times here at once, then in the synced vault. */
  async function applyCleared(map: Record<string, number>) {
    // Only what is newer than what this session already applied (my own delete notice
    // echoes back through sync and must not save the account a second time).
    const fresh: Record<string, number> = {};
    for (const [id, when] of Object.entries(map))
      if (when > (clearedRef.current[id] ?? 0))
        clearedRef.current[id] = fresh[id] = when;
    if (!Object.keys(fresh).length) return;
    const me = uRef.current?.profile.identity.card.id || "";
    setMessages((old) => {
      const next = old.filter((m) => keepMsg(m, me));
      return next.length === old.length ? old : next;
    });
    const latest = uRef.current;
    if (!latest) return;
    let changed = false;
    const contacts = latest.profile.contacts.map((c) => {
      const when = fresh[c.card.id];
      if (!when || when <= (c.cleared ?? 0)) return c;
      changed = true;
      return { ...c, cleared: when };
    });
    if (changed)
      await persist({ ...latest, profile: { ...latest.profile, contacts } });
  }
  /** Telegram-style "Delete chat": for me, or for both people. */
  async function deleteChat(c: Contact, both: boolean) {
    if (!u) return;
    const id = c.card.id;
    if (both) {
      await api(u.profile.identity, "clear-chat", { peer: id });
      // Tell their devices (and my other ones) to delete it too.
      if (!blockedIds?.includes(id))
        try {
          const envelope = await encryptMessage(u.profile.identity, c.card, {
            text: "",
            clear: true,
          });
          await api(u.profile.identity, "send", { envelope, silent: true });
        } catch {}
    }
    await applyCleared({ [id]: Date.now() });
    if (id === myId) return; // Saved Messages stays, just empty.
    if (dmPins.pins.includes(id)) dmPins.toggle(id);
    if (selected === id) {
      setSelected(null);
      setDetails(false);
      setMobileChat(false);
    }
  }
  function jumpTo(id: string) {
    const el = messageScroll.current?.querySelector(
      `[data-message-id="${CSS.escape(id)}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1400);
  }
  function composed(extra: Partial<Content> = {}): Content {
    return {
      text: draft.trim(),
      ...(attachment ? { file: attachment } : {}),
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
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (
      !u ||
      !contact ||
      blockedIds === null ||
      blockedIds.includes(contact.card.id) ||
      sending ||
      files.busy ||
      (!draft.trim() && !attachment)
    )
      return;
    const session = epoch.current;
    setSending(true);
    setError("");
    try {
      if (editing) {
        if (!draft.trim()) return;
        const was = { editing, draft };
        setEditing(null);
        setDraft("");
        setSending(false);
        try {
          await sendDirect({
            text: "",
            edit: { id: was.editing.id, text: was.draft.trim() },
          });
        } catch (e) {
          if (session === epoch.current) {
            setEditing((x) => x || was.editing);
            setDraft((d) => d || was.draft);
          }
          throw e;
        }
        return;
      }
      const content = composed();
      const key = hash({ to: contact.card.id, content });
      const cached = sendCache.current;
      const envelope =
        cached?.key === key && Date.now() - cached.envelope.time < RETRY_WINDOW
          ? cached.envelope
          : await encryptMessage(u.profile.identity, contact.card, content);
      if (session !== epoch.current) return;
      sendCache.current = { key, envelope };
      // Show it and clear the composer now; the relay confirms in the background.
      const was = { draft, attachment, replyTo };
      showSent(envelope, content);
      setDraft("");
      setAttachment(undefined);
      setReplyTo(null);
      setSending(false);
      try {
        await api(u.profile.identity, "send", {
          envelope,
          ...(content.ttl ? { expires: envelope.time + content.ttl * 1000 } : {}),
          ...(content.silent ? { silent: true } : {}),
        });
      } catch (e) {
        settleSent(envelope.id, false);
        if (session === epoch.current) {
          setDraft((d) => d || was.draft);
          setAttachment((a) => a || was.attachment);
          setReplyTo((r) => r || was.replyTo);
        }
        throw e;
      }
      settleSent(envelope.id, true);
      if (session !== epoch.current) return;
      if (sendCache.current?.envelope.id === envelope.id) sendCache.current = null;
      syncNow.current();
    } catch (e) {
      if (session === epoch.current) setError((e as Error).message);
    } finally {
      if (session === epoch.current) setSending(false);
    }
  }
  async function sendVoice(file: File, ms: number) {
    if (!u) return;
    try {
      const meta = { name: file.name, type: file.type };
      const ref =
        file.size <= 262144
          ? { ...meta, size: file.size, data: b64(new Uint8Array(await file.arrayBuffer())) }
          : await uploadFile(u.profile.identity, file, meta);
      if (ref.blob) rememberFile(cacheKey(ref.blob), file);
      await sendDirect(composed({ text: "", file: ref, voice: { ms: Math.round(ms) } }));
      setReplyTo(null);
    } catch (e) {
      setError(describeFileError(e));
    }
  }

  async function connectWallet() {
    if (!u) return;
    setBusy(true);
    setError("");
    const session = epoch.current;
    try {
      const eth = (
        window as unknown as {
          ethereum?: { request: (v: unknown) => Promise<any> };
        }
      ).ethereum;
      if (!eth)
        throw Error(
          "Open Quanto in a browser with an Ethereum wallet extension.",
        );
      const accounts = await eth.request({ method: "eth_requestAccounts" });
      const address = accounts[0];
      const signature = await eth.request({
        method: "personal_sign",
        params: [
          stringToHex(walletMessage(u.profile.identity.card.id)),
          address,
        ],
      });
      const linked = await linkWallet(u.profile.identity, {
        address,
        signature,
      });
      if (session !== epoch.current) return;
      await persist({
        ...u,
        profile: {
          ...u.profile,
          identity: linked,
          contacts: u.profile.contacts.map((c) =>
            c.card.id === linked.card.id ? { ...c, card: linked.card } : c,
          ),
        },
      });
      setToast("Ethereum wallet linked. Share your updated contact card.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const contactDetails = contact && (
    <>
      <Avatar
        name={contact.card.name}
        id={contact.card.id}
        photo={contact.card.avatar}
        saved={saved}
      />
      <h3>{saved ? "Saved Messages" : contact.card.name}</h3>
      <p className="muted">
        {saved ? "Your private notebook" : "Quanto contact"}
      </p>
      <div className={"verification " + (contact.verified ? "verified" : "")}>
        <ShieldCheck size={17} />
        {contact.verified ? "Fingerprint verified" : "Fingerprint not verified"}
      </div>
      {blockedIds?.includes(contact.card.id) && (
        <p role="status">
          This contact is blocked. Existing history is retained.
        </p>
      )}
      <label className="field-label">Identity fingerprint</label>
      <code className="fingerprint">{fingerprint(contact.card.id)}</code>
      {!saved && (
        <p className="small muted">
          Compare every group with your contact over another trusted channel
          before sending.
        </p>
      )}
      {!contact.verified && (
        <>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={verified}
              onChange={(e) => setVerified(e.target.checked)}
            />
            I compared the full fingerprint with this person.
          </label>
          <button
            className="primary"
            disabled={!verified || busy}
            onClick={markVerified}
          >
            Mark as verified
          </button>
        </>
      )}
      <div className="detail-row">
        <Wallet size={18} />
        <div>
          <strong>Ethereum wallet</strong>
          <span>
            {contact.card.wallet
              ? short(contact.card.wallet.address)
              : "Not linked"}
          </span>
        </div>
      </div>
      <div className="detail-row">
        <LockKeyhole size={18} />
        <div>
          <strong>Encrypted content</strong>
          <span>Messages and attachments</span>
        </div>
      </div>
      <p className="small muted">
        A wallet link proves a signature, not a person’s identity. Ethereum
        transactions remain public.
      </p>
      {!saved && (
        <button
          type="button"
          className="danger-row"
          disabled={busy || blockedIds === null}
          onClick={toggleBlock}
        >
          <Ban size={18} />
          {blockedIds?.includes(contact.card.id)
            ? "Unblock contact"
            : "Block contact"}
        </button>
      )}
      <button
        type="button"
        className="danger-row"
        onClick={() => setDeleting(contact)}
      >
        <Trash2 size={18} />
        {saved ? "Clear Saved Messages" : "Delete chat"}
      </button>
    </>
  );
  const sideList = wide && (showGroups || showChannels);
  return (
    <div ref={root} className={"app " + (!u ? "is-locked" : "is-unlocked")}>
      {!u ? (
        showLanding ? (
          <Suspense fallback={<div className="pane-loading" />}>
            <Landing
              onStart={openEntry}
              onSecurity={() => setPanel("security")}
            />
          </Suspense>
        ) : (
          <main className="onboarding">
            <section className="welcome-panel">
              <div className="al-auth-brand">
                <Logo />
                {!NATIVE_APP && (
                  <button className="al-auth-back" onClick={openLanding}>
                    Back to Quanto
                  </button>
                )}
              </div>
              <div className="welcome-copy entrance">
                <span className="welcome-tag">
                  <LockKeyhole size={16} />
                  Post-quantum messaging
                </span>
                <h1>
                  Your conversations
                  <br />
                  deserve a future.
                </h1>
                <p>
                  Post-quantum messaging.
                  <br />
                  Human connection.
                </p>
              </div>
              <div className="welcome-foot">
                <span>Quanto / early access</span>
                <button onClick={() => setPanel("security")}>
                  How privacy works <Info size={15} />
                </button>
              </div>
            </section>
            <section className="entry-panel">
              <div className="entry-top">
                <span>Make room for a private conversation.</span>
                <ShieldCheck size={19} />
              </div>
              <div className="entry-form entrance">
                <div className="entry-symbol">
                  <EclipseMark />
                </div>
                <h2>
                  {resuming
                    ? "Opening Quanto…"
                    : migration
                      ? "Keep your account. Add a login."
                      : legacyMode
                        ? "Open your existing identity."
                        : loginMode
                          ? "Welcome back."
                          : "Your space starts here."}
                </h2>
                <p className="muted">
                  {migration
                    ? "Choose your username. Your existing password, contacts and messages stay with you."
                    : legacyMode
                      ? "Use the password you chose before username login was available."
                      : loginMode
                        ? "Your username. Your password. Your conversations."
                        : "Create an account. No phone number or email needed."}
                </p>
                <form onSubmit={enter}>
                  {!loginMode && !migration && !legacyMode && (
                    <label>
                      Display name
                      <input
                        autoComplete="nickname"
                        maxLength={40}
                        placeholder="What should people call you?"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                        disabled={busy || resuming}
                      />
                    </label>
                  )}
                  {(!legacyMode || migration) && (
                    <label>
                      Username
                      <input
                        name="username"
                        autoComplete="username"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        maxLength={25}
                        placeholder="your_username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        required
                        disabled={busy || resuming}
                      />
                    </label>
                  )}
                  {!migration && (
                    <label>
                      Password
                      <input
                        name="password"
                        type="password"
                        autoComplete={
                          loginMode || legacyMode
                            ? "current-password"
                            : "new-password"
                        }
                        placeholder={
                          loginMode || legacyMode
                            ? "Enter your password"
                            : "At least 12 characters"
                        }
                        minLength={loginMode || legacyMode ? 1 : 12}
                        maxLength={1024}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        disabled={busy || resuming}
                      />
                    </label>
                  )}
                  {!loginMode && !migration && !legacyMode && (
                    <label>
                      Confirm password
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder="Enter it again"
                        value={confirm}
                        onChange={(e) => setConfirm(e.target.value)}
                        required
                        disabled={busy || resuming}
                      />
                    </label>
                  )}
                  <label className="remember-login">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                      disabled={busy || resuming}
                    />
                    Stay logged in on this device
                  </label>
                  {error && (
                    <div className="error" role="alert">
                      <AlertCircle size={18} />
                      {error}
                    </div>
                  )}
                  <button
                    className="primary full"
                    disabled={busy || resuming}
                    type="submit"
                  >
                    {busy
                      ? "Opening your account…"
                      : migration
                        ? "Enable username login"
                        : legacyMode
                          ? "Continue"
                          : loginMode
                            ? "Log in"
                            : "Create account"}
                    <LockKeyhole size={17} />
                  </button>
                </form>
                {!migration && (
                  <p className="small">
                    {loginMode
                      ? "New to Quanto? "
                      : "Already have an account? "}
                    <button
                      className="text-button"
                      disabled={busy || resuming}
                      onClick={() => {
                        setLoginMode(!loginMode);
                        setLegacyMode(false);
                        setPassword("");
                        setConfirm("");
                        setError("");
                      }}
                    >
                      {loginMode ? "Create an account" : "Log in"}
                    </button>
                  </p>
                )}
                <details className="legacy-login">
                  <summary>Have an account from before username login?</summary>
                  <p className="small muted">
                    Open your saved identity once to add a username. Keep your
                    existing messages and contacts.
                  </p>
                  {vault && (
                    <button
                      className="text-button"
                      disabled={busy || resuming}
                      onClick={() => {
                        setLegacyMode(true);
                        setLoginMode(true);
                        setMigration(null);
                        setError("");
                        setPassword("");
                      }}
                    >
                      Use identity saved on this device
                    </button>
                  )}
                  <button
                    className="text-button restore"
                    disabled={busy || resuming}
                    onClick={() => restoreInput.current?.click()}
                  >
                    <Upload size={16} /> Import an old encrypted backup
                  </button>
                </details>
                <input
                  ref={restoreInput}
                  type="file"
                  accept=".json,.quanto"
                  hidden
                  onChange={(e) => {
                    void restore(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <div className="entry-note">
                  <KeyRound size={18} />
                  <p>
                    Your keys are encrypted before they’re saved online. Stay
                    logged in only on a device you trust. There’s no password
                    reset yet.
                  </p>
                </div>
                <p className="prototype-note">
                  Experimental software. Not independently audited. Use test
                  conversations, not sensitive information.
                </p>
              </div>
              <div className="entry-bottom">
                <span>Private content. Clear boundaries.</span>
                <button onClick={() => setPanel("security")}>
                  Security details
                </button>
              </div>
            </section>
          </main>
        )
      ) : (
        <main
          className={
            "messenger " +
            (mobileChat ? "chat-open" : "") +
            (listWidth ? " list-sized" : "")
          }
          style={
            listWidth
              ? ({ "--list-w": listWidth + "px" } as CSSProperties)
              : undefined
          }
        >
          <aside className="rail">
            <Logo compact />
            <button
              className="rail-button active"
              aria-label="Messages"
              onClick={() => {
                setMobileChat(false);
                setShowChannels(false);
                setShowGroups(false);
                setShowTelegram(false);
              }}
            >
              <MessageCircle />
              <span className="rail-label">Chats</span>
            </button>
            <button
              className="rail-button"
              aria-label="Security details"
              onClick={() => setPanel("security")}
            >
              <ShieldCheck />
              <span className="rail-label">Security</span>
            </button>
            <div className="rail-spacer" />
            <button
              className="rail-button"
              aria-label="Settings"
              onClick={() => {
                setError("");
                setPanel("identity");
              }}
            >
              <Settings />
              <span className="rail-label">Settings</span>
            </button>
            <button className="rail-button" aria-label="Log out" onClick={() => lock(true)}>
              <LogOut />
              <span className="rail-label">Log out</span>
            </button>
            <span className="rail-version">q / 01</span>
          </aside>
          <aside className="chat-list">
            <header className="list-header">
              <div>
                <h1>
                  <Logo />
                </h1>
                <span className="small muted">Your conversations</span>
              </div>
              <button
                className="compose-new"
                aria-label="New conversation"
                onClick={() => {
                  setError("");
                  setCandidate(null);
                  setCardText("");
                  setPanel("new");
                }}
              >
                <Plus size={23} />
              </button>
            </header>
            <label className="search">
              <Search size={18} />
              <input
                aria-label="Search chats and people"
                placeholder={
                  sideList
                    ? showGroups
                      ? "Search groups"
                      : "Search your channels"
                    : "Search chats or @username"
                }
                maxLength={60}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button aria-label="Clear search" onClick={() => setQuery("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            <nav className="workspace-tabs" aria-label="Conversation types">
              <button
                aria-pressed={!showGroups && !showChannels && !showTelegram}
                onClick={() => {
                  setShowGroups(false);
                  setShowChannels(false);
                  setShowTelegram(false);
                }}
              >
                <MessageCircle size={15} /> Chats
              </button>
              <button
                aria-pressed={showGroups}
                onClick={() => {
                  setShowGroups(true);
                  setShowChannels(false);
                  setMobileChat(true);
                }}
              >
                <Users size={15} /> Groups
                {groupsUnread && !showGroups && (
                  <i className="unread-dot" aria-label="New group messages" />
                )}
              </button>
              <button
                aria-pressed={showChannels}
                onClick={() => {
                  setShowChannels(true);
                  setShowGroups(false);
                  setMobileChat(true);
                }}
              >
                <Radio size={15} /> Channels
              </button>
              {tgConfigured && (
                <button
                  aria-pressed={showTelegram}
                  onClick={() => {
                    setShowTelegram(true);
                    setShowGroups(false);
                    setShowChannels(false);
                    setMobileChat(true);
                  }}
                >
                  <Send size={15} /> Telegram
                  {tg.unread && !showTelegram && (
                    <i className="unread-dot" aria-label="New Telegram messages" />
                  )}
                </button>
              )}
            </nav>
            {sideList && <div className="side-list" ref={setSideSlot} />}
            <div className="list-tabs" hidden={sideList}>
              <span>
                Direct conversations <b>{u.profile.contacts.length}</b>
              </span>
              <LockKeyhole size={15} />
            </div>
            <div className="conversations" hidden={sideList}>
              {orderChats(u.profile.contacts)
                // A deleted chat comes back when a new message arrives (or by search).
                .filter(
                  (c) =>
                    !(c.cleared || clearedRef.current[c.card.id]) ||
                    c.card.id === myId ||
                    c.card.id === selected ||
                    !!latestBy[c.card.id] ||
                    !!query.trim(),
                )
                .filter((c) =>
                  (c.card.id === myId
                    ? "Saved Messages"
                    : c.card.name + " " + (c.card.handle || "")
                  )
                    .toLowerCase()
                    .includes(query.trim().replace(/^@/, "").toLowerCase()),
                )
                .map((c) => {
                  const isSelf = c.card.id === myId;
                  const latest = latestBy[c.card.id];
                  const count = isSelf ? 0 : unread[c.card.id] || 0;
                  const pinned = shownPins.includes(c.card.id);
                  return (
                    <button
                      key={c.card.id}
                      {...rows.props(c.card.id, !query)}
                      className={
                        "conversation " +
                        (selected === c.card.id ? "selected" : "") +
                        (pinned ? " pinned" : "") +
                        (rows.dragging === c.card.id ? " dragging" : "")
                      }
                      onClick={() => rows.blocked() || choose(c)}
                    >
                      <Avatar
                        name={c.card.name}
                        id={c.card.id}
                        photo={c.card.avatar}
                        saved={isSelf}
                      />
                      <span className="conversation-info">
                        <span className="conversation-top">
                          <strong>
                            {isSelf ? "Saved Messages" : c.card.name}
                          </strong>
                          {c.request && (
                            <span className="request-badge">Request</span>
                          )}
                          {latest && (
                            <time>
                              {new Date(
                                latest.envelope.time,
                              ).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </time>
                          )}
                        </span>
                        <span className="preview-line">
                          <span className="preview">
                            {latest
                              ? latest.content.poll
                                ? "Poll: " + latest.content.poll.q
                                : latest.content.voice
                                  ? "Voice message"
                                  : latest.content.file
                                    ? isPhoto(latest.content)
                                      ? "Photo"
                                      : "Attachment: " +
                                        sanitizeName(latest.content.file.name)
                                    : plain(latest.content.text)
                              : !synced && !historyReady
                                ? "Loading…"
                                : isSelf
                                  ? "Keep a thought for later"
                                  : "Start a conversation"}
                          </span>
                          {count > 0 && (
                            <span
                              className="unread-badge"
                              aria-label={count + " unread"}
                            >
                              {count > 99 ? "99+" : count}
                            </span>
                          )}
                          {pinned && !count && (
                            <PinMark
                              className="pin-mark"
                              size={14}
                              aria-label="Pinned"
                            />
                          )}
                        </span>
                      </span>
                      {c.verified && (
                        <ShieldCheck className="contact-check" size={14} />
                      )}
                    </button>
                  );
                })}
              {query &&
                !u.profile.contacts.some((c) =>
                  (c.card.id === myId
                    ? "Saved Messages"
                    : c.card.name + " " + (c.card.handle || "")
                  )
                    .toLowerCase()
                    .includes(query.trim().replace(/^@/, "").toLowerCase()),
                ) && (
                  <p className="list-empty">
                    No conversations match “{query}”.
                  </p>
                )}
              <PeopleSearch
                identity={identity!}
                query={query}
                onSelect={(card) => {
                  const existing = u.profile.contacts.find(
                    (c) => c.card.id === card.id,
                  );
                  setQuery("");
                  if (existing) {
                    choose(existing);
                    return;
                  }
                  setCandidate(card);
                  setVerified(false);
                  setError("");
                  setPanel("new");
                }}
              />
            </div>
            {u.profile.contacts.length === 1 && !query && (
              <div className="invite-hint">
                <div className="invite-symbol">
                  <MessageCircle size={22} />
                  <Plus size={12} />
                </div>
                <strong>Good conversations start with an invite.</strong>
                <p>Send a contact link. Start a conversation.</p>
                <button
                  className="secondary"
                  onClick={() => setPanel("identity")}
                >
                  Share my contact
                </button>
              </div>
            )}
            <button
              className="profile-bar"
              onClick={() => {
                setError("");
                setPanel("identity");
              }}
            >
              <Avatar
                name={identity!.card.name}
                id={identity!.card.id}
                photo={identity!.card.avatar}
              />
              <span>
                <strong>{identity!.card.name}</strong>
                <span className="small">
                  {online ? "Connected" : "Reconnecting…"}
                </span>
              </span>
              <Settings size={18} />
            </button>
            {rows.menu && (
              <ChatMenu
                menu={rows.menu}
                pinned={dmPins.pins.includes(menuId)}
                index={shownPins.indexOf(menuId)}
                count={shownPins.length}
                unread={!!unread[menuId]}
                onPin={() => dmPins.toggle(menuId)}
                onMove={(by) => dmPins.move(menuId, by, knownChat)}
                onRead={() => markChatRead(menuId)}
                onDelete={() => {
                  const c = u.profile.contacts.find((x) => x.card.id === menuId);
                  if (c) setDeleting(c);
                }}
                deleteLabel={menuId === myId ? "Clear history" : "Delete chat"}
                close={rows.close}
              />
            )}
          </aside>
          <ListResizer width={listWidth} setWidth={setListWidth} />
          <section className="chat-pane">
            {showTelegram ? (
              <Suspense fallback={<div className="pane-loading" />}>
                <TelegramPane
                  vaultKey={u.key}
                  owner={myId || ""}
                  close={() => {
                    setShowTelegram(false);
                    setMobileChat(false);
                  }}
                />
              </Suspense>
            ) : showChannels ? (
              <Suspense fallback={<div className="pane-loading" />}>
              <Channels
                onForward={setForwarding}
                sideSlot={sideList ? sideSlot : null}
                filter={query}
                identity={u.profile.identity}
                contacts={u.profile.contacts}
                initialId={channelLink}
                close={() => {
                  setShowChannels(false);
                  setMobileChat(false);
                  setChannelLink("");
                }}
              />
              </Suspense>
            ) : showGroups ? (
              <Suspense fallback={<div className="pane-loading" />}>
              <Groups
                onForward={setForwarding}
                sideSlot={sideList ? sideSlot : null}
                filter={query}
                identity={u.profile.identity}
                contacts={u.profile.contacts}
                latest={roomLatest}
                vaultKey={u.key}
                close={() => {
                  setShowGroups(false);
                  setMobileChat(false);
                }}
              />
              </Suspense>
            ) : contact ? (
              <>
                <header className="chat-header">
                  <button
                    className="icon-button back"
                    aria-label="Back to conversations"
                    onClick={() => setMobileChat(false)}
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    className="chat-title"
                    onClick={() => {
                      setDetails((v) => !v);
                      setVerified(false);
                    }}
                  >
                    <Avatar
                      name={contact.card.name}
                      id={contact.card.id}
                      photo={contact.card.avatar}
                      saved={saved}
                    />
                    <span>
                      <strong>
                        {saved ? "Saved Messages" : contact.card.name}
                      </strong>
                      <span>
                        {saved
                          ? "Only you can open these notes"
                          : typingHere
                            ? "typing…"
                            : lastSeen(presence[contact.card.id]) ||
                              (contact.verified
                                ? "Fingerprint verified"
                                : "Encrypted · not verified yet")}
                      </span>
                    </span>
                  </button>
                  <div className="chat-actions">
                    {!saved && (
                      <>
                        <button
                          className="icon-button"
                          aria-label="Voice call"
                          title="Voice call"
                          disabled={
                            blockedIds === null ||
                            blockedIds.includes(contact.card.id)
                          }
                          onClick={() => calls.current?.start(contact, false)}
                        >
                          <Phone size={20} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label="Video call"
                          title="Video call"
                          disabled={
                            blockedIds === null ||
                            blockedIds.includes(contact.card.id)
                          }
                          onClick={() => calls.current?.start(contact, true)}
                        >
                          <Video size={21} />
                        </button>
                      </>
                    )}

                    {!saved && (
                      <MuteButton identity={identity!} chat={contact.card.id} />
                    )}
                    <button
                      className={"icon-button " + (chatSearch ? "chosen" : "")}
                      aria-label="Search this conversation"
                      onClick={() => {
                        setChatSearch((v) => !v);
                        setChatQuery("");
                      }}
                    >
                      <Search size={21} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="Conversation details"
                      onClick={() => {
                        setDetails((v) => !v);
                        setVerified(false);
                      }}
                    >
                      <Info size={21} />
                    </button>
                  </div>
                </header>
                {chatSearch && (
                  <div className="chat-search">
                    <Search size={17} />
                    <input
                      aria-label="Search messages"
                      placeholder="Find a message in this conversation"
                      value={chatQuery}
                      onChange={(e) => setChatQuery(e.target.value)}
                      autoFocus
                    />
                    <span>{visible.length} found</span>
                  </div>
                )}
                <div className="privacy-strip">
                  <LockKeyhole size={13} />
                  <span>End-to-end encrypted</span>
                  {!saved && !contact.verified && (
                    <button
                      className="strip-verify"
                      onClick={() => {
                        setDetails(true);
                        setVerified(false);
                      }}
                    >
                      <span className="strip-wide">
                        Not verified yet · compare fingerprints
                      </span>
                      <span className="strip-narrow">Not verified yet</span>
                    </button>
                  )}
                  <button onClick={() => setPanel("security")}>
                    Experimental build <Info size={13} />
                  </button>
                </div>
                {syncError && (
                  <div className="sync-error" role="status">
                    <AlertCircle size={16} />
                    <span>{syncError}</span>
                    <button
                      onClick={() => syncNow.current()}
                      aria-label="Retry connection"
                    >
                      <RefreshCw size={16} />
                    </button>
                  </div>
                )}
                {!!hidden && (
                  <div className="sync-error" role="status">
                    <AlertCircle size={16} />
                    <span>
                      {hidden === 1
                        ? "1 message failed verification and was hidden."
                        : hidden +
                          " messages failed verification and were hidden."}
                    </span>
                  </div>
                )}
                {!!ignored && (
                  <div className="sync-error">
                    <Info size={16} />
                    <span>
                      Messages from identities outside your contacts are hidden.
                      Import their contact card to view them.
                    </span>
                  </div>
                )}
                <PinnedBar
                  pinned={folded.pinned}
                  onJump={jumpTo}
                  onUnpin={(id) => control({ pin: { id, on: false } })}
                />
                {contact.request && !saved && (
                  <div className="request-bar" role="region" aria-label="Message request">
                    <p>
                      <strong>{contact.card.name}</strong> isn’t in your
                      contacts. Add them, or block them if you don’t want
                      their messages.
                    </p>
                    <div>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={acceptRequest}
                      >
                        Add to contacts
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || blockedIds === null}
                        onClick={toggleBlock}
                      >
                        {blockedIds?.includes(contact.card.id)
                          ? "Unblock"
                          : "Block"}
                      </button>
                    </div>
                  </div>
                )}
                <div className="message-scroll" ref={messageScroll}>
                  <div className="message-column">
                    {!folded.items.length && !synced ? (
                      <div className="chat-skeleton" aria-label="Loading messages">
                        <i />
                        <i className="own" />
                        <i />
                        <i className="own short" />
                      </div>
                    ) : !folded.items.length ? (
                      <div className="empty-chat entrance">
                        <div className="empty-chat-mark">
                          {saved ? (
                            <Bookmark size={37} />
                          ) : (
                            <MessageCircle size={37} />
                          )}
                        </div>
                        <h2>
                          {saved
                            ? "A space for your thoughts."
                            : "Just between you two."}
                        </h2>
                        <p>
                          {saved
                            ? "Notes, links, a small file. Encrypted before they leave this device."
                            : "Say hello. Only the two of you can read what you send here."}
                        </p>
                        {!contact.verified && (
                          <button
                            className="secondary"
                            onClick={() => {
                              setDetails(true);
                              setVerified(false);
                            }}
                          >
                            Verify contact
                          </button>
                        )}
                        <span className="empty-chat-caption">
                          <LockKeyhole size={13} />
                          Your words stay out of the relay’s view.
                        </span>
                      </div>
                    ) : (
                      <>
                        <div className="date-divider">
                          <span>
                            {new Date(
                              folded.items[0].m.envelope.time,
                            ).toLocaleDateString(
                              [],
                              {
                                month: "long",
                                day: "numeric",
                                year: "numeric",
                              },
                            )}
                          </span>
                        </div>
                        {visible.map((v, i) => {
                          const m = v.m;
                          const own = v.own;
                          const day = new Date(m.envelope.time).toDateString();
                          const newDay =
                            i > 0 &&
                            new Date(
                              visible[i - 1].m.envelope.time,
                            ).toDateString() !== day;
                          const mine = v.reactions.find((r) => r.mine)?.emoji;
                          const isPinned = folded.pinned.some(
                            (p) => p.id === v.id,
                          );
                          return (
                            <div className="message-slot" key={v.id}>
                            {newDay && (
                              <div className="date-divider">
                                <span>
                                  {new Date(m.envelope.time).toLocaleDateString(
                                    [],
                                    { month: "long", day: "numeric", year: "numeric" },
                                  )}
                                </span>
                              </div>
                            )}
                            {v.id === unreadFrom && (
                              <div className="unread-divider">
                                <span>New messages</span>
                              </div>
                            )}
                            <div
                              className={
                                "message-row " +
                                (own ? "outgoing" : "incoming") +
                                (m.pending ? " pending" : "") +
                                (m.envelope.time > openedAt ? " msg-in" : "")
                              }
                              data-message-id={v.id}
                            >
                              <div
                                className={
                                  "message-bubble" +
                                  (isPhoto(m.content) &&
                                  !v.text &&
                                  !v.replyTo &&
                                  !m.content.forwarded
                                    ? " photo-only"
                                    : "")
                                }
                                {...swipeToReply(() => {
                                  setEditing(null);
                                  setReplyTo(v);
                                  messageInput.current?.focus();
                                })}
                              >
                                <MessageActions
                                  content={{ ...m.content, text: v.text }}
                                  onForward={setForwarding}
                                  onReply={() => {
                                    setEditing(null);
                                    setReplyTo(v);
                                    messageInput.current?.focus();
                                  }}
                                  onEdit={
                                    own && v.text && !m.content.poll && !m.content.pay
                                      ? () => {
                                          setReplyTo(null);
                                          setEditing(v);
                                          setDraft(v.text);
                                          messageInput.current?.focus();
                                        }
                                      : undefined
                                  }
                                  onDelete={
                                    own ? () => void deleteForEveryone(v) : undefined
                                  }
                                  onPin={() =>
                                    control({ pin: { id: v.id, on: !isPinned } })
                                  }
                                  pinned={isPinned}
                                  onReact={
                                    saved
                                      ? undefined
                                      : (emoji) =>
                                          control({ react: { id: v.id, emoji } })
                                  }
                                  myReaction={mine}
                                />
                                {m.content.forwarded && (
                                  <span className="forward-label">
                                    Forwarded
                                  </span>
                                )}
                                {m.content.pay && !m.content.forwarded && identity && (
                                  <Suspense fallback={<p>{v.text}</p>}>
                                    <PaymentCard
                                      pay={m.content.pay}
                                      own={own}
                                      id={m.envelope.id}
                                      sentAt={m.envelope.time}
                                      identity={identity}
                                      peerName={sanitizeName(contact.card.name)}
                                      all={messages}
                                      from={m.envelope.from}
                                      to={m.envelope.to}
                                      senderWallet={
                                        (own ? identity.card : contact.card)
                                          .wallet?.address
                                      }
                                      onPay={(p) => setPayOpen({ initial: p })}
                                      onShare={(p) => setPayOpen({ initial: p })}
                                    />
                                  </Suspense>
                                )}
                                <MessageBody
                                  v={
                                    m.content.pay && !m.content.forwarded
                                      ? { ...v, text: "" }
                                      : v
                                  }
                                  me={identity?.card.handle}
                                  nameOf={(id) =>
                                    id === myId
                                      ? "You"
                                      : u?.profile.contacts.find(
                                          (c) => c.card.id === id,
                                        )?.card.name || "Someone"
                                  }
                                  onJump={jumpTo}
                                  onVote={(opts) =>
                                    control({ vote: { id: v.id, opts } })
                                  }
                                  onReact={(emoji) =>
                                    control({ react: { id: v.id, emoji } })
                                  }
                                  fileView={(file) => <MessageFile file={file} />}
                                />
                                <span className="message-meta">
                                  <MetaExtras v={v} />
                                  <time>
                                    {new Date(
                                      m.envelope.time,
                                    ).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}
                                  </time>
                                  {own && (
                                    <span
                                      className={
                                        readIds.has(m.envelope.id) ? "read" : ""
                                      }
                                      title={
                                        readIds.has(m.envelope.id)
                                          ? "Read by recipient"
                                          : "Delivered to relay"
                                      }
                                      aria-label={
                                        readIds.has(m.envelope.id)
                                          ? "Read"
                                          : "Sent to relay"
                                      }
                                    >
                                      {readIds.has(m.envelope.id) ? (
                                        <>
                                          <CheckCheck size={14} />
                                          <small>Read</small>
                                        </>
                                      ) : (
                                        <Check size={14} />
                                      )}
                                    </span>
                                  )}
                                </span>
                              </div>
                            </div>
                            </div>
                          );
                        })}
                        {!visible.length && (
                          <p className="no-messages">No matching messages.</p>
                        )}
                      </>
                    )}
                    <div ref={bottom} />
                  </div>
                </div>
                <div className="composer-area">
                  {typingHere && <TypingLine names={[contact.card.name]} />}
                  <ScheduledBar
                    items={scheduled.filter((x) => x.to === contact.card.id)}
                    onCancel={(id) => {
                      if (!u) return;
                      void api(u.profile.identity, "schedule-cancel", { id })
                        .then(loadScheduled)
                        .catch((e) => setError((e as Error).message));
                    }}
                  />
                  {(replyTo || editing) && (
                    <ComposerBanner
                      mode={editing ? "edit" : "reply"}
                      name={
                        replyTo
                          ? replyTo.own
                            ? "yourself"
                            : contact.card.name
                          : undefined
                      }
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
                  {payOpen && identity && (
                    <Suspense fallback={null}>
                      <PaySheet
                        identity={identity}
                        peer={{
                          id: contact.card.id,
                          name: sanitizeName(contact.card.name),
                        }}
                        all={messages}
                        initial={payOpen.initial}
                        send={(c) => sendDirect(c)}
                        close={() => setPayOpen(null)}
                      />
                    </Suspense>
                  )}
                  {pollOpen && (
                    <PollDialog
                      close={() => setPollOpen(false)}
                      onCreate={(poll) =>
                        sendDirect(composed({ text: "", file: undefined, poll })).catch(
                          (e) => setError((e as Error).message),
                        )
                      }
                    />
                  )}
                  {scheduleOpen && (
                    <ScheduleDialog
                      close={() => setScheduleOpen(false)}
                      onPick={async (at) => {
                        if (!draft.trim() && !attachment)
                          throw Error("Write the message first, then schedule it.");
                        await sendDirect(composed(), at);
                        setDraft("");
                        setAttachment(undefined);
                        setReplyTo(null);
                      }}
                    />
                  )}
                  {error && (
                    <div className="error" role="alert">
                      <AlertCircle size={17} />
                      <span>{error}</span>
                      <button
                        aria-label="Dismiss error"
                        onClick={() => setError("")}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}
                  {attachment && (
                    <div className="attachment-preview">
                      {files.preview && PHOTO_TYPES.includes(attachment.type) ? (
                        <img
                          className="attachment-thumb"
                          src={files.preview}
                          alt=""
                        />
                      ) : (
                        <FileText size={18} />
                      )}
                      <span>{sanitizeName(attachment.name)}</span>
                      <button
                        aria-label="Remove attachment"
                        disabled={sending}
                        onClick={() => setAttachment(undefined)}
                      >
                        <X size={17} />
                      </button>
                    </div>
                  )}
                  <UploadProgress state={files} />
                  <form
                    className="composer"
                    onSubmit={submit}
                    {...pasteToAttach((f) => void attach(f))}
                  >
                    <ComposerMenu
                      disabled={sending || !!editing}
                      ttl={ttl}
                      silent={silent}
                      onTtl={(s) => {
                        setTtl(s);
                        if (selected) setChatPref(selected, { ttl: s });
                      }}
                      onSilent={setSilent}
                      onPoll={() => setPollOpen(true)}
                      onPay={saved ? undefined : () => setPayOpen({})}
                      onSchedule={() => setScheduleOpen(true)}
                      canSchedule={!saved}
                      onVideoNote={() => setVideoNote(true)}
                    />
                    <Reactions
                      key={selected}
                      disabled={sending}
                      onEmoji={(e) =>
                        insertEmoji(
                          messageInput.current,
                          draft,
                          e,
                          12000,
                          setDraft,
                        )
                      }
                      onFile={(f) => void attach(f)}
                    />

                    <input
                      ref={fileInput}
                      type="file"
                      hidden
                      onChange={(e) => {
                        void attach(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <button
                      className="icon-button attach-button"
                      type="button"
                      aria-label="Attach file"
                      disabled={sending || !!editing}
                      onClick={() => fileInput.current?.click()}
                    >
                      <Paperclip size={23} />
                    </button>
                    <textarea
                      aria-label="Message"
                      ref={messageInput}
                      rows={1}
                      placeholder={
                        editing ? "Edit your message…" : "Write a message…"
                      }
                      value={draft}
                      maxLength={12000}
                      disabled={sending}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        if (
                          !saved &&
                          u &&
                          e.target.value.trim() &&
                          Date.now() - lastTyping.current > 3000
                        ) {
                          lastTyping.current = Date.now();
                          void api(u.profile.identity, "typing", {
                            to: contact.card.id,
                          }).catch(() => {});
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
                    {!draft.trim() && !attachment && !editing && !sending && !files.busy ? (
                      <VoiceRecorder
                        disabled={
                          blockedIds === null ||
                          blockedIds.includes(contact.card.id)
                        }
                        maxMs={600000}
                        onDone={(f, ms) => void sendVoice(f, ms)}
                        onError={setError}
                      />
                    ) : (
                      <button
                        className="send-button"
                        aria-label={editing ? "Save edit" : "Send message"}
                        type="submit"
                        disabled={
                          blockedIds === null ||
                          blockedIds.includes(contact.card.id) ||
                          sending ||
                          files.busy ||
                          (!draft.trim() && !attachment)
                        }
                      >
                        {sending ? (
                          <span className="spinner" />
                        ) : editing ? (
                          <Check size={20} />
                        ) : (
                          <Send size={20} />
                        )}
                      </button>
                    )}
                  </form>
                  <div className="composer-foot">
                    <span>
                      <LockKeyhole size={11} />
                      Encrypted on this device
                    </span>
                    <span>Enter to send · Shift + Enter for a new line</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="empty-chat workspace-welcome">
                <Logo />
                <h2>
                  A little closer.
                  <br />A little more considered.
                </h2>
                <p>
                  Find someone by @handle, bring your people into a group, or
                  keep a thought for yourself.
                </p>
                <div className="workspace-welcome-actions">
                  <button className="primary" onClick={() => setPanel("new")}>
                    <Plus size={17} /> New conversation
                  </button>
                  <button
                    className="secondary"
                    onClick={() => setPanel("identity")}
                  >
                    <Share2 size={17} /> Share your profile
                  </button>
                </div>
                <span className="workspace-caption">
                  <LockKeyhole size={12} /> Experimental post-quantum messaging
                </span>
              </div>
            )}
          </section>
          {details && contact && !showGroups && !showChannels && !showTelegram && (
            <aside className="contact-panel">
              <header>
                <h2>Conversation details</h2>
                <button
                  className="icon-button"
                  aria-label="Close conversation details"
                  onClick={() => {
                    setDetails(false);
                    setVerified(false);
                  }}
                >
                  <X size={20} />
                </button>
              </header>
              <div className="contact-panel-body">{contactDetails}</div>
            </aside>
          )}
        </main>
      )}
      {u && (
        <Calls
          ref={calls}
          identity={u.profile.identity}
          contacts={u.profile.contacts}
          blocked={blockedIds}
        />
      )}
      <Lightbox />
      {panel === "security" && (
        <Modal
          title="How Quanto protects conversations"
          close={() => setPanel(null)}
        >
          <Security />
        </Modal>
      )}
      {forwarding && u && (
        <ForwardDialog
          identity={u.profile.identity}
          contacts={u.profile.contacts}
          content={forwarding}
          close={() => setForwarding(null)}
        />
      )}
      {deleting && u && (
        <DeleteChatDialog
          contact={deleting}
          self={deleting.card.id === myId}
          run={(both) => deleteChat(deleting, both)}
          close={() => setDeleting(null)}
        />
      )}
      {panel === "identity" && u && (
        <SettingsSheet
          identity={identity!}
          online={online}
          error={error}
          onLock={() => lock(true)}
          close={() => {
            setPanel(null);
            setError("");
            setVerified(false);
            setPw({ old: "", next: "", confirm: "" });
          }}
          values={{
            privacy:
              dmClosed === null ? "" : dmClosed ? "My contacts" : "Everyone",
            wallet: identity!.card.wallet ? "Linked" : "Not linked",
          }}
          pages={{
            edit: (
              <ProfileEditor
                identity={identity!}
                save={async (next) => {
                  await register(next);
                  await persist({
                    ...u!,
                    profile: {
                      ...u!.profile,
                      identity: next,
                      contacts: u!.profile.contacts.map((c) =>
                        c.card.id === next.card.id
                          ? { ...c, card: next.card }
                          : c,
                      ),
                    },
                  });
                }}
              />
            ),
            share: (
              <SharePage
                name={identity!.card.name}
                link={siteOrigin() + "/#contact=" + identity!.card.id}
                share={() => void shareContact()}
                copy={(t) => void copy(t)}
                extras={
                  <details className="st-more">
                    <summary>Contact card and fingerprint</summary>
                    <p className="st-note">
                      Your contact card holds your public keys, name and any
                      linked wallet. It never contains your private keys.
                    </p>
                    <div className="button-row">
                      <button
                        className="secondary"
                        onClick={() => copy(JSON.stringify(identity!.card))}
                      >
                        <Copy size={17} />
                        Copy card
                      </button>
                      <button
                        className="secondary"
                        onClick={() =>
                          download(
                            JSON.stringify(identity!.card, null, 2),
                            "quanto-contact.json",
                          )
                        }
                      >
                        <Download size={17} />
                        Download card
                      </button>
                    </div>
                    <label className="field-label">
                      Public identity fingerprint
                    </label>
                    <code className="fingerprint">
                      {fingerprint(identity!.card.id)}
                    </code>
                  </details>
                }
              />
            ),
            wallet: identity!.card.wallet ? (
              <>
                <div className="st-hero-note">
                  <Wallet size={22} />
                  <strong>Wallet linked</strong>
                  <code className="wallet-address">
                    {identity!.card.wallet.address}
                  </code>
                </div>
                <p className="st-note">
                  Signature verified. This is an off-chain link, not an
                  on-chain registration. Anyone who sees your contact card can
                  see this address.
                </p>
              </>
            ) : (
              <>
                <div className="st-hero-note">
                  <Wallet size={22} />
                  <strong>Link an Ethereum wallet</strong>
                  <span>
                    Proves the address is yours with one signature. No
                    transaction, no gas.
                  </span>
                </div>
                <button
                  className="primary full"
                  disabled={busy}
                  onClick={connectWallet}
                >
                  {busy ? "Waiting for wallet…" : "Link Ethereum wallet"}
                </button>
                <p className="st-note">
                  The address becomes part of your public contact card.
                </p>
              </>
            ),
            privacy: (
              <>
                <h4 className="st-subhead">Who can message me</h4>
                <div className="st-group">
                  <Choice
                    name="dm-privacy"
                    label="Everyone"
                    hint="People you haven’t added show up as message requests."
                    checked={dmClosed === false}
                    disabled={dmClosed === null}
                    onChange={() => setDmPrivacy(false)}
                  />
                  <Choice
                    name="dm-privacy"
                    label="My contacts"
                    hint="Only people you’ve added can message you."
                    checked={dmClosed === true}
                    disabled={dmClosed === null}
                    onChange={() => setDmPrivacy(true)}
                  />
                </div>
                <h4 className="st-subhead">Last seen &amp; online</h4>
                <div className="st-group">
                  <Toggle
                    label="Show my last seen"
                    hint="If you hide yours, you won’t see anyone else’s."
                    checked={!hideSeen}
                    onChange={(on) => {
                      if (!u) return;
                      setHideSeen(!on);
                      void api(u.profile.identity, "presence-privacy", {
                        hide: !on,
                      }).catch((x) => setError((x as Error).message));
                    }}
                  />
                </div>
                <h4 className="st-subhead">Your fingerprint</h4>
                <code className="fingerprint">
                  {fingerprint(identity!.card.id)}
                </code>
                <p className="st-note">
                  A contact compares this with you, in person or on another
                  app, to rule out an impersonator.
                </p>
              </>
            ),
            notifications: (
              <>
                <NotificationSettings identity={identity!} />
                <h4 className="st-subhead">While Quanto is open</h4>
                <div className="st-group">
                  <Toggle
                    label="Message sounds"
                    hint="A soft chime for new messages"
                    checked={sound}
                    onChange={(on) => {
                      setSound(on);
                      setSoundOn(on);
                    }}
                  />
                </div>
              </>
            ),
            payments: myId ? (
              <Suspense fallback={null}>
                <PaymentSettings me={myId} />
              </Suspense>
            ) : undefined,
            security: (
              <>
                {cloud.current && (
                  <form className="st-form" onSubmit={updatePassword}>
                    <h4 className="st-subhead">Change password</h4>
                    <input
                      type="text"
                      name="username"
                      autoComplete="username"
                      value={username}
                      readOnly
                      hidden
                    />
                    <div className="st-group st-fields">
                      <label>
                        <span>Current</span>
                        <input
                          type="password"
                          autoComplete="current-password"
                          maxLength={1024}
                          value={pw.old}
                          onChange={(e) =>
                            setPw({ ...pw, old: e.target.value })
                          }
                          required
                          disabled={pwBusy}
                        />
                      </label>
                      <label>
                        <span>New</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          placeholder="At least 12 characters"
                          minLength={12}
                          maxLength={1024}
                          value={pw.next}
                          onChange={(e) =>
                            setPw({ ...pw, next: e.target.value })
                          }
                          required
                          disabled={pwBusy}
                        />
                      </label>
                      <label>
                        <span>Confirm</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          maxLength={1024}
                          value={pw.confirm}
                          onChange={(e) =>
                            setPw({ ...pw, confirm: e.target.value })
                          }
                          required
                          disabled={pwBusy}
                        />
                      </label>
                    </div>
                    <p className="st-note">
                      Your keys are re-encrypted with the new password. Other
                      devices must log in again. There is no password reset.
                    </p>
                    <button className="primary full" disabled={pwBusy}>
                      {pwBusy ? "Changing password…" : "Change password"}
                    </button>
                  </form>
                )}
                <h4 className="st-subhead">Backup</h4>
                <div className="st-group">
                  <button
                    type="button"
                    className="st-row"
                    onClick={() =>
                      download(
                        localStorage.getItem(STORAGE) || "",
                        "quanto-encrypted-backup.json",
                      )
                    }
                  >
                    <span className="st-icon">
                      <Download size={17} />
                    </span>
                    <span className="st-label">
                      Download encrypted backup
                      <small>Your identity and contacts, locked with your password</small>
                    </span>
                  </button>
                </div>
                <p className="st-note">
                  Keep your password separately. Message history is held by the
                  relay and isn’t in this file.
                </p>
              </>
            ),
          }}
        />
      )}
      {panel === "new" && u && (
        <Modal
          title={candidate ? "Check your contact" : "New conversation"}
          close={() => {
            setPanel(null);
            setError("");
            setCandidate(null);
            setVerified(false);
          }}
        >
          {!candidate ? (
            <>
              <p className="muted">
                Enter an @username or contact link. You can also import a
                contact card file.
              </p>
              <label>
                Username or link
                <textarea
                  className="card-input"
                  rows={1}
                  placeholder="@username or contact link"
                  value={cardText}
                  onChange={(e) => setCardText(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      if (cardText.trim() && !busy) void inspectCard();
                    }
                  }}
                  maxLength={25000}
                />
              </label>
              <div className="button-row">
                <button
                  className="primary"
                  disabled={!cardText.trim() || busy}
                  onClick={() => inspectCard()}
                >
                  {busy ? "Checking…" : "Check contact"}
                </button>
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => cardInput.current?.click()}
                >
                  <Upload size={17} />
                  Import file
                </button>
              </div>
              <input
                type="file"
                accept=".json"
                hidden
                ref={cardInput}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) {
                    if (f.size > 25000) {
                      setError("Contact card is too large.");
                      return;
                    }
                    const text = await f.text();
                    setCardText(text);
                    await inspectCard(text);
                  }
                }}
              />
            </>
          ) : (
            <>
              <div className="identity-summary">
                <Avatar
                  name={candidate.name}
                  id={candidate.id}
                  photo={candidate.avatar}
                />
                <div>
                  <h3>{candidate.name}</h3>
                  <p className="muted">
                    {candidate.handle
                      ? "@" + candidate.handle
                      : "Validly signed contact card"}
                  </p>
                </div>
              </div>
              <code className="fingerprint">{fingerprint(candidate.id)}</code>
              <p className="muted">
                Compare this entire fingerprint with the person over another
                trusted channel. A valid signature proves the card’s key, not
                who owns it.
              </p>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={verified}
                  onChange={(e) => setVerified(e.target.checked)}
                />
                I compared the full fingerprint with this person.
              </label>
              <div className="button-row">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={addContact}
                >
                  {busy
                    ? "Saving…"
                    : verified
                      ? "Add verified contact"
                      : "Add contact · verify later"}
                </button>
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => setCandidate(null)}
                >
                  Back
                </button>
              </div>
            </>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={18} />
          {toast}
        </div>
      )}
    </div>
  );
}
