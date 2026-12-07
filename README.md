<p align="center">
  <img src="docs/brand/quanto-banner.png" width="820" alt="Quanto">
</p>

<p align="center">
  A messenger with post-quantum end-to-end encryption that runs in your browser.<br>
  <a href="https://quantochat.xyz"><b>quantochat.xyz</b></a> · <a href="SECURITY.md">Security model</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="https://github.com/QuantoChat/quanto/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/QuantoChat/quanto/ci.yml?branch=main&label=tests&style=flat-square&labelColor=071D3C" alt="Tests"></a>
  <a href="https://github.com/QuantoChat/quanto/releases"><img src="https://img.shields.io/github/v/release/QuantoChat/quanto?style=flat-square&labelColor=071D3C&color=DC8A61" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-DC8A61?style=flat-square&labelColor=071D3C" alt="License: AGPL-3.0"></a>
  <a href="#how-the-encryption-works"><img src="https://img.shields.io/badge/post--quantum-ML--KEM--768%20%C2%B7%20ML--DSA--65-DC8A61?style=flat-square&labelColor=071D3C" alt="Post-quantum: ML-KEM-768 and ML-DSA-65"></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/status-experimental%2C%20not%20audited-B5533C?style=flat-square&labelColor=071D3C" alt="Status: experimental, not audited"></a>
</p>

---

Messages are encrypted with **ML-KEM-768** and signed with **ML-DSA-65**, the NIST post-quantum standards (FIPS 203 and FIPS 204). Keys are created on your device and never leave it unencrypted. The relay server stores and forwards ciphertext it cannot read.

No phone number. Pick a username and a password, and your encrypted identity follows you to any browser.

> [!WARNING]
> **Experimental.** Quanto works and is in daily use, but its protocol and code have not been independently audited. It is a custom composition of standard primitives, and an audit of those primitives is not an audit of Quanto. Read [SECURITY.md](SECURITY.md) before trusting it with anything that matters.

<p align="center">
  <img src="docs/screenshots/chat-desktop.png" width="860" alt="A direct chat: a payment request, a confirmed 0.05 ETH payment on Base, and a reply with a reaction">
</p>
<p align="center">
  <img src="docs/screenshots/group-desktop.png" width="520" alt="An encrypted group chat with three members">
  &nbsp;
  <img src="docs/screenshots/chat-phone.png" width="161" alt="The same payment on a phone">
  &nbsp;
  <img src="docs/screenshots/settings-phone.png" width="161" alt="Settings on a phone">
</p>

## What it does

**Chats.** Formatting, spoilers and @mentions; replies, edits and delete for everyone; pins, reactions and polls; disappearing and scheduled messages; typing, read receipts and optional last seen; Saved Messages; search; Delete chat for yourself or both sides.

**Media.** Photos, files up to 100 MB, voice notes up to 10 minutes and round video notes, all encrypted on your device before upload.

**Groups and channels.** Groups up to 50 members, with an owner-signed roster, admins and member changes. Public channels publish signed posts; private channels encrypt every post separately for each member.

**Calls.** One-to-one voice and video over WebRTC, relayed through TURN, with on-device camera effects.

**Payments.** Ask for or send crypto inside a chat, using your own wallet, on Ethereum, Base, BNB Chain, Robinhood Chain and Solana. Each payment is checked on-chain, and every transaction carries a tag tied to the sender, so someone else's transfer can't be passed off as yours.

**Everything else.** Message requests from people you haven't added, plus a "who can message me" setting. Push notifications, an installable web app, QR contact sharing, optional Ethereum wallet linking, and an iOS build (Capacitor, not yet on the App Store).

## How the encryption works

**Identity.** Your identity is two long-lived key pairs: ML-KEM-768 for encryption and ML-DSA-65 for signatures. Your ID is the SHA-256 hash of both public keys. The fingerprint you compare with a contact is that ID, so a matching fingerprint means matching keys. Your contact card (name, username, photo, linked wallet) is signed by your own ML-DSA key.

**Messages.** Every message gets a fresh ML-KEM encapsulation for the recipient and a second one for your other devices. Each shared secret goes through HKDF-SHA-256 into a one-off AES-256-GCM key. The salt and associated data bind the sender, recipient, message ID, version and time, so ciphertext can't be replayed into another conversation. The envelope is signed with ML-DSA-65. The receiving app verifies it against the contact's pinned card, never against a key supplied by the server.

**Your account.** Private keys, contacts and settings live in a vault encrypted with AES-256-GCM, under a key derived from your password with PBKDF2-SHA-256 (600,000 iterations). The server stores that vault so you can log in elsewhere. Login uses a separate token derived from your password, and the server keeps only its SHA-256 verifier, never your password or keys.

**Talking to the server.** Every request is signed with ML-DSA-65 over the action, identity, a random nonce, a timestamp and the payload. Nonces are stored, so a captured request can't be replayed, even across restarts.

## What the server can see

End-to-end encryption hides **what** you say. It does not hide everything else. The relay knows:

- which accounts exist and their public cards;
- who messages whom, and when;
- message sizes and IP addresses;
- group and channel membership;
- the text of public channel posts.

The servers involved:

- **TURN:** relays call media without being able to decrypt it.
- **Blockchain RPC providers:** see payment lookups, which go through the relay.
- **Push services** (Apple, Google, Mozilla, Microsoft): see that a notification was sent, but not its contents.

## Known limits

- **No forward secrecy yet.** Keys are long-lived. Anyone who steals a device's keys can decrypt past messages they've captured. A Signal-style ratchet is planned.
- **Calls are not post-quantum.** They use standard WebRTC DTLS-SRTP encryption.
- **Groups have two open issues.** Both need a malicious server: replay of an old admin certificate, and messages from a removed member still verifying against an older roster. Fixing them means changing the group protocol.
- **Payment checks trust the relay.** It reads the chain for you, so a malicious relay or RPC provider could lie about a payment.
- **Linked wallets are public.** A linked wallet is part of your public card.
- **Web apps are re-delivered on every visit.** As with any web app, you trust the code the site serves each time you open it. Self-host to remove that trust.

The full threat model, tested attacks and remaining issues are in [SECURITY.md](SECURITY.md).

## Architecture

```mermaid
flowchart LR
  subgraph Device["Your browser / phone"]
    UI["React app"]
    K["Keys + vault<br/>(encrypted, IndexedDB)"]
  end
  UI -- "signed HTTPS<br/>ciphertext only" --> R["Relay<br/>Express + node:sqlite"]
  UI -. "static app" .-> V["Static hosting<br/>(+ /api fallback)"]
  V -. "fallback" .-> R
  R --> DB[("SQLite<br/>ciphertext, cards,<br/>encrypted vaults")]
  R --> B[("Encrypted<br/>file blobs")]
  R -- "chain-rpc" --> C["Ethereum · Base · BNB<br/>Robinhood Chain · Solana"]
  R -- "Web Push" --> P["Push services"]
  UI <-- "WebRTC media<br/>(DTLS-SRTP)" --> T["TURN relay"]
```

The client talks to the relay directly and falls back to the static host's `/api` proxy if the direct route fails. Long-polling delivers messages in real time, with no WebSocket server to run.

## Tech

- **Client:** React 19, TypeScript, Vite, Lucide icons, Anime.js for motion, Manrope and Newsreader type
- **Crypto:** [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) (ML-KEM-768, ML-DSA-65), [`@noble/hashes`](https://github.com/paulmillr/noble-hashes), Web Crypto (HKDF, PBKDF2, AES-GCM)
- **Relay:** Node 24, Express 5, built-in `node:sqlite`, Web Push (VAPID)
- **Calls:** WebRTC with relay-only ICE through TURN
- **Payments:** [`viem`](https://viem.sh) for EVM chains, Solana JSON-RPC, memo- and calldata-tagged transfers
- **Mobile:** Capacitor 9 for iOS
- **Contracts:** an optional Solidity identity anchor with Foundry tests, not deployed
- **Tests:** 176 unit and integration tests (`node:test`), plus Playwright end-to-end runs before each release covering chats, groups, calls, payments and settings (those scripts are not in this repository yet)

## Run it yourself

You need Node 24.

```sh
npm ci
npm test            # unit + relay integration tests
npm run build       # type-check and build the web app
npm run server      # app + relay on http://127.0.0.1:47322
npm run dev         # live-reload client on :47321, API proxied to :47322
```

The relay is configured through environment variables:

- **Core:**
  - `QUANTO_DB`: SQLite file path.
  - `QUANTO_BLOBS`: file storage directory.
  - `QUANTO_ORIGINS`: sites allowed to load the app.
  - `QUANTO_APP_ORIGINS`: sites allowed to call the API cross-origin.
- **Push:** `QUANTO_VAPID_PUBLIC`, `QUANTO_VAPID_PRIVATE` and `QUANTO_VAPID_SUBJECT`. Generate the keys with `npx tsx ops/gen-vapid.ts`.
- **Calls:** `QUANTO_METERED_DOMAIN` + `QUANTO_METERED_API_KEY`, or your own TURN server with `QUANTO_TURN_URLS` + `QUANTO_TURN_SECRET`.
- **Payments:** `QUANTO_RPC_<CHAIN>` overrides the public RPC endpoints.
- **Limits:** every rate limit and quota has a `QUANTO_*` override. See `server/`.

## Layout

```
src/         web client: UI, crypto, payments, calls, groups, Telegram bridge
server/      relay: auth, mailboxes, groups, channels, blobs, push, chain RPC
tests/       node:test suites (crypto, relay, payments, abuse limits)
contracts/   optional on-chain identity anchor (Foundry)
ios/         Capacitor iOS project
ops/         smoke tests and probes
```

## Roadmap

Planned work, not yet scheduled:

- **Forward secrecy.** A Signal-style ratchet, so a stolen device key can't open messages captured earlier.
- **A revised group protocol** that closes the two open group issues listed above.
- **The iOS app on the App Store.** The Capacitor build exists but hasn't been submitted.
- **An independent review** of the protocol and the code.

## Contributing

Bug reports, protocol review and small pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). What changed in each release is in the [changelog](CHANGELOG.md).

## Security reports

Please report vulnerabilities privately, through **Security → Report a vulnerability** on this repository, not as a public issue.

## License

[GNU AGPL-3.0](LICENSE). You may use, study, modify and share Quanto. If you run a modified version as a service, you must publish your changes under the same license.
