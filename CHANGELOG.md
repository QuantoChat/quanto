# Changelog

Quanto is experimental. Versions mark points worth referring to, not stability promises: the protocol can still change between them.

## 0.1.0 — 2026-12-07

The first public release of the source. The same code runs at [quantochat.xyz](https://quantochat.xyz).

**Encryption**
- ML-KEM-768 encryption and ML-DSA-65 signatures for every message, with a fresh encapsulation per message and AES-256-GCM for the content.
- Identities created on the device. Private keys are stored only inside a password-encrypted vault (PBKDF2-SHA-256, 600,000 iterations).
- Every relay request is signed and replay-protected, including across relay restarts.

**Messaging**
- Direct chats with replies, edits, delete for everyone, reactions, pins, polls, and disappearing and scheduled messages.
- Groups of up to 50 with an owner-signed roster and admins. Public and private channels.
- Photos, files up to 100 MB, voice notes and round video notes, encrypted before upload.
- One-to-one voice and video calls over WebRTC.
- Crypto payments inside a chat on Ethereum, Base, BNB Chain, Robinhood Chain and Solana, checked on-chain.

**Known limits**
- No forward secrecy yet, calls are not post-quantum, and groups have two open issues that need a malicious server. Details are in [SECURITY.md](SECURITY.md).
- Not independently audited.
