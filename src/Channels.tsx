import { departed, noteDeparted } from "./departures";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Radio,
  Plus,
  Search,
  LockKeyhole,
  Globe,
  Share2,
  Send,
  Users,
  Check,
  X,
  LogOut,
  Paperclip,
} from "lucide-react";
import { api } from "./api";
import { pasteToAttach } from "./paste";
import { siteOrigin } from "./endpoint";
import MessageActions from "./MessageActions";
import {
  sign,
  verify,
  encryptMessage,
  decryptMessage,
  validateContent,
  sanitizeName,
  b64,
  type Identity,
  type Contact,
  type Content,
} from "./crypto";
import {
  channelBody,
  accessBody,
  revokeBody,
  signedPost,
  validPost,
  verifyChannel,
  type Channel,
  type ChannelPost,
} from "./channelProtocol";
import Reactions, { MessageFile, insertEmoji } from "./Reactions";
import { useFileAttach, UploadProgress } from "./FileBubble";
import { privateRecipients, type Member } from "./channelRecipients";
export { privateRecipients };
/** The relay rejects envelopes more than 15 minutes from its clock; re-encrypt older retries. */
const RETRY_WINDOW = 14 * 60 * 1000;
export default function Channels({
  identity,
  contacts,
  initialId,
  close,
  onForward,
  sideSlot = null,
  filter = "",
}: {
  identity: Identity;
  contacts: Contact[];
  initialId?: string;
  close: () => void;
  onForward: (c: Content) => void;
  /** Wide screens: the app sidebar element the channel list renders into. */
  sideSlot?: HTMLElement | null;
  /** The sidebar search text (filters the sidebar list). */
  filter?: string;
}) {
  const [list, setList] = useState<Channel[]>([]),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState(initialId || ""),
    [channel, setChannel] = useState<Channel | null>(null),
    [members, setMembers] = useState<Member[]>([]),
    [posts, setPosts] = useState<{ post: ChannelPost; content: Content }[]>([]),
    [creating, setCreating] = useState(false),
    [name, setName] = useState(""),
    [handle, setHandle] = useState(""),
    [visibility, setVisibility] = useState<"public" | "private">("public"),
    [draft, setDraft] = useState(""),
    [file, setFile] = useState<Content["file"]>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [hidden, setHidden] = useState(0),
    [manage, setManage] = useState(false),
    // Channels you own or follow, for the wide-screen sidebar.
    [mine, setMine] = useState<Channel[] | null>(null);
  const input = useRef<HTMLTextAreaElement>(null),
    alive = useRef(true),
    generation = useRef(0),
    pending = useRef<{ key: string; post: ChannelPost } | null>(null);
  const owner = channel?.owner === identity.card.id;
  const files = useFileAttach(identity, setFile, setError, 32768);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (initialId) setSelected(initialId);
  }, [initialId]);
  useEffect(() => {
    let stopped = false;
    const t = setTimeout(() => {
      void api(identity, "channel-list", { query })
        .then(async (r) => {
          // Show only channels whose name and visibility are signed by their owner.
          const checked = await Promise.allSettled(
            (Array.isArray(r.channels) ? r.channels : []).map(verifyChannel),
          );
          if (!stopped) {
            const ok = checked.flatMap((x) =>
              x.status === "fulfilled" ? [x.value] : [],
            );
            setList(ok);
            if (!query)
              setMine(
                ok.filter(
                  (c) =>
                    c.owner === identity.card.id ||
                    c.state === "active" ||
                    c.state === "pending",
                ),
              );
          }
        })
        .catch((e) => {
          if (!stopped) setError(e.message);
        });
    }, 250);
    return () => {
      stopped = true;
      clearTimeout(t);
    };
  }, [query, selected, identity.card.id]);
  async function load(id = selected) {
    const gen = generation.current;
    const r = await api(identity, "channel-info", { channel: id });
    const c = await verifyChannel(r.channel as Channel);
    if (c.id !== id) throw Error("Channel identity signature rejected.");
    if (!alive.current || gen !== generation.current) return;
    setChannel(c);
    setMembers(Array.isArray(r.members) ? r.members : []);
    if (c.visibility === "private" && c.state !== "active") {
      setPosts([]);
      setHidden(0);
      return;
    }
    if (
      c.visibility === "private" &&
      c.owner !== identity.card.id &&
      !contacts.some((p) => p.card.id === c.owner)
    )
      throw Error(
        "Add the channel owner as a contact before opening encrypted posts.",
      );
    const data = await api(identity, "channel-feed", { channel: id });
    const decoded: { post: ChannelPost; content: Content }[] = [];
    let bad = 0;
    // One bad post must not take down the feed: hide it and count it.
    for (const p of data.posts as ChannelPost[]) {
      try {
        if (p.channel !== id || !validPost(p, c.card))
          throw Error("Channel post signature rejected.");
        let content: Content;
        if (c.visibility === "public") {
          if (!p.content || p.packets) throw Error("Invalid public post.");
          validateContent(p.content);
          content = p.content;
        } else {
          const packet = p.packets?.find((e) => e.to === identity.card.id);
          if (!packet) continue;
          content = await decryptMessage(identity, c.card, packet);
          if (content.channel?.id !== id || content.channel.post !== p.id)
            throw Error("Encrypted channel context rejected.");
        }
        decoded.push({ post: p, content });
      } catch {
        bad++;
      }
    }
    if (alive.current && gen === generation.current) {
      setPosts(decoded);
      setHidden(bad);
    }
  }
  useEffect(() => {
    generation.current++;
    setChannel(null);
    setPosts([]);
    setHidden(0);
    setDraft("");
    setFile(undefined);
    pending.current = null;
    if (!selected) return;
    let stop = false,
      t: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        await load(selected);
      } catch (e) {
        if (!stop) setError((e as Error).message);
      }
      if (!stop) t = setTimeout(run, 5000);
    };
    void run();
    return () => {
      stop = true;
      generation.current++;
      clearTimeout(t);
    };
  }, [selected, identity.card.id, contacts]);
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const c = {
        id: crypto.randomUUID(),
        name: name.trim(),
        handle: handle.toLowerCase(),
        owner: identity.card.id,
        visibility,
      };
      await api(identity, "channel-create", {
        ...c,
        proof: sign(identity, channelBody(c)),
      });
      if (alive.current) {
        setCreating(false);
        setSelected(c.id);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function follow() {
    setBusy(true);
    try {
      await api(identity, "channel-follow", { channel: selected });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function approve(member: string) {
    setBusy(true);
    setError("");
    try {
      if (!contacts.some((c) => c.card.id === member))
        throw Error(
          "Add this subscriber as a contact before approving.",
        );
      await api(identity, "channel-member", {
        channel: selected,
        member,
        grant: sign(identity, accessBody(selected, member)),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(member: string) {
    if (
      !confirm(
        "Remove this member? They will stop receiving new private posts. Posts they already received stay readable to them.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(identity, "channel-remove", {
        channel: selected,
        member,
        proof: sign(identity, revokeBody(selected, member)),
      });
      noteDeparted("channel", selected, [member]);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    if (!confirm("Leave this channel? You will stop receiving new posts."))
      return;
    setBusy(true);
    setError("");
    try {
      await api(identity, "channel-leave", { channel: selected });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function publish(e: FormEvent) {
    e.preventDefault();
    if (!channel || !owner || busy || files.busy || (!draft.trim() && !file))
      return;
    setBusy(true);
    setError("");
    try {
      const content: Content = {
        text: draft.trim(),
        ...(file ? { file } : {}),
      };
      const roster =
        channel.visibility === "private"
          ? privateRecipients(identity, selected, members)
          : [];
      const key = JSON.stringify({
        channel: selected,
        content,
        members: roster.map((m) => m.id).sort(),
      });
      const cached = pending.current;
      let post: ChannelPost;
      if (cached?.key === key && Date.now() - cached.post.time < RETRY_WINDOW)
        post = cached.post;
      else {
        const id = crypto.randomUUID(),
          time = Date.now();
        if (channel.visibility === "public")
          post = signedPost(identity, {
            id,
            channel: selected,
            owner: identity.card.id,
            time,
            content,
          });
        else {
          const packets = [];
          for (const m of roster) {
            const card =
              m.id === identity.card.id
                ? identity.card
                : contacts.find((c) => c.card.id === m.id)?.card;
            if (!card)
              throw Error("Add every approved subscriber as a contact before posting.");
            packets.push(
              await encryptMessage(identity, card, {
                ...content,
                channel: { id: selected, post: id },
              }),
            );
          }
          post = signedPost(identity, {
            id,
            channel: selected,
            owner: identity.card.id,
            time,
            packets,
          });
        }
        pending.current = { key, post };
      }
      await api(identity, "channel-post", {
        channel: selected,
        post,
      });
      pending.current = null;
      setDraft("");
      setFile(undefined);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function attach(f?: File) {
    // Up to 32 KB inline; larger files are encrypted once and uploaded as one shared blob.
    await files.attach(f);
  }
  async function share() {
    const url = siteOrigin() + "/#channel=" + selected;
    try {
      if (navigator.share) await navigator.share({ title: channel?.name, url });
      else {
        await navigator.clipboard.writeText(url);
        setError("Channel link copied.");
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError")
        setError("Could not share the link.");
    }
  }
  const sideQuery = filter.trim().replace(/^@/, "").toLowerCase();
  return (
    <section className="channels-view">
      <header className="chat-header">
        <button
          className="icon-button"
          aria-label={selected ? "Back to channels" : "Back to chats"}
          onClick={() => {
            if (selected) {
              setSelected("");
              setError("");
            } else close();
          }}
        >
          <ArrowLeft size={20} />
        </button>
        <div className="group-heading">
          <strong>{channel?.name || "Channels"}</strong>
          <span>
            {channel
              ? "@" + channel.handle + " · " + channel.count + " subscribers"
              : "Find a voice worth following"}
          </span>
        </div>
        <div className="chat-actions">
          {selected ? (
            <>
              <button
                className="icon-button"
                aria-label="Share channel"
                onClick={() => void share()}
              >
                <Share2 size={19} />
              </button>
              {owner && (
                <button
                  className="icon-button"
                  aria-label="Manage subscribers"
                  onClick={() => setManage(!manage)}
                >
                  <Users size={19} />
                </button>
              )}
              {channel &&
                !owner &&
                (channel.state === "active" ||
                  channel.state === "pending") && (
                  <button
                    className="icon-button"
                    aria-label="Leave channel"
                    title="Leave channel"
                    disabled={busy}
                    onClick={() => void leave()}
                  >
                    <LogOut size={19} />
                  </button>
                )}
            </>
          ) : (
            <button className="primary" onClick={() => setCreating(!creating)}>
              <Plus size={17} />
              New channel
            </button>
          )}
        </div>
      </header>
      {error && (
        <div className="social-error" role="status">
          <span>{error}</span>
          <button aria-label="Dismiss" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {!selected ? (
        <div className="channel-directory">
          {creating && (
            <form className="channel-create" onSubmit={create}>
              <h2>Create a channel</h2>
              <label>
                Channel name
                <input
                  required
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="A name people will remember"
                />
              </label>
              <label>
                Channel username
                <input
                  required
                  minLength={4}
                  maxLength={24}
                  pattern="[a-z][a-z0-9_]{3,23}"
                  value={handle}
                  onChange={(e) =>
                    setHandle(
                      e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""),
                    )
                  }
                  placeholder="your_channel"
                />
              </label>
              <div className="visibility-options">
                <button
                  type="button"
                  aria-pressed={visibility === "public"}
                  onClick={() => setVisibility("public")}
                >
                  <Globe size={20} />
                  <strong>Public</strong>
                  <small>
                    Anyone on Quanto can read. Posts are not secret.
                  </small>
                </button>
                <button
                  type="button"
                  aria-pressed={visibility === "private"}
                  onClick={() => setVisibility("private")}
                >
                  <LockKeyhole size={20} />
                  <strong>Private</strong>
                  <small>
                    Discoverable name. Encrypted posts for approved members.
                  </small>
                </button>
              </div>
              {visibility === "private" && (
                <p className="small muted">
                  Private channels currently support 8 members. Verify each
                  subscriber before approval. New members receive future posts
                  only.
                </p>
              )}
              <button className="primary full" disabled={busy}>
                Create channel
              </button>
            </form>
          )}
          <div className="channel-intro">
            <Radio size={27} />
            <h2>Stay in the loop.</h2>
            <p>Updates, ideas, and communities you choose.</p>
          </div>
          <label className="channel-search">
            <Search size={19} />
            <input
              aria-label="Search channels"
              placeholder="Search channels or @username"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="channel-grid">
            {list.map((c) => (
              <button
                key={c.id}
                className="channel-card"
                onClick={() => setSelected(c.id)}
              >
                <span className="channel-mark">
                  {c.visibility === "private" ? <LockKeyhole /> : <Radio />}
                </span>
                <strong>{c.name}</strong>
                <span>@{c.handle}</span>
                <footer>
                  <small>
                    {c.visibility === "private"
                      ? "Private · approval required"
                      : "Public channel"}
                  </small>
                  {c.state === "active" ? (
                    <Check size={16} />
                  ) : (
                    <span>View</span>
                  )}
                </footer>
              </button>
            ))}
          </div>
          {!list.length && (
            <p className="channel-no-results">
              No channels here yet. Create the first one.
            </p>
          )}
        </div>
      ) : (
        <>
          {channel && (
            <div className="channel-privacy">
              {channel.visibility === "private" ? (
                <>
                  <LockKeyhole size={13} />
                  Encrypted posts · approved members only
                </>
              ) : (
                <>
                  <Globe size={13} />
                  Public posts · anyone on Quanto can read
                </>
              )}
            </div>
          )}
          {manage && owner && (
            <div className="channel-members">
              <h3>Subscribers</h3>
              {members.map((m) => (
                <div key={m.id}>
                  <span>
                    {m.id === identity.card.id
                      ? "You"
                      : contacts.find((c) => c.card.id === m.id)?.card.name ||
                        m.id.slice(0, 16) + "…"}
                    <small>{m.state}</small>
                  </span>
                  <span>
                    {m.state === "pending" && (
                      <button
                        disabled={busy}
                        className="secondary"
                        onClick={() => void approve(m.id)}
                      >
                        Approve
                      </button>
                    )}{" "}
                    {channel?.visibility === "private" &&
                      m.id !== identity.card.id &&
                      m.state !== "removed" && (
                        <button
                          disabled={busy}
                          className="secondary"
                          onClick={() => void remove(m.id)}
                        >
                          Remove
                        </button>
                      )}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="channel-feed">
            {channel?.visibility === "private" && channel.state !== "active" ? (
              <div className="channel-gate">
                <LockKeyhole size={36} />
                <h2>A private conversation, broadcast.</h2>
                <p>
                  The channel name is public. Posts stay encrypted for approved
                  subscribers.
                </p>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    channel.state === "pending" ||
                    channel.state === "removed"
                  }
                  onClick={() => void follow()}
                >
                  {channel.state === "pending"
                    ? "Access requested"
                    : channel.state === "removed"
                      ? "Access removed by the owner"
                      : "Request access"}
                </button>
              </div>
            ) : (
              <>
                {!!hidden && (
                  <div className="sync-error" role="status">
                    <span>
                      {hidden === 1
                        ? "1 post failed verification and was hidden."
                        : hidden + " posts failed verification and were hidden."}
                    </span>
                  </div>
                )}
                {posts.map(({ post, content }) => (
                  <article className="channel-post" key={post.id}>
                    <MessageActions content={content} onForward={onForward} />
                    {content.forwarded && (
                      <span className="forward-label">Forwarded</span>
                    )}
                    <header>
                      <span className="channel-mark">
                        <Radio size={18} />
                      </span>
                      <div>
                        <strong>{channel?.name}</strong>
                        <time>
                          {new Date(post.time).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                      </div>
                    </header>
                    {content.file && <MessageFile file={content.file} />}
                    <p>{content.text}</p>
                  </article>
                ))}
                {!posts.length && (
                  <div className="channel-gate">
                    <Radio size={36} />
                    <h2>No posts yet.</h2>
                    <p>
                      {owner
                        ? "Publish your first update below."
                        : "New updates will appear here."}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
          {channel &&
            !owner &&
            channel.visibility === "public" &&
            channel.state !== "active" && (
              <div className="channel-join">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => void follow()}
                >
                  Follow channel
                </button>
              </div>
            )}
          {owner && (
            <>
              {file && (
                <div className="group-roster">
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
                onSubmit={publish}
                {...pasteToAttach((f) => void attach(f))}
              >
                <Reactions
                  disabled={busy}
                  onEmoji={(e) =>
                    insertEmoji(input.current, draft, e, 3000, setDraft)
                  }
                  onFile={(f) => void attach(f)}
                />
                <label
                  className="icon-button"
                  title="Attach a file up to 100 MB"
                >
                  <Paperclip />
                  <input
                    aria-label="Channel attachment"
                    type="file"
                    hidden
                    disabled={busy}
                    onChange={(e) => {
                      void attach(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
                <textarea
                  ref={input}
                  aria-label="Channel post"
                  placeholder={
                    channel?.visibility === "public"
                      ? "Write a public update…"
                      : "Write an encrypted update…"
                  }
                  maxLength={3000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={busy}
                />
                <button
                  className="primary"
                  disabled={busy || files.busy || (!draft.trim() && !file)}
                  aria-label="Publish channel post"
                >
                  <Send size={19} />
                </button>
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
                Your channels <b>{mine?.length ?? 0}</b>
              </span>
              <Radio size={15} />
            </div>
            <div className="conversations side-rows">
              {(mine || [])
                .filter(
                  (c) =>
                    !sideQuery ||
                    (c.name + " " + c.handle).toLowerCase().includes(sideQuery),
                )
                .map((c) => (
                  <button
                    key={c.id}
                    className={
                      "group-row side-channel" +
                      (selected === c.id ? " selected" : "")
                    }
                    onClick={() => {
                      setSelected(c.id);
                      setError("");
                    }}
                  >
                    <span className="group-avatar">
                      {c.visibility === "private" ? (
                        <LockKeyhole size={18} />
                      ) : (
                        <Radio size={18} />
                      )}
                    </span>
                    <span>
                      <strong>{c.name}</strong>
                      <small>
                        @{c.handle}
                        {c.owner === identity.card.id ? " · yours" : ""}
                      </small>
                    </span>
                  </button>
                ))}
              {mine && !mine.length && (
                <p className="side-empty">
                  Channels you follow or create show up here.
                </p>
              )}
            </div>
          </>,
          sideSlot,
        )}
    </section>
  );
}
