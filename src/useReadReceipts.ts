import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "./api";
import {
  sign,
  verify,
  type Identity,
  type Contact,
  type Envelope,
} from "./crypto";
export function useReadReceipts(
  identity: Identity | undefined,
  contacts: Contact[],
  selected: string | null,
  messages: { envelope: Envelope }[],
  scroll: RefObject<HTMLDivElement | null>,
) {
  // Verified receipts, keyed by reader. A receipt only marks my messages sent to that reader.
  const [receipts, setReceipts] = useState<Map<string, Set<string>>>(
    new Map(),
  );
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!identity) return;
    let stopped = false,
      cursor = 0,
      t: ReturnType<typeof setTimeout>;
    setReceipts(new Map());
    sent.current.clear();
    const run = async () => {
      try {
        const r = await api(identity, "read-receipts", { after: cursor });
        for (const receipt of r.receipts) {
          if (stopped) return;
          cursor = Math.max(cursor, receipt.seq);
          const peer = contacts.find((c) => c.card.id === receipt.reader);
          if (
            receipt.peer !== identity.card.id ||
            !peer ||
            peer.card.id === identity.card.id ||
            !Array.isArray(receipt.ids) ||
            receipt.ids.length > 100
          )
            continue;
          const { reader, ids, time } = receipt;
          if (
            verify(
              peer.card,
              {
                domain: "quanto.read.v1",
                reader,
                peer: receipt.peer,
                ids,
                time,
              },
              receipt.proof,
            )
          )
            setReceipts((old) => {
              const next = new Map(old);
              next.set(
                reader,
                new Set([
                  ...(old.get(reader) || []),
                  ...ids.filter((id: unknown) => typeof id === "string"),
                ]),
              );
              return next;
            });
        }
      } catch {}
      if (!stopped) t = setTimeout(run, 3000);
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(t);
    };
  }, [identity?.card.id, contacts]);
  useEffect(() => {
    if (!identity || !selected || selected === identity.card.id) return;
    const peer = contacts.find((c) => c.card.id === selected);
    if (!peer) return;
    let stopped = false,
      working = false;
    const check = async () => {
      if (
        stopped ||
        working ||
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        !scroll.current
      )
        return;
      const box = scroll.current.getBoundingClientRect();
      const ids = messages
        .filter(
          (m) =>
            m.envelope.from === selected &&
            m.envelope.to === identity.card.id &&
            !sent.current.has(m.envelope.id),
        )
        .filter((m) => {
          const el = scroll.current!.querySelector(
            '[data-message-id="' + m.envelope.id + '"]',
          );
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.top < box.bottom - 16 && r.bottom > box.top + 16;
        })
        .slice(0, 100)
        .map((m) => m.envelope.id);
      if (!ids.length) return;
      working = true;
      try {
        const body = {
          domain: "quanto.read.v1",
          reader: identity.card.id,
          peer: selected,
          ids,
          time: Date.now(),
        };
        await api(identity, "read", {
          reader: body.reader,
          peer: selected,
          ids,
          time: body.time,
          proof: sign(identity, body),
        });
        if (!stopped) ids.forEach((id) => sent.current.add(id));
      } catch {
      } finally {
        working = false;
      }
    };
    const t = setInterval(() => void check(), 2000);
    void check();
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [identity?.card.id, selected, messages, contacts, scroll]);
  return useMemo(() => {
    const read = new Set<string>();
    if (!identity) return read;
    for (const m of messages)
      if (
        m.envelope.from === identity.card.id &&
        m.envelope.to !== identity.card.id &&
        receipts.get(m.envelope.to)?.has(m.envelope.id)
      )
        read.add(m.envelope.id);
    return read;
  }, [identity?.card.id, messages, receipts]);
}
