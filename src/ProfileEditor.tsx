import { useRef, useState } from "react";
import { Camera, Check } from "lucide-react";
import { updateProfile, type Identity } from "./crypto";
export default function ProfileEditor({
  identity,
  save,
}: {
  identity: Identity;
  save: (i: Identity) => Promise<void>;
}) {
  const [name, setName] = useState(identity.card.name),
    [handle, setHandle] = useState(identity.card.handle || ""),
    [avatar, setAvatar] = useState(identity.card.avatar),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function photo(file?: File) {
    if (!file) return;
    setError("");
    try {
      if (
        file.size > 10000000 ||
        !["image/jpeg", "image/png", "image/webp"].includes(file.type)
      )
        throw Error("Choose a JPG, PNG or WebP photo under 10 MB.");
      const bitmap = await createImageBitmap(file);
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const ctx = c.getContext("2d")!;
      const side = Math.min(bitmap.width, bitmap.height);
      ctx.drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        128,
        128,
      );
      bitmap.close();
      let result = "";
      for (const quality of [0.8, 0.6, 0.4, 0.2]) {
        result = c.toDataURL("image/jpeg", quality);
        if (result.length <= 12000) break;
      }
      if (result.length > 12000) throw Error("Choose a simpler photo.");
      setAvatar(result);
      setSaved(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      await save(
        await updateProfile(identity, {
          name: name.trim(),
          handle: handle.trim().toLowerCase().replace(/^@/, "") || undefined,
          avatar,
        }),
      );
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const initials =
    name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?";
  return (
    <div className="pe">
      <div className="pe-photo">
        <button
          type="button"
          className="me-avatar"
          onClick={() => input.current?.click()}
          aria-label="Choose profile photo"
        >
          {avatar ? <img src={avatar} alt="Your profile" /> : <span>{initials}</span>}
          <i>
            <Camera size={15} />
          </i>
        </button>
        <div className="pe-photo-actions">
          <button type="button" onClick={() => input.current?.click()}>
            {avatar ? "Change photo" : "Set a photo"}
          </button>
          {avatar && (
            <button
              type="button"
              className="pe-remove"
              onClick={() => {
                setAvatar(undefined);
                setSaved(false);
              }}
            >
              Remove
            </button>
          )}
        </div>
      </div>
      <input
        ref={input}
        type="file"
        hidden
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => {
          void photo(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="st-group st-fields">
        <label>
          <span>Name</span>
          <input
            value={name}
            maxLength={40}
            aria-label="Display name"
            placeholder="Your name"
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label>
          <span>Username</span>
          <span className="pe-at">
            <b>@</b>
            <input
              value={handle}
              maxLength={24}
              aria-label="Username"
              disabled={!!identity.card.handle}
              placeholder="yourname"
              onChange={(e) => {
                setHandle(
                  e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""),
                );
                setSaved(false);
              }}
            />
          </span>
        </label>
      </div>
      <p className="st-note">
        {identity.card.handle
          ? "Usernames are permanent in this version. "
          : "A username lets people find you. "}
        Your photo, name and any linked wallet are public.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="primary full"
        disabled={busy || !name.trim()}
        onClick={() => void submit()}
      >
        {saved ? (
          <>
            <Check size={17} />
            Saved
          </>
        ) : busy ? (
          "Saving…"
        ) : (
          "Save"
        )}
      </button>
    </div>
  );
}
