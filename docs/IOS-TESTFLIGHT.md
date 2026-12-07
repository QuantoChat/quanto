# Quanto for iPhone: TestFlight runbook

The iPhone app is the Quanto web app packaged with Capacitor (`ios/`). Its files are inside
the app; it talks to the relay through `https://quantochat.xyz/api` like the website does.

Status: the project, icon, launch screen, permissions and build scripts exist and the app
bundle was tested in a desktop browser against a local relay. **Nothing has been compiled in
Xcode or run on an iPhone yet** — the first cloud/Xcode build is the first real check.

## Before the first build (one time)

1. **Relay.** Deploy the relay change from this branch and add to `/etc/quanto/relay.env`:
   `QUANTO_APP_ORIGINS=capacitor://localhost` (the app's origin; it gets CORS answers, every
   request is still signed). Without this the app shows "Origin not allowed".
2. **Apple Developer Program** — enrol at developer.apple.com ($99/year). An organisation
   account needs a D-U-N-S number and takes longer than an individual one.
3. **Bundle ID** — `xyz.quantochat.app` (set once in `capacitor.config.json` → `appId`; the
   build scripts read it from there). Register it under Certificates, IDs & Profiles →
   Identifiers, or let the first automatic-signing build create it.
4. **App record** — App Store Connect → Apps → + → New App: iOS, name (must be unique on the
   App Store; if "Quanto" is taken use e.g. "Quanto Chat"), the bundle ID above, any SKU.
5. **API key** — App Store Connect → Users and Access → Integrations → App Store Connect API →
   Team Keys → generate with the **Admin** role (needed to create the signing certificate in
   the cloud). Download the `.p8` (only possible once) and note the **Key ID** and **Issuer ID**.
   Your **Team ID** is under Membership details on developer.apple.com.

## Build and upload: pick one route

**A. GitHub Actions** (`.github/workflows/ios-testflight.yml`)
Push the repo to a private GitHub repo. Add repository secrets `APPLE_TEAM_ID`, `ASC_KEY_ID`,
`ASC_ISSUER_ID`, `ASC_KEY_P8` (the whole .p8 text). Actions → iOS TestFlight → Run workflow.
macOS runners use 10× minutes on private repos; one build is roughly 10–20 minutes.

**B. Codemagic** (`codemagic.yaml`)
Connect the repo in Codemagic, add the API key under Integrations → App Store Connect named
"Quanto App Store Connect", create environment group `quanto_ios` with `APP_STORE_APPLE_ID`
(App Store Connect → App Information → Apple ID). Start workflow "Quanto iOS → TestFlight".

**C. A Mac with Xcode** (heavy: Xcode is a 10+ GB install)
`npm ci && npm run ios:sync && npx cap open ios`. In Xcode: Signing & Capabilities → Team;
Product → Archive → Distribute App → App Store Connect → Upload. Raise the build number
(target App → General → Build) for every upload.

## Testers

- **Internal testing**: up to 100 people who are users on your App Store Connect team. No review;
  builds appear minutes after processing.
- **External testing / public link**: up to 10,000 testers by email or a public TestFlight link.
  The first build of each version goes through **Beta App Review** (often about a day). Fill in
  Test Information (what to test, feedback email). Reviewers must be able to sign in: say that
  they can create an account inside the app, or give them a demo account.
- Testers install the free **TestFlight** app, then open your link/invite. Builds expire after 90 days.

## Export compliance (encryption)

`Info.plist` sets `ITSAppUsesNonExemptEncryption = YES`: Quanto implements end-to-end
encryption itself (ML-KEM-768 / NIST FIPS 203, ML-DSA-65 / FIPS 204, AES-256-GCM), not only
Apple's HTTPS. In App Store Connect, answer that the app uses **standard encryption algorithms
instead of, or in addition to, Apple's operating system encryption**. Apple may ask for
documentation and then issue a code; add it to `Info.plist` as `ITSEncryptionExportComplianceCode`
so later builds skip the questions. Distribution in France can require a separate declaration,
and US export rules for mass-market encryption may require a self-classification report —
check these for your situation; this note is not legal advice.

## Things to know

- **Updates**: the app carries its own copy of the web app. A website deploy does not update the
  iPhone app — ship a new TestFlight build. Keep relay changes compatible with older app builds.
- **Notifications**: web push does not work inside the app. Native push needs an APNs key from
  Apple, a sender in the relay (`server/push.ts`) and `@capacitor/push-notifications`; the app
  currently says notifications are coming later (`NATIVE_HINT` in `src/push.ts`).
- **Calls** use WebRTC inside the app's web view (iOS 16+). They stop if the app is sent to the
  background or the phone locks (no CallKit yet).
- **Crypto payments**: browser wallet extensions do not exist inside the app; wallet apps need deep
  links or WalletConnect.
- **Icon / launch image**: `node ops/ios/render-assets.mjs .` (needs Playwright's Chromium; set
  `QUANTO_CHROME` to its path) then `python3 ops/ios/png-rgb.py <png>` to ensure no alpha channel.
