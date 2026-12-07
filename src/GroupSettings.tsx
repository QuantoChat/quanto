import type { HTMLAttributes } from "react";
import { Pin as PinMark } from "lucide-react";
import { useState, type CSSProperties, type FormEvent } from "react";
import { LogOut, Pencil, Trash2, UserPlus } from "lucide-react";
import { api } from "./api";
import { sign, type Contact, type Identity } from "./crypto";
import { Dialog } from "./MessageBits";
import { MuteButton } from "./Notifications";
import { useChatMute } from "./push";
import {
  GROUP_MAX,
  groupCards,
  groupDeleteBody,
  groupRole,
  updateRoster,
  type Group,
} from "./social";
import { clockLabel, type Preview } from "./groupRoster";
import "./group-settings.css";

const hue = (id: string) =>
  [...id.slice(0, 12)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 17);
const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] || "")
    .join("")
    .toUpperCase() || "#";

export function GroupAvatar({
  g,
  big,
}: {
  g: Pick<Group, "id" | "name">;
  big?: boolean;
}) {
  return (
    <span
      className={"group-avatar gs-avatar" + (big ? " big" : "")}
      style={{ "--gs-hue": hue(g.id) } as CSSProperties}
      aria-hidden="true"
    >
      {initials(g.name)}
    </span>
  );
}

/** One row of the group list: avatar, name, newest message preview, time and size. */
export function GroupRow({
  g,
  me,
  preview,
  nameOf,
  onOpen,
  unread,
  pinned,
  extraClass = "",
  rowProps,
}: {
  g: Group;
  me: string;
  preview?: Preview;
  nameOf: (id: string) => string;
  onOpen: () => void;
  unread?: boolean;
  pinned?: boolean;
  extraClass?: string;
  rowProps?: HTMLAttributes<HTMLButtonElement>;
}) {
  const state = g.members.find((m) => m.id === me)?.state,
    count = g.members.filter((m) => m.state === "active").length,
    time = preview?.time || g.last?.time || 0;
  const line =
    state === "invited"
      ? "Invitation · tap to review"
      : preview?.text
        ? (preview.from === me ? "You" : nameOf(preview.from)) + ": " + preview.text
        : g.about || "No messages yet";
  return (
    <button
      {...rowProps}
      className={"group-row gs-row" + (pinned ? " pinned" : "") + extraClass}
      onClick={onOpen}
    >
      <GroupAvatar g={g} />
      <span>
        <strong>{g.name}</strong>
        <small className={state === "invited" ? "gs-invite" : ""}>{line}</small>
      </span>
      <span className="gs-row-meta">
        {!!time && <time>{clockLabel(time)}</time>}
        <small>
          {unread && <i className="unread-dot" aria-label="New messages" />}
          {pinned && !unread && (
            <PinMark className="pin-mark" size={13} aria-label="Pinned" />
          )}
          {count} {count === 1 ? "member" : "members"}
        </small>
      </span>
    </button>
  );
}

const ROLE_ORDER = { owner: 0, admin: 1, member: 2 } as const;
const STATE_ORDER = { active: 0, invited: 1, left: 2 } as const;

/** Group info and management. Every change is a new roster signed by the owner or an admin. */
export default function GroupSettings({
  identity,
  group,
  contacts,
  candidates,
  refresh,
  leave,
  deleted,
  close,
}: {
  identity: Identity;
  group: Group;
  /** Every card known for this group (contacts plus fetched member cards). */
  contacts: Contact[];
  /** Contacts that can be invited. */
  candidates: Contact[];
  refresh: () => Promise<Group[]>;
  leave: () => void;
  deleted: () => void;
  close: () => void;
}) {
  const me = identity.card.id,
    role = groupRole(group, me),
    manage = role !== "member",
    mute = useChatMute(identity, group.id);
  const [editing, setEditing] = useState(false),
    [name, setName] = useState(group.name),
    [about, setAbout] = useState(group.about || ""),
    [adding, setAdding] = useState(false),
    [picked, setPicked] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [note, setNote] = useState("");
  const nameOf = (id: string) =>
    id === me
      ? "You"
      : contacts.find((c) => c.card.id === id)?.card.name || "Member " + id.slice(0, 6);
  const joined = group.members.filter((m) => m.state === "active").length,
    pending = group.members.filter((m) => m.state === "invited").length,
    room = GROUP_MAX - group.members.length,
    inGroup = new Set(group.members.map((m) => m.id)),
    addable = candidates.filter((c) => !inGroup.has(c.card.id) && c.card.id !== me);
  const people = [...group.members].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      ROLE_ORDER[groupRole(group, a.id)] - ROLE_ORDER[groupRole(group, b.id)] ||
      nameOf(a.id).localeCompare(nameOf(b.id)),
  );

  async function change(
    make: (g: Group) => Parameters<typeof updateRoster>[2],
    done: string,
  ) {
    if (busy) return false;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const latest = (await refresh()).find((r) => r.id === group.id);
      if (!latest) throw Error("This group is no longer available.");
      // Verify the roster we are about to build on, so a relay cannot slip members into it.
      groupCards(latest, identity, contacts);
      await api(identity, "group-update", updateRoster(identity, latest, make(latest)));
      await refresh();
      setNote(done);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (await change(() => ({ name, about }), "Group details saved.")) setEditing(false);
  }
  async function add() {
    const ids = picked;
    if (
      await change(
        (g) => ({ members: [...g.members.map((m) => m.id), ...ids] }),
        ids.length === 1 ? "Invitation sent." : ids.length + " invitations sent.",
      )
    ) {
      setPicked([]);
      setAdding(false);
    }
  }
  function remove(id: string) {
    if (!confirm(`Remove ${nameOf(id)} from this group? They stop receiving new messages.`))
      return;
    void change(
      (g) => ({ members: g.members.map((m) => m.id).filter((x) => x !== id) }),
      nameOf(id) + " was removed.",
    );
  }
  function setAdmin(id: string, on: boolean) {
    void change(
      (g) => ({
        admins: on
          ? [...(g.admins || []), id]
          : (g.admins || []).filter((x) => x !== id),
      }),
      on ? nameOf(id) + " is now an admin." : nameOf(id) + " is no longer an admin.",
    );
  }
  async function destroy() {
    if (
      !confirm(
        "Delete this group for everyone? All members lose it and its stored messages. This cannot be undone.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(identity, "group-delete", {
        room: group.id,
        proof: sign(identity, groupDeleteBody(group.id)),
      });
      await refresh();
      deleted();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Dialog title="Group info" close={close}>
      <div className="gs">
        <section className="gs-head">
          <GroupAvatar g={group} big />
          {editing ? (
            <form className="gs-edit" onSubmit={save}>
              <label>
                Name
                <input
                  required
                  maxLength={60}
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label>
                Description
                <textarea
                  maxLength={300}
                  rows={3}
                  value={about}
                  disabled={busy}
                  placeholder="What is this group for?"
                  onChange={(e) => setAbout(e.target.value)}
                />
              </label>
              <div className="gs-actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setName(group.name);
                    setAbout(group.about || "");
                  }}
                >
                  Cancel
                </button>
                <button className="primary" disabled={busy || !name.trim()}>
                  {busy ? "Saving…" : "Save"}
                </button>
              </div>
            </form>
          ) : (
            <div className="gs-title">
              <h3>{group.name}</h3>
              <p className="gs-count">
                {joined} {joined === 1 ? "member" : "members"}
                {pending ? ` · ${pending} invited` : ""}
              </p>
              {group.about && <p className="gs-about">{group.about}</p>}
              {manage && (
                <button
                  className="gs-link"
                  onClick={() => {
                    setName(group.name);
                    setAbout(group.about || "");
                    setEditing(true);
                  }}
                >
                  <Pencil size={14} /> Edit name and description
                </button>
              )}
            </div>
          )}
        </section>

        {mute.available && (
          <section className="gs-row-line">
            <span>
              <strong>Notifications</strong>
              <small>{mute.muted ? "Muted for this account." : "Mute pushes from this group."}</small>
            </span>
            <MuteButton identity={identity} chat={group.id} />
          </section>
        )}

        {(error || note) && (
          <p className={error ? "gs-error" : "gs-note"} role={error ? "alert" : "status"}>
            {error || note}
          </p>
        )}

        <section>
          <div className="gs-section-head">
            <h4>
              Members <span>{group.members.length}/{GROUP_MAX}</span>
            </h4>
            {manage && (
              <button
                className="gs-link"
                disabled={busy || room <= 0}
                onClick={() => setAdding(!adding)}
              >
                <UserPlus size={15} /> Add members
              </button>
            )}
          </div>
          {adding && (
            <div className="gs-add">
              {!addable.length ? (
                <p className="small muted">
                  Everyone in your contacts is already here. Add people from Chats first.
                </p>
              ) : (
                <div className="group-picks">
                  {addable.map((c) => (
                    <label className="checkbox" key={c.card.id}>
                      <input
                        type="checkbox"
                        disabled={
                          busy || (!picked.includes(c.card.id) && picked.length >= room)
                        }
                        checked={picked.includes(c.card.id)}
                        onChange={(e) =>
                          setPicked((old) =>
                            e.target.checked
                              ? [...old, c.card.id]
                              : old.filter((id) => id !== c.card.id),
                          )
                        }
                      />
                      {c.card.name}
                    </label>
                  ))}
                </div>
              )}
              <div className="gs-actions">
                <button
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    setAdding(false);
                    setPicked([]);
                  }}
                >
                  Cancel
                </button>
                <button
                  className="primary"
                  disabled={busy || !picked.length}
                  onClick={() => void add()}
                >
                  {busy ? "Inviting…" : picked.length > 1 ? `Invite ${picked.length}` : "Invite"}
                </button>
              </div>
              <p className="small muted">
                They get an invitation and only see messages sent after they accept.
              </p>
            </div>
          )}
          <ul className="gs-members">
            {people.map((m) => {
              const r = groupRole(group, m.id),
                canRemove =
                  m.state !== "left" &&
                  m.id !== me &&
                  m.id !== group.owner &&
                  (role === "owner" || (role === "admin" && r === "member")),
                canPromote = role === "owner" && m.id !== me && m.state === "active";
              return (
                <li key={m.id} className={m.state === "left" ? "gone" : ""}>
                  <span className="gs-member-avatar" aria-hidden="true">
                    {initials(m.id === me ? identity.card.name : nameOf(m.id))}
                  </span>
                  <span className="gs-member-name">
                    <strong>{nameOf(m.id)}</strong>
                    <small>
                      {m.state === "invited"
                        ? "invited · hasn’t joined yet"
                        : m.state === "left"
                          ? "left the group"
                          : r === "member"
                            ? "member"
                            : ""}
                      {r !== "member" && m.state !== "left" && (
                        <span className={"gs-badge " + r}>{r}</span>
                      )}
                    </small>
                  </span>
                  {(canPromote || canRemove) && (
                    <span className="gs-member-actions">
                      {canPromote && (
                        <button
                          className="gs-mini"
                          disabled={busy}
                          onClick={() => setAdmin(m.id, r !== "admin")}
                        >
                          {r === "admin" ? "Remove admin" : "Make admin"}
                        </button>
                      )}
                      {canRemove && (
                        <button
                          className="gs-mini danger"
                          disabled={busy}
                          aria-label={"Remove " + nameOf(m.id)}
                          onClick={() => remove(m.id)}
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="small muted gs-fine">
            {role === "owner"
              ? "You own this group. Admins you appoint can rename it and add or remove members."
              : role === "admin"
                ? "You’re an admin: you can rename the group and add or remove members."
                : "Only the owner and admins can change this group."}{" "}
            Every change is signed by whoever made it, and members check that signature. The relay
            can see the group name, description and member list.
          </p>
        </section>

        <section className="gs-danger">
          {role === "owner" ? (
            <button className="gs-wide danger" disabled={busy} onClick={() => void destroy()}>
              <Trash2 size={16} /> Delete group
            </button>
          ) : (
            <button className="gs-wide danger" disabled={busy} onClick={leave}>
              <LogOut size={16} /> Leave group
            </button>
          )}
        </section>
      </div>
    </Dialog>
  );
}
