import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Wallet as WalletIcon,
} from "lucide-react";
import { isAddress as viemIsAddress } from "viem";
import { base58 } from "@scure/base";
import { api } from "../api";
import { Dialog } from "../MessageBits";
import type { Content, Envelope, Identity } from "../crypto";
import {
  CHAINS,
  CHAIN_IDS,
  assetOf,
  isAddress,
  short,
  toUnits,
  type Asset,
  type ChainId,
} from "./chains";
import { payText, validatePay, type Pay } from "./types";
import { FINAL, claimKey, payTag, verifyPayment, type Bind, type Rpc, type Status } from "./verify";
import {
  evmAccount,
  evmWallets,
  mobile,
  openIn,
  sendEvm,
  sendSol,
  solAccount,
  solWallets,
  walletError,
  type Wallet,
} from "./wallets";
import "./payments.css";

type Msg = { envelope: Envelope; content: Content; pending?: boolean };
const rpcFor =
  (identity: Identity, chain: ChainId): Rpc =>
  async (method, params) =>
    (await api(identity, "chain-rpc", { chain, method, params })).result;

// ---- This device's receive addresses (kept in this browser only).
type Payout = { evm?: string; sol?: string };
const payoutKey = (me: string) => "quanto.payout." + me;
export function loadPayout(me: string): Payout {
  try {
    const p = JSON.parse(localStorage.getItem(payoutKey(me)) || "{}");
    return {
      ...(typeof p.evm === "string" && isAddress("base", p.evm) ? { evm: p.evm } : {}),
      ...(typeof p.sol === "string" && isAddress("sol", p.sol) ? { sol: p.sol } : {}),
    };
  } catch {
    return {};
  }
}
const savePayout = (me: string, p: Payout) => {
  try {
    localStorage.setItem(payoutKey(me), JSON.stringify(p));
  } catch {}
};
const familyOf = (c: ChainId) => CHAINS[c].family;
/** Address typed by a person: EVM mixed-case must pass its checksum; Solana must decode to 32 bytes. */
function checked(chain: ChainId, a: string) {
  if (!isAddress(chain, a)) return false;
  if (familyOf(chain) === "evm") return viemIsAddress(a, { strict: true });
  try {
    return base58.decode(a).length === 32;
  } catch {
    return false;
  }
}

async function findWallets(c: ChainId): Promise<Wallet[]> {
  return familyOf(c) === "sol" ? solWallets() : evmWallets();
}
async function walletAddress(w: Wallet): Promise<string> {
  return w.kind === "sol" ? (await solAccount(w)).address : evmAccount(w);
}

function Copyable({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="pay-copy"
      aria-label={label || "Copy address"}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      <Copy size={13} /> {done ? "Copied" : "Copy"}
    </button>
  );
}

function NoWallet({ chain }: { chain: ChainId }) {
  const sol = familyOf(chain) === "sol";
  return (
    <div className="pay-nowallet">
      <p>
        No {sol ? "Solana" : "EVM"} wallet found in this browser.{" "}
        {mobile()
          ? "Open Quanto inside your wallet app's browser, then log in there:"
          : `Install ${sol ? "Phantom, Solflare or Backpack" : "MetaMask, Rabby or Coinbase Wallet"} and reload.`}
      </p>
      {mobile() && (
        <div className="pay-row">
          {!sol && (
            <a className="secondary" href={openIn.metamask()}>
              Open in MetaMask
            </a>
          )}
          {sol && (
            <a className="secondary" href={openIn.phantom()}>
              Open in Phantom
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function WalletPicker({
  chain,
  value,
  onChange,
}: {
  chain: ChainId;
  value: Wallet | null;
  onChange: (w: Wallet | null) => void;
}) {
  const [list, setList] = useState<Wallet[] | null>(null);
  useEffect(() => {
    let live = true;
    setList(null);
    void findWallets(chain).then((ws) => {
      if (!live) return;
      setList(ws);
      onChange(ws.length === 1 ? ws[0] : null);
    });
    return () => {
      live = false;
    };
  }, [familyOf(chain)]);
  if (!list) return <p className="muted">Looking for wallets…</p>;
  if (!list.length) return <NoWallet chain={chain} />;
  return (
    <div className="pay-wallets" role="radiogroup" aria-label="Wallet">
      {list.map((w) => (
        <button
          type="button"
          key={w.id}
          role="radio"
          aria-checked={value?.id === w.id}
          className={"pay-chip" + (value?.id === w.id ? " on" : "")}
          onClick={() => onChange(w)}
        >
          {w.icon ? <img src={w.icon} alt="" /> : <WalletIcon size={15} />}
          {w.name}
        </button>
      ))}
    </div>
  );
}

function ChainAsset({
  chain,
  asset,
  onChain,
  onAsset,
}: {
  chain: ChainId;
  asset: Asset;
  onChain: (c: ChainId) => void;
  onAsset: (a: Asset) => void;
}) {
  return (
    <>
      <div className="pay-label">Network</div>
      <div className="pay-chips" role="radiogroup" aria-label="Network">
        {CHAIN_IDS.map((c) => (
          <button
            type="button"
            key={c}
            role="radio"
            aria-checked={chain === c}
            className={"pay-chip" + (chain === c ? " on" : "")}
            onClick={() => {
              onChain(c);
              if (!assetOf(c, asset)) onAsset(CHAINS[c].native);
            }}
          >
            {CHAINS[c].name}
          </button>
        ))}
      </div>
      <div className="pay-label">Asset</div>
      <div className="pay-chips" role="radiogroup" aria-label="Asset">
        {CHAINS[chain].assets.map((a) => (
          <button
            type="button"
            key={a.symbol}
            role="radio"
            aria-checked={asset === a.symbol}
            className={"pay-chip" + (asset === a.symbol ? " on" : "")}
            onClick={() => onAsset(a.symbol)}
          >
            {a.symbol}
          </button>
        ))}
      </div>
    </>
  );
}

/** Latest address this contact shared for a chain in this chat (signed, end-to-end encrypted). */
function sharedAddress(all: Msg[], peer: string, chain: ChainId) {
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i];
    const p = m.content.pay;
    if (m.envelope.from === peer && !m.content.forwarded && p?.kind === "addr" && p.chain === chain)
      return { to: p.to!, at: m.envelope.time };
  }
  return null;
}

export function PaySheet({
  identity,
  peer,
  all,
  initial,
  send,
  close,
}: {
  identity: Identity;
  peer: { id: string; name: string };
  all: Msg[];
  initial?: Pay;
  send: (c: Content) => Promise<void>;
  close: () => void;
}) {
  const me = identity.card.id;
  const [mode, setMode] = useState<"send" | "request">(
    initial?.kind === "ask" ? "request" : "send",
  );
  const [chain, setChain] = useState<ChainId>(initial?.chain ?? "base");
  const [asset, setAsset] = useState<Asset>(initial?.asset ?? "ETH");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [mine, setMine] = useState(() => loadPayout(me)[familyOf(chain)] ?? "");
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [posted, setPosted] = useState<Pay | null>(null);
  useEffect(() => setMine(loadPayout(me)[familyOf(chain)] ?? ""), [familyOf(chain)]);
  const info = CHAINS[chain],
    a = assetOf(chain, asset)!;
  // A payment request bubble pays the address in that bubble; otherwise the latest one shared here.
  const target = useMemo(
    () =>
      initial?.kind === "addr" && initial.chain === chain
        ? { to: initial.to!, at: 0 }
        : sharedAddress(all, peer.id, chain),
    [all, chain],
  );
  let units = 0n,
    amountError = "";
  try {
    if (amount) units = toUnits(amount.trim(), a.decimals);
  } catch (e) {
    amountError = (e as Error).message;
  }
  const post = async (p: Pay) => {
    validatePay(p);
    await send({ text: payText(p), pay: p });
  };
  async function ask() {
    setBusy("Asking…");
    setError("");
    try {
      await post({
        kind: "ask",
        chain,
        asset,
        ...(units > 0n ? { amount: amount.trim() } : {}),
      });
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function pay() {
    if (!target || !wallet || units <= 0n) return;
    setBusy("Confirm in your wallet…");
    setError("");
    let claim: Pay;
    try {
      const memo = [...crypto.getRandomValues(new Uint8Array(8))]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      // Ties the transaction to this chat's sender and recipient (see payTag).
      const tag = await payTag(me, peer.id, memo);
      const out =
        wallet.kind === "sol"
          ? await sendSol(wallet, a, target.to, units, tag, async () => {
              const r = await rpcFor(identity, "sol")("getLatestBlockhash", [
                { commitment: "confirmed" },
              ]);
              return r?.value?.blockhash;
            })
          : await sendEvm(wallet, info, a, target.to, units, tag);
      claim = {
        kind: "sent",
        chain,
        asset,
        to: target.to,
        amount: amount.trim(),
        from: out.from,
        tx: out.tx,
        memo,
      };
    } catch (e) {
      setBusy("");
      return setError(walletError(e));
    }
    setPosted(claim);
    await postClaim(claim);
  }
  async function postClaim(claim: Pay) {
    setBusy("Posting to the chat…");
    try {
      await post(claim);
      close();
    } catch (e) {
      setError(
        "Your payment went out, but the chat message didn't send: " +
          (e as Error).message,
      );
    } finally {
      setBusy("");
    }
  }
  async function request() {
    if (!checked(chain, mine)) return setError(`Enter a valid ${info.name} address.`);
    setBusy("Sending…");
    setError("");
    try {
      savePayout(me, { ...loadPayout(me), [familyOf(chain)]: mine });
      await post({
        kind: "addr",
        chain,
        asset,
        to: mine,
        ...(units > 0n ? { amount: amount.trim() } : {}),
      });
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  if (posted)
    return (
      <Dialog title="Payment sent" close={close}>
        <div className="pay-sheet">
          <p>
            {posted.amount} {posted.asset} went out on {CHAINS[posted.chain].name}.
          </p>
          <p className="pay-mono">{posted.tx}</p>
          <a className="pay-link" href={CHAINS[posted.chain].explorerTx(posted.tx!)} target="_blank" rel="noreferrer">
            View on explorer <ExternalLink size={13} />
          </a>
          {error && <p className="pay-error" role="alert">{error}</p>}
          <button className="primary" disabled={!!busy} onClick={() => void postClaim(posted)}>
            {busy || "Post it to the chat again"}
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title="Crypto" close={close}>
      <div className="pay-sheet">
        <div className="pay-tabs" role="tablist">
          <button
            role="tab"
            type="button"
            aria-selected={mode === "send"}
            className={mode === "send" ? "on" : ""}
            onClick={() => setMode("send")}
          >
            <ArrowUpRight size={15} /> Send
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={mode === "request"}
            className={mode === "request" ? "on" : ""}
            onClick={() => setMode("request")}
          >
            <ArrowDownLeft size={15} /> Request
          </button>
        </div>
        <ChainAsset chain={chain} asset={asset} onChain={setChain} onAsset={setAsset} />
        <label className="pay-label">
          <span>
            Amount {mode === "request" && <span className="muted">(optional)</span>}
          </span>
          <div className="pay-amount">
            <input
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
            />
            <span>{asset}</span>
          </div>
        </label>
        {amountError && amount && <p className="pay-error">{amountError}</p>}
        {mode === "send" ? (
          target ? (
            <>
              <div className="pay-label">To</div>
              <div className="pay-to">
                <span>
                  <strong>{peer.name}</strong> · {info.name}
                </span>
                <span className="pay-mono">{target.to}</span>
                <small className="muted">
                  {target.at
                    ? `Shared by ${peer.name} in this encrypted chat on ${new Date(target.at).toLocaleDateString()}.`
                    : `From ${peer.name}'s payment request in this encrypted chat.`}
                </small>
              </div>
              <div className="pay-label">Pay with</div>
              <WalletPicker chain={chain} value={wallet} onChange={setWallet} />
              {a.token && info.family === "sol" && (
                <p className="muted small">
                  If {peer.name} has never held USDC, your wallet also pays about 0.002 SOL to open
                  their USDC account.
                </p>
              )}
              {error && <p className="pay-error" role="alert">{error}</p>}
              <button
                className="primary"
                disabled={!!busy || !wallet || units <= 0n}
                onClick={() => void pay()}
              >
                {busy ||
                  (units > 0n
                    ? `Send ${amount} ${asset} to ${peer.name}`
                    : "Enter an amount")}
              </button>
              <p className="muted small">
                Your wallet shows the exact transaction before anything is sent. Quanto never holds
                your keys or money.
              </p>
            </>
          ) : (
            <>
              <p className="pay-note">
                {peer.name} hasn't shared a {info.name} address in this chat yet.
              </p>
              {error && <p className="pay-error" role="alert">{error}</p>}
              <button className="primary" disabled={!!busy || !!amountError} onClick={() => void ask()}>
                {busy || `Ask ${peer.name} for their ${info.name} address`}
              </button>
            </>
          )
        ) : (
          <>
            <label className="pay-label">
              <span>Your {info.name} address</span>
              <input
                className="pay-mono-input"
                value={mine}
                spellCheck={false}
                autoComplete="off"
                placeholder={info.family === "sol" ? "Solana address" : "0x…"}
                onChange={(e) => setMine(e.target.value.trim())}
              />
            </label>
            <WalletFill
              chain={chain}
              onAddress={(x) => {
                setMine(x);
                setError("");
              }}
              onError={setError}
            />
            {error && <p className="pay-error" role="alert">{error}</p>}
            <button
              className="primary"
              disabled={!!busy || !checked(chain, mine) || !!(amount && amountError)}
              onClick={() => void request()}
            >
              {busy || (units > 0n ? `Request ${amount} ${asset}` : `Share my ${info.name} address`)}
            </button>
            <p className="muted small">
              Only {peer.name} sees it. Check it matches your wallet before you share.
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}

function WalletFill({
  chain,
  onAddress,
  onError,
}: {
  chain: ChainId;
  onAddress: (a: string) => void;
  onError: (e: string) => void;
}) {
  const [w, setW] = useState<Wallet | null>(null);
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="secondary pay-fill" onClick={() => setOpen(true)}>
        <WalletIcon size={15} /> Use my wallet's address
      </button>
    );
  return (
    <div className="pay-fillbox">
      <WalletPicker chain={chain} value={w} onChange={setW} />
      {w && (
        <button
          type="button"
          className="secondary"
          onClick={() =>
            void walletAddress(w)
              .then((x) => {
                onAddress(x);
                setOpen(false);
              })
              .catch((e) => onError(walletError(e)))
          }
        >
          Get address from {w.name}
        </button>
      )}
    </div>
  );
}

// ---- Status checks, cached in memory once final. Keyed by message and sender, so a copied
// claim never inherits another message's verdict. Not stored on disk.
const cache = new Map<string, Status>();
const sig = (id: string, b: Bind, p: Pay) =>
  JSON.stringify([id, b.from, b.to, b.wallet, p.chain, p.asset, p.to, p.from, p.amount, p.tx, p.memo]);
function useStatus(
  identity: Identity,
  p: Pay,
  sentAt: number,
  id: string,
  bind: Bind,
): [Status | null, () => void] {
  const k = sig(id, bind, p);
  const [s, setS] = useState<Status | null>(() => (p.kind === "sent" ? cache.get(k) ?? null : null));
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (p.kind !== "sent" || (s && FINAL.includes(s.state))) return;
    let live = true,
      t: ReturnType<typeof setTimeout>,
      fails = 0;
    const run = async () => {
      let next: Status;
      try {
        next = await verifyPayment(p, rpcFor(identity, p.chain), sentAt, Date.now(), bind);
        fails = 0;
      } catch (e) {
        fails++;
        next = { state: "error", detail: "Couldn't reach " + CHAINS[p.chain].name + ". Retrying…" };
      }
      if (!live) return;
      if (FINAL.includes(next.state)) cache.set(k, next);
      setS(next);
      if (!FINAL.includes(next.state) && fails < 8)
        t = setTimeout(run, next.state === "error" ? 8000 * fails : CHAINS[p.chain].pollMs);
    };
    void run();
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [nonce]);
  return [s, () => setNonce((n) => n + 1)];
}

const LABEL: Record<string, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  failed: "Failed",
  mismatch: "Doesn't match",
  notfound: "Not found",
  unverified: "Sender not proven",
  error: "Checking…",
};

export function PaymentCard({
  pay: p,
  own,
  id,
  sentAt,
  identity,
  peerName,
  all,
  from,
  to,
  senderWallet,
  onPay,
  onShare,
}: {
  pay: Pay;
  own: boolean;
  id: string;
  /** Quanto ids of the message's sender and recipient. */
  from: string;
  to: string;
  /** The sender's signed linked Ethereum wallet, if any. */
  senderWallet?: string;
  sentAt: number;
  identity: Identity;
  peerName: string;
  all: Msg[];
  onPay: (p: Pay) => void;
  onShare: (p: Pay) => void;
}) {
  const me = identity.card.id;
  const info = CHAINS[p.chain];
  const [status, retry] = useStatus(identity, p, sentAt, id, { from, to, wallet: senderWallet });
  const amt = p.amount ? `${p.amount} ${p.asset}` : p.asset;
  // The same transaction claimed by another message (here or in another chat) is suspicious.
  const twice = useMemo(
    () =>
      p.kind === "sent" &&
      all.some(
        (m) =>
          m.envelope.id !== id &&
          m.content.pay?.kind === "sent" &&
          !m.content.forwarded &&
          claimKey(m.content.pay) === claimKey(p),
      ),
    [all, id],
  );
  // For money sent to me: was it sent to an address I actually gave out?
  const mineAddr = useMemo(() => {
    if (p.kind !== "sent" || own) return true;
    const saved = Object.values(loadPayout(me)).map((x) => x!.toLowerCase());
    const shared = all
      .filter((m) => m.envelope.from === me && m.content.pay?.kind === "addr" && m.content.pay.chain === p.chain)
      .map((m) => m.content.pay!.to!.toLowerCase());
    return [...saved, ...shared].includes(p.to!.toLowerCase());
  }, [all]);

  if (p.kind === "ask")
    return (
      <div className="pay-card">
        <div className="pay-head">
          <WalletIcon size={16} /> {own ? "You asked for an address" : `${peerName} wants to pay you`}
        </div>
        <div className="pay-amt">{amt}</div>
        <div className="pay-sub">on {info.name}</div>
        {!own && (
          <button className="primary" onClick={() => onShare(p)}>
            Share my {info.name} address
          </button>
        )}
      </div>
    );
  if (p.kind === "addr")
    return (
      <div className="pay-card">
        <div className="pay-head">
          <ArrowDownLeft size={16} />
          {p.amount
            ? own
              ? "You requested a payment"
              : `${peerName} requests a payment`
            : own
              ? `Your ${info.name} address`
              : `${peerName}'s ${info.name} address`}
        </div>
        {p.amount && <div className="pay-amt">{amt}</div>}
        <div className="pay-sub">{info.name}</div>
        <div className="pay-addr">
          <span className="pay-mono">{p.to}</span>
          <Copyable text={p.to!} />
        </div>
        {!own && (
          <button className="primary" onClick={() => onPay(p)}>
            Pay {p.amount ? amt : ""}
          </button>
        )}
      </div>
    );
  const st = status?.state ?? "pending";
  return (
    <div className={"pay-card sent " + st}>
      <div className="pay-head">
        <ArrowUpRight size={16} /> {own ? "You sent" : `${peerName} sent you`}
      </div>
      <div className="pay-amt">{amt}</div>
      <div className="pay-sub">
        on {info.name} · to <span className="pay-mono">{short(p.to!)}</span> · from{" "}
        <span className="pay-mono">{short(p.from!)}</span>
      </div>
      <div className={"pay-status " + st} role="status">
        {st === "confirmed" ? (
          <CheckCircle2 size={15} />
        ) : st === "pending" || st === "error" ? (
          <Loader2 size={15} className="spin" />
        ) : (
          <AlertTriangle size={15} />
        )}
        <strong>{LABEL[st]}</strong>
        <span>{status?.detail ?? "Checking the chain…"}</span>
      </div>
      {twice && (
        <p className="pay-warn">
          <AlertTriangle size={14} /> Another message claims this same transaction. Check your
          wallet before trusting either.
        </p>
      )}
      {!mineAddr && (
        <p className="pay-warn">
          <AlertTriangle size={14} /> This went to an address you haven't shared in Quanto.
        </p>
      )}
      <div className="pay-row">
        <a className="pay-link" href={info.explorerTx(p.tx!)} target="_blank" rel="noreferrer">
          View transaction <ExternalLink size={13} />
        </a>
        {(st === "notfound" || st === "error") && (
          <button type="button" className="pay-link" onClick={retry}>
            Check again
          </button>
        )}
      </div>
    </div>
  );
}

export function PaymentSettings({ me }: { me: string }) {
  const [p, setP] = useState<Payout>(() => loadPayout(me));
  const [draft, setDraft] = useState({ evm: p.evm ?? "", sol: p.sol ?? "" });
  const [msg, setMsg] = useState("");
  const save = () => {
    const next: Payout = {};
    if (draft.evm) {
      if (!checked("base", draft.evm)) return setMsg("The EVM address should look like 0x… (42 characters).");
      next.evm = draft.evm;
    }
    if (draft.sol) {
      if (!checked("sol", draft.sol)) return setMsg("That Solana address doesn't look right.");
      next.sol = draft.sol;
    }
    savePayout(me, next);
    setP(next);
    setMsg("Saved on this device.");
  };
  return (
    <div className="pay-settings">
      <p className="muted">
        Addresses you share when someone wants to pay you. Payments go straight to your own wallet;
        Quanto never holds money. Saved in this browser only.
      </p>
      <label>
        Ethereum, Base, BNB and Robinhood Chain
        <input
          className="pay-mono-input"
          value={draft.evm}
          spellCheck={false}
          placeholder="0x…"
          onChange={(e) => setDraft({ ...draft, evm: e.target.value.trim() })}
        />
      </label>
      <label>
        Solana
        <input
          className="pay-mono-input"
          value={draft.sol}
          spellCheck={false}
          placeholder="Solana address"
          onChange={(e) => setDraft({ ...draft, sol: e.target.value.trim() })}
        />
      </label>
      <button
        className="secondary"
        disabled={draft.evm === (p.evm ?? "") && draft.sol === (p.sol ?? "")}
        onClick={save}
      >
        Save addresses
      </button>
      {msg && <p className="muted small">{msg}</p>}
    </div>
  );
}
