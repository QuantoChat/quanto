import { useEffect, useRef, useState } from "react";
import {
  X,
  Search,
  Forward,
  LockKeyhole,
  Users,
  Radio,
  Check,
} from "lucide-react";
import { api } from "./api";
import {
  encryptMessage,
  sign,
  sanitizeName,
  type Identity,
  type Contact,
  type Content,
  type Envelope,
} from "./crypto";
import {
  groupCards,
  groupDigest,
  activeMembers,
  groupCommit,
  batchBody,
  groupSalt,
  type Group,
} from "./social";
import { signedPost, verifyChannel, type Channel } from "./channelProtocol";
import { privateRecipients } from "./channelRecipients";
/** The relay rejects envelopes more than 15 minutes from its clock; re-encrypt older retries. */
const RETRY_WINDOW = 14 * 60 * 1000;
export default function ForwardDialog({
  identity,
  contacts,
  content,
  close,
}: {
  identity: Identity;
  contacts: Contact[];
  content: Content;
  close: () => void;
}) {
  const [tab, setTab] = useState<"chat" | "group" | "channel">("chat"),
    [query, setQuery] = useState(""),
    [groups, setGroups] = useState<Group[]>([]),
    [channels, setChannels] = useState<Channel[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [sent, setSent] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null),
    alive = useRef(true),
    cache = useRef<{
      key: string;
      action: string;
      data: unknown;
      time: number;
    } | null>(null);
  useEffect(() => {
    alive.current = true;
    dialog.current?.showModal();
    void Promise.all([
      api(identity, "groups", {}),
      api(identity, "channel-list", { query: "" }),
    ])
      .then(async ([g, c]) => {
        // Only list my channels whose owner signature checks out.
        const mine = await Promise.allSettled(
          (c.channels as Channel[])
            .filter((c) => c.owner === identity.card.id)
            .map(verifyChannel),
        );
        if (alive.current) {
          setGroups(
            g.rooms.filter((g: Group) =>
              g.members.some(
                (m) => m.id === identity.card.id && m.state === "active",
              ),
            ),
          );
          setChannels(
            mine.flatMap((x) => (x.status === "fulfilled" ? [x.value] : [])),
          );
        }
      })
      .catch((e) => {
        if (alive.current) setError(e.message);
      });
    return () => {
      alive.current = false;
      dialog.current?.close();
    };
  }, []);
  const list =
    tab === "chat"
      ? contacts
          .map((c) => ({
            id: c.card.id,
            name: c.card.name,
            sub: c.card.handle ? "@" + c.card.handle : "Verified contact",
          }))
      : tab === "group"
        ? groups.map((g) => ({
            id: g.id,
            name: g.name,
            sub: "Encrypted group",
          }))
        : channels.map((c) => ({
            id: c.id,
            name: c.name,
            sub: "@" + c.handle + " · " + c.visibility,
          }));
  async function send(id: string) {
    setBusy(true);
    setError("");
    try {
      const copied: Content = {
        text: content.text,
        forwarded: true,
        ...(content.file ? { file: content.file } : {}),
        ...(content.file && content.voice ? { voice: content.voice } : {}),
      };
      const key = tab + ":" + id;
      const cached = cache.current;
      if (cached?.key !== key || Date.now() - cached.time >= RETRY_WINDOW) {
        if (
          tab !== "chat" &&
          ((copied.file?.data !== undefined && copied.file.size > 32768) ||
            copied.text.length > 3000)
        )
          throw Error(
            "Groups and channels support up to 3,000 characters and 32 KB inline attachments.",
          );
        if (tab === "chat") {
          const peer = contacts.find((c) => c.card.id === id);
          if (!peer) throw Error("Add this contact first.");
          cache.current = {
            key,
            action: "send",
            data: {
              envelope: await encryptMessage(identity, peer.card, copied),
            },
            time: Date.now(),
          };
        } else if (tab === "group") {
          const g = (await api(identity, "groups", {})).rooms.find(
            (g: Group) => g.id === id,
          ) as Group;
          if (!g) throw Error("Group not found.");
          const cards = groupCards(g, identity, contacts),
            batch = crypto.randomUUID();
          // Only members with a self-signed join (or the owner) receive copies.
          const active = activeMembers(g, cards);
          // One content object, committed to and encrypted identically for every member.
          const grouped: Content = {
            ...copied,
            group: { id, digest: groupDigest(g), batch, salt: groupSalt() },
          };
          const commit = groupCommit(grouped);
          const envelopes = await Promise.all(
            cards
              .filter((c) => active.includes(c.id))
              .map((card) => encryptMessage(identity, card, grouped)),
          );
          cache.current = {
            key,
            action: "group-send",
            data: {
              room: id,
              batch,
              envelopes,
              commit,
              commitProof: sign(identity, batchBody(id, batch, commit)),
            },
            time: Date.now(),
          };
        } else {
          const r = await api(identity, "channel-info", { channel: id });
          // Never trust the relay's public/private flag without the owner signature.
          const c = await verifyChannel(r.channel as Channel);
          const postId = crypto.randomUUID(),
            time = Date.now();
          if (c.id !== id || c.owner !== identity.card.id)
            throw Error("You can only publish to your own channels.");
          let post;
          if (c.visibility === "public")
            post = signedPost(identity, {
              id: postId,
              channel: id,
              owner: identity.card.id,
              time,
              content: copied,
            });
          else {
            const packets: Envelope[] = [];
            for (const m of privateRecipients(
              identity,
              id,
              Array.isArray(r.members) ? r.members : [],
            )) {
              const card =
                m.id === identity.card.id
                  ? identity.card
                  : contacts.find((c) => c.card.id === m.id)
                      ?.card;
              if (!card) throw Error("Add every subscriber as a contact first.");
              packets.push(
                await encryptMessage(identity, card, {
                  ...copied,
                  channel: { id, post: postId },
                }),
              );
            }
            post = signedPost(identity, {
              id: postId,
              channel: id,
              owner: identity.card.id,
              time,
              packets,
            });
          }
          cache.current = {
            key,
            action: "channel-post",
            data: { channel: id, post },
            time,
          };
        }
      }
      if (
        tab !== "chat" &&
        JSON.stringify(cache.current!.data).length > 2300000
      )
        throw Error(
          "This encrypted message is too large. Choose a smaller attachment.",
        );
      await api(identity, cache.current!.action, cache.current!.data);
      if (alive.current) setSent(true);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="modal forward-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="modal-head">
        <h2>{sent ? "Message forwarded" : "Forward message"}</h2>
        <button
          className="icon-button"
          aria-label="Close forward dialog"
          disabled={busy}
          onClick={close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="modal-body">
        {sent ? (
          <div className="forward-done">
            <Check size={35} />
            <p>Your message has been sent.</p>
            <button className="primary full" onClick={close}>
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="forward-preview">
              <Forward size={17} />
              <span>
                {content.text || sanitizeName(content.file?.name || "")}
              </span>
            </div>
            <nav className="workspace-tabs">
              {(["chat", "group", "channel"] as const).map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  disabled={busy}
                  onClick={() => setTab(t)}
                >
                  {t === "chat"
                    ? "Chats"
                    : t === "group"
                      ? "Groups"
                      : "My channels"}
                </button>
              ))}
            </nav>
            <label className="channel-search">
              <Search size={17} />
              <input
                placeholder="Choose a destination"
                aria-label="Find forwarding destination"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="forward-list">
              {list
                .filter((i) =>
                  (i.name + " " + i.sub)
                    .toLowerCase()
                    .includes(query.toLowerCase()),
                )
                .map((i) => (
                  <button
                    key={i.id}
                    disabled={busy}
                    onClick={() => void send(i.id)}
                  >
                    <span className="channel-mark">
                      {tab === "chat" ? (
                        <LockKeyhole size={18} />
                      ) : tab === "group" ? (
                        <Users size={18} />
                      ) : (
                        <Radio size={18} />
                      )}
                    </span>
                    <span>
                      <strong>{i.name}</strong>
                      <small>{i.sub}</small>
                    </span>
                    <Forward size={16} />
                  </button>
                ))}
            </div>
            <p className="small muted">
              {tab === "channel"
                ? "Public channel posts can be read by anyone on Quanto."
                : "Forwarding shares a new copy with the destination you choose."}
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
