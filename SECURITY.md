# Quanto security model — 2026-12-05

## Reporting a vulnerability

Report privately through **Security → Report a vulnerability** on the GitHub repository. Please don't open a public issue. Include steps to reproduce; a throwaway relay (`QUANTO_DB=/tmp/test.sqlite npm run server`) is the right place to test, never the public service.

## Implemented protocol

An identity has a long-lived ML-KEM-768 encryption key and an ML-DSA-65 signing key, generated with platform CSPRNG. The fingerprint is SHA-256 of the canonical public-key tuple and an identity domain. Cards are self-signed, including the display name and optional Ethereum signature. A self-signature does not authenticate a human.

Every message gets a UUID and fresh encapsulations to both recipient and sender. Each shared secret goes through HKDF-SHA-256 into a non-extractable AES-256-GCM key. HKDF info and salt, and AEAD additional data, bind the role, protocol version, message ID, sender, recipient and timestamp. Recipient and sender copies use separate encapsulations and nonces. ML-DSA signs the full header and both encrypted boxes. AEAD failures and signature failures do not produce plaintext in the UI.

This is a custom composition of standardized primitives. Primitive standardization and library audit claims do NOT audit Quanto's composition, implementation or deployment.

The local vault uses PBKDF2-HMAC-SHA-256 (600,000 iterations), a random 16-byte salt, AES-256-GCM, a fresh 12-byte IV per save, and domain-specific additional data. Keys and contact records are encrypted on disk in browser localStorage. Decrypted values live in JS memory while unlocked. Backups are offline password-guessing targets; use a strong unique passphrase.

Relay requests sign the action, identity, random request nonce, timestamp and payload with ML-DSA. A 90-second time window and durable nonce table prevent replay, including across a relay restart. Message UUIDs are idempotent only for identical ciphertext. The server verifies sender signatures and recipient permission before storing messages. The receiver verifies against the locally pinned card, not an untrusted sender key supplied by the relay.

## Trust and metadata

The frontend host can replace the code delivered to browsers and steal future keys/plaintext. Browser extensions, OS compromise, clipboard interception and malicious recipient endpoints are not solved by encryption. TLS, CSP and dependency pinning reduce some risks but do not remove this trust.

Relay/Vercel can observe public keys, wallet links when present, contact-permission graph, senders/recipients, times, sizes and network metadata. This is NOT anonymity or metadata-private messaging. There are no third-party analytics or remote fonts.

Wallet links are ordinary Ethereum EOA signatures. They are not PQ-safe themselves, not human identity, and are not an alternate login/recovery path. Contact cards also require the Quanto PQ signature. Contract-wallet/EIP-1271 signatures are not supported.

## Explicitly absent

- Forward secrecy. Static recipient/sender KEM keys decrypt historical stored messages after compromise.
- Post-compromise security and an authenticated ratchet.
- Automated key rotation/revocation/re-verification, multi-device coordination and secure device removal.
- A reviewed group ratchet or post-quantum call-media protocol; group calls and escrow are absent.
- Independent cryptographic/application audit, independent penetration test, broad browser/mobile matrix and load/SLO validation.
- Protection against an adversarial host serving malicious JavaScript.
- A deployed or frontend-integrated Ethereum anchor. The optional Solidity source is local only.
- Reliable JS heap zeroization. Locking drops app references but cannot prove memory has been erased.

## Capacity and availability

Experimental limits: 100 contacts per identity; 5,000 identities, at most 30 new identities per client address per hour and 60 per minute overall; abandoned identities with no handle, login, messages, contacts, groups or channels are removed after 24 hours and re-register automatically when reopened. Direct messages use rolling retention, not a hard cap: each conversation keeps its newest 3,000 messages / 25 MB, each sender's stored outbox is bounded to 50 MB, and above 1.5 GB of stored messages the largest sender loses their oldest messages first. Groups keep their newest 8,000 copies / 40 MB, channels their newest 1,000 posts / 40 MB. Older history can therefore disappear from the relay; identity backups never contained message history. 12,000 characters per text message, 256 KiB per attachment, 1 MB per HTTP request (5 MB for encrypted account saves, 2.5 MB for group/channel fan-out) and 360,000 UTF-8 bytes for the combined encoded plaintext payload. Polling is every three seconds with retry backoff. These are implementation limits, not throughput benchmarks.

The relay is a single VPS/SQLite instance. Authenticated per-identity/action rate limits persist across restarts (180 sync, 60 send, 30 other requests per minute). Admission is limited per client address (6,000 requests/minute, 600 failed authentications/minute) with a 30,000/minute process-wide backstop. Requests arriving through Vercel share Vercel's egress addresses, so a flood routed through Vercel can still affect users on the same egress address; edge firewall rules are still needed for real DDoS protection. Proxy headers are not trusted as user identity. These are fixed-window controls, not a complete DDoS defense. Blocks persist independently of contact permissions and survive restoring an old browser backup; the relay reports the authoritative block list during sync. There is no independently tested production abuse/DoS system, monitoring escalation or off-host disaster recovery. Daily backups are on the same VPS and do not protect against loss of that host.

## Ethereum anchor source

QuantoIdentityAnchor permanently binds msg.sender to one nonzero bytes32 identity. No overwrite, withdrawal, upgrade, owner or fee exists. It requires normal Ethereum transaction authentication for initial registration. An address compromised before registration could anchor the attacker's identity; an already anchored fingerprint cannot be overwritten through this API. Anyone can anchor a public fingerprint to their own address, so this does not prove possession of Quanto private keys. Only full card/fingerprint verification does that.

No promise is made that permanent binding is the correct production key-lifecycle design. An independently reviewed rotation/revocation policy is a release prerequisite.

## Verification

Automated crypto tests cover two-party and self decryption, unrelated identity rejection, altered identity cards, ciphertext/header tampering, AEAD context binding even with a valid re-signature, randomization, maximum attachment round trips, content limits, backup restore/corruption/wrong passwords, canonical encoding and Ethereum identity-signature binding.

Relay integration tests cover authorization, durable replay rejection, recipient permissions, bidirectional encrypted delivery, idempotent retries, isolation, tampering, origin checks, restart persistence, stored-data plaintext/key absence and response security headers.

These tests are evidence about exercised cases, not a security audit.

## Hardening verification, December 5

An existing encrypted relay backup was restored to a temporary SQLite database, with integrity, foreign-key checks and table counts verified. The production database was untouched. This does not establish off-host disaster recovery.

## Experimental groups and calls — December 5 update

Groups have a creator-signed immutable name/identity roster with at most eight members. Each invited identity must join. The client requires locally verified cards for every identity in that signed roster and verifies the creator signature. Each message includes its group ID and roster digest inside the signed encrypted content. Senders encrypt a separate envelope for every currently active member, and the relay commits the batch atomically. Invitees receive no earlier ciphertext; leaving permanently stops access in this first version. Adding/removing/renaming groups is not supported: create another group. The relay knows group names, membership and delivery metadata. Existing static-key forward-secrecy limitations apply. Group messages support 3,000 characters and 32 KiB attachments in the UI, with a 1,000-message/40 MB group mailbox limit.

One-to-one voice/video calling uses native WebRTC DTLS-SRTP, with signed encrypted offer/answer/end signalling and relay-only ICE. Media is NOT post-quantum encrypted. The relay cannot decrypt media, but provider/relay/network metadata is exposed. Calls require mutual contacts, verified fingerprints, no block, and both apps open/unlocked. No push or background ringing, group conference, recording, or automatic ICE restart is implemented. The app requests microphone/camera access only for outgoing or explicitly accepted calls, and stops tracks on hangup, timeout or lock. Browser locks coordinate one calling tab per identity. Signalling ciphertext expires after two minutes.

Managed TURN integration fetches a credential-scoped ICE configuration server-side; account/API secrets are not bundled into the frontend. A provider account/configuration and a passing actual media test are release prerequisites for calling. The attempted self-hosted relay and public static endpoint did not pass connectivity/ICE tests. No successful audio/video delivery is claimed from those attempts. Self-hosted TURN service was disabled when the user chose a managed service.

Managed Metered credentials were configured on December 5. A relay-only native WebRTC test on the VPS passed bidirectional decoded synthetic audio and video through encrypted Quanto signalling. This is not a two-device browser acceptance test. The free-tier dashboard explicitly labels its servers unsuitable for production; this release is for user testing, not audited/mainnet-ready communications. ICE gathering now accepts usable relay candidates at its deadline even if an unavailable alternate transport prevents gathering from completing.

Contact links contain the full public identity ID in the URL fragment. An authenticated, rate-limited exact-ID lookup returns the registered public card (including display name and any linked wallet); exact lookups return the full signed card; partial name/username search returns only id, name, handle and avatar (no wallet link or signature). The client validates its signature and ID against the link and still requires user acceptance and fingerprint verification. Sharing a link therefore shares access to that public profile.

Call setup now uses max-bundle and sends the SDP as soon as a relay candidate exists, without waiting for unused transports to complete. A December 5 native VPS media smoke passed with measured offer/answer relay discovery of 67/72 ms. These are single-run relay-discovery measurements, not browser call setup latency. Active-call signalling polling is 500 ms; idle incoming polling remains 1,500 ms.

## Social release, December 5

Profile display names, JPEG avatars and optional permanent usernames are signed in public identity cards. Username lookup is authenticated and exact-match, with a unique server-side registry; it is not real-world identity verification. Contact links remain key-ID links. Profile updates retain identity keys. Old contacts can refresh a signed profile by adding the same handle/card again.

Read receipts apply to direct messages. A visible, focused conversation reports visible incoming message IDs with a recipient signature. The sender verifies that signature. The relay sees read metadata, and a modified recipient client can report reads without a human viewing a message. Sent-to-relay is not device delivery or read.

Public channels store signed plaintext posts and public metadata. Private channel names/handles are discoverable; posts are per-member encrypted envelopes, and publishing requires signed owner approval for each subscriber plus locally verified contacts. Private channels currently support eight members including the owner, public subscriber capacity is 1,000, and all channels have 1,000-post/40 MB storage caps. New private subscribers cannot decrypt old posts. No public-channel moderation/reporting or scalable channel key rotation is claimed.

Forwarding re-encrypts content for chosen private recipients or publishes it visibly to an owned public channel. The Forwarded label is not cryptographic provenance. Attachment limits remain 256 KB for direct messages and 32 KB for groups/channels. Built-in GIFs are original generated assets served locally; uploads use encrypted file messages where applicable. GIF animation is opt-in per message.

Camera effects operate on-device before video transmission. Avatar mode replaces the outgoing image while the source camera remains active locally. Pixelation is a visual effect, not an anonymity guarantee. Calls retain conventional WebRTC encryption. These additions do not resolve the existing forward-secrecy, audit, production TURN or disaster-recovery limitations.

## Deep-audit fixes, December 5

Fixes for audits/2026-12-05-deep/REPORT.md. Each server fix has a regression test in tests/fixes.test.ts.

- No permanent lockouts: rolling retention replaces the mailbox, group and channel caps. Admission is limited per client address. The identity cap is per address and higher. Read receipts are deduplicated, with a per-reader quota.
- Clients skip and count messages that fail verification instead of stopping sync. The direct-message view refuses group, channel and call-signal payloads.
- Forwarding verifies the owner-signed channel body before choosing between a public and a private post.
- People search no longer returns wallet links. An exact @handle lookup must return a card that claims that handle, and pasted cards claiming a handle are checked against the relay registry.
- TURN credentials are issued only for a call with a mutual, unblocked contact. Clients force relay-only ICE. The Metered credentials are still shared account credentials, so set usage limits or expiring credentials in the Metered dashboard.
- Login:
  - Password change (current password required; other browsers must log in again).
  - Per-browser device tokens, so strangers exhausting a username's guess limit cannot lock out browsers that have logged in before.
  - Per-address and daily login limits.
  - There is no password reset: without the password or a backup file the keys are unrecoverable by design.
- Signed cards carry a profile time; the relay refuses older cards. Vaults carry an encrypted revision, and a browser refuses a relay copy older than one it has seen. A new browser cannot detect rollback.
- Groups:
  - Members sign their own join and leave. Senders encrypt only to members with a valid signed join.
  - Each batch carries a sender-signed commitment to the salted plaintext, served identically to all members, so different text per member is detected.
  - A relay can still withhold a leave it has seen.
- Private channel owners can remove members (owner-signed). Members of any channel can leave.
- Envelopes more than 15 minutes from relay time are refused. Message order is still relay order, and the relay can still drop messages undetected.
- Request signatures can no longer choose their own domain.

Still open:
- Forward secrecy and post-compromise security (protocol redesign).
- Trust in the frontend host.
- Same-host backups, and a relay sharing its Unix user and Caddy admin API with other services (needs root).
- Independent review.

## December 7 audit — fixes and what is still open

Two reviews (relay, web client) with attack scripts against a throwaway relay: `audits/2026-12-07/`. Nothing found reads message contents, breaks the encryption or takes over an account. This section supersedes older lines above where they disagree; in particular, anyone allowed to message you may now call you, and the relay issues TURN credentials for those calls.

Fixed:
- Payments: a "sent" claim is confirmed only when the transaction carries a tag derived from the chat's sender, recipient and a nonce (EVM calldata, Solana memo), or comes from the sender's signed linked wallet. A real transfer that isn't tied to the sender shows "Sender not proven". Verdicts are cached in memory per message, not on disk.
- Deleted-for-everyone and disappearing messages are erased from memory and the device history copy. "Log out" wipes read markers, pins, chat settings, payment details, the history copy and the Telegram login; the idle lock does not.
- Calls from people you haven't added say so, and say when they copy a contact's name. Names are sanitised on the call screen. Reply quotes show the real author. Decrypted files are cached by id, key and digest.
- The website calls the relay directly, so per-address limits see each person's own address; it falls back to the site's /api forwarding if the direct route fails. The relay trusts X-Forwarded-For only from Caddy on 127.0.0.1 (right-most entry); auth failures count per address and identity; known devices skip the per-address login bucket.
- Relay resource limits: replayed nonces rejected before signature checks; per-action body limits and a per-address body budget; 30 s request / 20 s header timeouts; scheduled-message byte quotas; per-identity group creation limits instead of global room/channel caps; empty groups deleted; per-pair call-signal caps purged on block; invitations don't fill the invitee's group limit; blob quotas count received bytes; push sends refuse redirects and use exact push hosts; per-address and per-identity chain-read limits; per-identity long-poll slots; typing only between people who have added or written to each other.
- Delete chat: for me (hidden on all my devices until a new message) or for both (the relay deletes every stored message between the two; a signed notice clears the other person's devices).

Still open:
- A demoted group admin can replay an old admin certificate, and a removed member's messages can still verify against an older roster. Both need a malicious relay; the fix is a group protocol change.
- Payment checks read the chain through the relay; a malicious relay or RPC provider could still answer falsely.
- Linked wallets are part of the signed public card and can be collected by anyone who looks up an identity.
- Strangers who may message you can also obtain TURN credentials for a call; set usage limits in the Metered dashboard.
- The relay-wide chain-read budget can be used up from about 10 addresses; sybil identities can fill a public channel's follower slots; strangers can still trigger ring pushes.
