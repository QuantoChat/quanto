import { useEffect, useState } from "react";
import { ChevronRight, Search, RefreshCw } from "lucide-react";
import { api } from "./api";
import {
  validateCard,
  sanitizeName,
  type Card,
  type Identity,
} from "./crypto";
/** Unsigned search hint from the relay. The signed card is fetched and checked on open. */
type Person = { id: string; name: string; handle: string; avatar?: string };
function person(p: any): Person[] {
  if (
    !p ||
    typeof p.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.id) ||
    typeof p.handle !== "string" ||
    !/^[a-z][a-z0-9_]{3,23}$/.test(p.handle) ||
    typeof p.name !== "string" ||
    !p.name.trim() ||
    p.name.length > 40
  )
    return [];
  const avatar =
    typeof p.avatar === "string" &&
    p.avatar.length <= 12000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(p.avatar)
      ? p.avatar
      : undefined;
  return [{ id: p.id, name: sanitizeName(p.name), handle: p.handle, avatar }];
}
export default function PeopleSearch({
  identity,
  query,
  onSelect,
}: {
  identity: Identity;
  query: string;
  onSelect: (card: Card) => void;
}) {
  const term = query.trim().replace(/^@/, "");
  const [result, setResult] = useState<{
    query: string;
    people: Person[];
    error: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [opening, setOpening] = useState(""),
    [openError, setOpenError] = useState("");
  useEffect(() => {
    if (term.length < 2) return;
    let cancelled = false;
    const timeout = setTimeout(async () => {
      try {
        const response = await api(identity, "people-search", { query: term });
        if (!Array.isArray(response.people) || response.people.length > 20)
          throw Error("Invalid search response.");
        const people = response.people.flatMap(person);
        if (!cancelled) setResult({ query: term, people, error: "" });
      } catch (e) {
        if (!cancelled)
          setResult({ query: term, people: [], error: (e as Error).message });
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [term, identity.card.id, retry]);
  useEffect(() => setOpenError(""), [term]);
  // Fetch the signed card for the username and require it to match the search result.
  async function open(p: Person) {
    setOpening(p.id);
    setOpenError("");
    try {
      const card = await validateCard(
        (await api(identity, "contact", { id: "@" + p.handle })).card,
      );
      if (card.id !== p.id || card.handle !== p.handle)
        throw Error(
          "@" + p.handle + " did not match this search result. It was not opened.",
        );
      onSelect(card);
    } catch (e) {
      setOpenError((e as Error).message);
    } finally {
      setOpening("");
    }
  }
  if (!query.trim()) return null;
  const current = result?.query === term ? result : null;
  return (
    <section className="people-search" aria-label="People search results">
      <h3>
        <Search size={14} />
        People on Quanto
      </h3>
      <p className="people-search-status" role="status">
        {term.length < 2
          ? "Type at least 2 characters to find a name or @username."
          : openError
            ? openError
            : !current
              ? "Searching people…"
              : current.error
                ? current.error
                : current.people.length
                  ? "Public profiles · select someone to connect"
                  : `No people found for “${term}”. Try their @username.`}
      </p>
      {current?.error && (
        <button
          className="text-button"
          onClick={() => {
            setResult(null);
            setRetry((v) => v + 1);
          }}
        >
          <RefreshCw size={14} /> Try again
        </button>
      )}
      {current?.people.map((p) => (
        <button
          className="people-result"
          key={p.id}
          disabled={!!opening}
          onClick={() => void open(p)}
          aria-label={`Open ${p.name}, @${p.handle}`}
        >
          {p.avatar ? (
            <img className="people-avatar" src={p.avatar} alt="" />
          ) : (
            <span className="people-avatar" aria-hidden="true">
              {p.name.slice(0, 2).toUpperCase()}
            </span>
          )}
          <span className="people-result-name">
            <strong>{p.name}</strong>
            <span>@{p.handle}</span>
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </section>
  );
}
