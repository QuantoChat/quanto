import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  Copy,
  KeyRound,
  LogOut,
  Pencil,
  QrCode,
  Share2,
  ShieldCheck,
  Wallet,
  WalletCards,
  X,
} from "lucide-react";
import { encode } from "uqr";
import type { Identity } from "./crypto";
import "./settings.css";

export type SettingsPage =
  | "edit"
  | "share"
  | "privacy"
  | "notifications"
  | "payments"
  | "wallet"
  | "security";
const TITLES: Record<SettingsPage, string> = {
  edit: "Edit profile",
  share: "Share my contact",
  privacy: "Privacy",
  notifications: "Notifications & sounds",
  payments: "Payments",
  wallet: "Ethereum wallet",
  security: "Password & backup",
};

/** Fingerprint in short readable groups, e.g. 3F9A · 21C0 · 7B44. */
const shortId = (id: string) =>
  id.slice(0, 12).toUpperCase().match(/.{4}/g)!.join(" · ");

/**
 * Your profile and settings, Telegram-style: a profile header, then one row per
 * area that opens its own page. App supplies each page's contents.
 */
export function SettingsSheet({
  identity,
  online,
  pages,
  values,
  error,
  onLock,
  close,
}: {
  identity: Identity;
  online: boolean;
  pages: Partial<Record<SettingsPage, ReactNode>>;
  /** Short state shown on the right of a row ("Everyone", "Not linked"…). */
  values: Partial<Record<SettingsPage, string>>;
  error: string;
  onLock: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<SettingsPage | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [page]);
  const card = identity.card;
  const row = (p: SettingsPage, icon: ReactNode, sub?: string) =>
    pages[p] !== undefined && pages[p] !== null ? (
      <button type="button" className="st-row" onClick={() => setPage(p)}>
        <span className="st-icon">{icon}</span>
        <span className="st-label">
          {TITLES[p]}
          {sub && <small>{sub}</small>}
        </span>
        {values[p] && <span className="st-value">{values[p]}</span>}
        <ChevronRight size={17} className="st-chevron" />
      </button>
    ) : null;
  return (
    <dialog
      ref={ref}
      className="settings-sheet"
      aria-label={page ? TITLES[page] : "Settings"}
      onCancel={(e) => {
        // Esc on a sub-page goes back first.
        if (page) {
          e.preventDefault();
          setPage(null);
        } else close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <header className="st-head">
        {page ? (
          <button
            type="button"
            className="st-back"
            onClick={() => setPage(null)}
            aria-label="Back to settings"
          >
            <ChevronLeft size={20} />
            Settings
          </button>
        ) : (
          <span className="st-spacer" />
        )}
        <h2>{page ? TITLES[page] : "Settings"}</h2>
        <button
          type="button"
          className="st-close"
          aria-label="Close settings"
          onClick={close}
        >
          <X size={19} />
        </button>
      </header>
      <div className="st-body" ref={body}>
        {page ? (
          <div className="st-page" key={page}>
            {pages[page]}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
        ) : (
          <div className="st-page st-home" key="home">
            <section className="me-hero">
              <button
                type="button"
                className="me-avatar"
                onClick={() => setPage("edit")}
                aria-label="Change profile photo"
              >
                {card.avatar ? (
                  <img src={card.avatar} alt="" />
                ) : (
                  <span>{initials(card.name)}</span>
                )}
                <i>
                  <Pencil size={13} />
                </i>
              </button>
              <h3>{card.name}</h3>
              <p className="me-meta">
                {card.handle && <span>@{card.handle}</span>}
                <span className={online ? "me-online" : "me-offline"}>
                  {online ? "online" : "reconnecting…"}
                </span>
              </p>
              <p className="me-id" title={card.id}>
                <ShieldCheck size={13} /> {shortId(card.id)}
              </p>
              <div className="me-actions">
                <button type="button" onClick={() => setPage("edit")}>
                  <Pencil size={17} />
                  Edit
                </button>
                <button type="button" onClick={() => setPage("share")}>
                  <QrCode size={17} />
                  QR code
                </button>
              </div>
            </section>
            <div className="st-group">
              {row("edit", <Pencil size={17} />, "Name, username, photo")}
              {row("share", <Share2 size={17} />, "QR code and invite link")}
              {row("wallet", <Wallet size={17} />)}
            </div>
            <div className="st-group">
              {row("privacy", <ShieldCheck size={17} />, "Who can message me, last seen")}
              {row("notifications", <Bell size={17} />)}
              {row("payments", <WalletCards size={17} />, "Send crypto in chats")}
              {row("security", <KeyRound size={17} />, "Change password, download backup")}
            </div>
            <div className="st-group">
              <button
                type="button"
                className="st-row st-danger"
                onClick={onLock}
              >
                <span className="st-icon">
                  <LogOut size={17} />
                </span>
                <span className="st-label">Log out of this device</span>
              </button>
            </div>
            <p className="st-foot">
              Quanto · post-quantum end-to-end encryption
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    (parts[0]?.[0] || "?") + (parts.length > 1 ? parts.at(-1)![0] : "")
  ).toUpperCase();
}

/** An on/off switch row. */
export function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="st-toggle">
      <span className="st-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <i aria-hidden="true" />
    </label>
  );
}

/** One option of a pick-one list, with a check on the chosen one. */
export function Choice({
  name,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className={"st-choice" + (checked ? " on" : "")}>
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span className="st-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <i aria-hidden="true" />
    </label>
  );
}

/** Share page: QR code of the contact link, plus copy/share and other apps. */
export function SharePage({
  name,
  link,
  share,
  copy,
  extras,
}: {
  name: string;
  link: string;
  share: () => void;
  copy: (text: string) => void;
  extras: ReactNode;
}) {
  const qr = useMemo(() => {
    try {
      const { data, size } = encode(link, { ecc: "M", border: 1 });
      let d = "";
      data.forEach((row, y) =>
        row.forEach((on, x) => {
          if (on) d += `M${x} ${y}h1v1h-1z`;
        }),
      );
      return { d, size };
    } catch {
      return null;
    }
  }, [link]);
  const enc = encodeURIComponent;
  return (
    <div className="share-page">
      {qr && (
        <figure className="share-qr">
          <svg
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            role="img"
            aria-label={"QR code to add " + name + " on Quanto"}
            shapeRendering="crispEdges"
          >
            <path d={qr.d} />
          </svg>
          <figcaption>
            Scan with a phone camera to add <strong>{name}</strong>
          </figcaption>
        </figure>
      )}
      <div className="share-link">
        <code>{link.replace(/^https?:\/\//, "")}</code>
        <button
          type="button"
          aria-label="Copy link"
          onClick={() => copy(link)}
        >
          <Copy size={16} />
        </button>
      </div>
      <button type="button" className="primary full" onClick={share}>
        <Share2 size={17} /> Share invite link
      </button>
      <div className="share-apps">
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={"https://t.me/share/url?url=" + enc(link)}
        >
          Telegram
        </a>
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={"https://wa.me/?text=" + enc("Add me on Quanto: " + link)}
        >
          WhatsApp
        </a>
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={
            "https://twitter.com/intent/tweet?text=" +
            enc("Find me on Quanto") +
            "&url=" +
            enc(link)
          }
        >
          X
        </a>
      </div>
      <p className="st-note">
        Opening the link takes your friend straight to your contact check.
      </p>
      {extras}
    </div>
  );
}
