# Contributing to Quanto

Thanks for taking the time. The most useful contributions right now:

- **Protocol and code review.** Quanto has not been independently audited. Careful reading of `src/crypto.ts`, the group code and the relay's authentication is worth more than new features.
- **Bug reports** with clear steps to reproduce.
- **Small, focused pull requests** that fix one thing.

Security problems are the exception: report them privately under **Security → Report a vulnerability**, never as a public issue. See [SECURITY.md](SECURITY.md).

## Getting set up

You need Node 24.

```sh
npm ci
npm test          # unit + relay integration tests
npm run build     # type-check and build the web app
npm run server    # app + relay on http://127.0.0.1:47322
npm run dev       # live-reload client on :47321, API proxied to :47322
```

Test against your own local relay, never against quantochat.xyz. A throwaway database keeps your experiments separate:

```sh
QUANTO_DB=/tmp/quanto-test.sqlite QUANTO_BLOBS=/tmp/quanto-blobs npm run server
```

## Pull requests

- Keep each pull request to one change, and explain why it's needed.
- Run `npm test` and `npm run build` before you open it. CI runs both.
- Add or update tests for anything in `src/crypto.ts`, `server/` or the payment checks.
- For UI changes, include before and after screenshots at desktop and phone widths.
- Don't add dependencies without a good reason. Every new package is code that runs next to people's keys.

### Changes to cryptography

- Use the existing primitives (`@noble/post-quantum`, `@noble/hashes`, Web Crypto). Don't implement new ones.
- Describe the threat-model impact in the pull request: what an attacker could do before, and what they can do after.
- Changes to message, vault or request formats need a version bump and a migration path for existing data.
- Never weaken a check to make a test pass.

## How changes land

This repository is published from the maintainers' working tree. When a pull request is accepted, the change is applied there and appears here in the next published commit, so the commit hash will differ from yours. You'll be credited with a `Co-authored-by` line.

## License

Quanto is licensed under the [GNU AGPL-3.0](LICENSE). By contributing, you agree that your contributions are licensed the same way.
