// Renders the iPhone app icon and launch image from the Quanto brand mark (headless Chromium).
// Usage: node ops/ios/render-assets.mjs <repo root>
import { chromium } from "playwright";
import { join } from "node:path";

const root = process.argv[2] || ".";
const assets = join(root, "ios/App/App/Assets.xcassets");
const Q =
  "M43 4C20 4 4 20 4 42s17 38 40 38c5 0 10-1 14-3L92 94 56 64c17-6 26-19 26-33C82 15 65 4 43 4Zm9 7c17 0 27 11 27 26 0 16-12 29-29 29S21 53 21 37c0-15 13-26 31-26Z";
// The brand mark centred on a full square (iOS rounds the corners itself).
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 112 112" width="1024" height="1024"><rect width="112" height="112" fill="#142137"/><g transform="translate(17.6 16.8) scale(.8)"><path fill="#f4bd9f" fill-rule="evenodd" d="${Q}"/></g></svg>`;
// Launch image: the app background with a small centred mark (shown scaled to fill).
const splash = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732" width="2732" height="2732"><rect width="2732" height="2732" fill="#0e192a"/><g transform="translate(1213 1206) scale(3.3)"><path fill="#f4bd9f" fill-rule="evenodd" d="${Q}"/></g></svg>`;

const browser = await chromium.launch({
  executablePath: process.env.QUANTO_CHROME,
});
async function render(svg, size, out) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(
    `<html><body style="margin:0;background:#0e192a">${svg}</body></html>`,
  );
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
}
await render(icon, 1024, join(assets, "AppIcon.appiconset/AppIcon-512@2x.png"));
for (const f of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"])
  await render(splash, 2732, join(assets, "Splash.imageset", f));
await browser.close();
console.log("rendered");
