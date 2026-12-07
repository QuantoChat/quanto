// Renders the iPhone app icon and launch image from the Quanto brand mark
// (public/brand/quanto-symbol.svg) with headless Chromium.
// Usage: node ops/ios/render-assets.mjs <repo root>
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] || ".";
const assets = join(root, "ios/App/App/Assets.xcassets");
const src = readFileSync(join(root, "public/brand/quanto-symbol.svg"), "utf8");
const viewBox = src.match(/viewBox="([^"]+)"/)[1];
const paths = src.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const mark = (size, f) => {
  const o = (size * (1 - f)) / 2;
  return `<svg x="${o}" y="${o}" width="${size * f}" height="${size * f}" viewBox="${viewBox}">${paths}</svg>`;
};
// The mark centred on a full square (iOS rounds the corners itself).
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><rect width="1024" height="1024" fill="#071D3C"/>${mark(1024, 0.66)}</svg>`;
// Launch image: the app background with a small centred mark (shown scaled to fill).
const splash = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732" width="2732" height="2732"><rect width="2732" height="2732" fill="#0e192a"/>${mark(2732, 0.13)}</svg>`;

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
