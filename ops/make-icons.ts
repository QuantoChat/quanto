// Renders the PWA icons in public/icons and the favicon (public/quanto.svg) from the brand mark
// (public/brand/quanto-symbol.svg) with headless Chromium.
// Run on the VPS: [CHROME_PATH=...] npx tsx ops/make-icons.ts
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const src = readFileSync("public/brand/quanto-symbol.svg", "utf8");
const viewBox = src.match(/viewBox="([^"]+)"/)![1];
const paths = src.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const navy = "#071D3C";
// The mark scaled to `f` of the icon (its own box already keeps 4% clear each side),
// optionally recoloured to a single colour.
const mark = (f: number, color?: string) => {
  const o = ((1 - f) * 100) / 2;
  const p = color ? paths.replace(/fill="#[0-9A-Fa-f]{6}"/g, `fill="${color}"`) : paths;
  return `<svg x="${o}" y="${o}" width="${f * 100}" height="${f * 100}" viewBox="${viewBox}">${p}</svg>`;
};
const svg = (size: number | null, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg"${size ? ` width="${size}" height="${size}"` : ""} viewBox="0 0 100 100">${inner}</svg>`;

// Favicon: rounded tile, mark as large as stays readable at 16 px.
writeFileSync("public/quanto.svg", svg(null, `<rect width="100" height="100" rx="22" fill="${navy}"/>${mark(0.86)}`) + "\n");
console.log("wrote public/quanto.svg");

const icons: [string, number, string][] = [
  // "any": the app's rounded tile.
  ...[192, 512].map(
    (n) => [`icon-${n}.png`, n, `<rect width="100" height="100" rx="22" fill="${navy}"/>${mark(0.74)}`] as [string, number, string],
  ),
  // Maskable: full bleed, mark inside the 40% safe-zone radius.
  ...[192, 512].map(
    (n) => [`maskable-${n}.png`, n, `<rect width="100" height="100" fill="${navy}"/>${mark(0.64)}`] as [string, number, string],
  ),
  // iOS rounds the corners itself and turns transparency black: full bleed.
  ["apple-touch-icon.png", 180, `<rect width="100" height="100" fill="${navy}"/>${mark(0.68)}`],
  // Android status-bar badge: only the alpha channel is used.
  ["badge-96.png", 96, mark(1, "#ffffff")],
];
mkdirSync("public/icons", { recursive: true });
// CHROME_PATH: a local Chromium / headless shell if Playwright's pinned build isn't installed.
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
});
try {
  const page = await browser.newPage();
  for (const [name, size, inner] of icons) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${svg(size, inner)}</body></html>`,
    );
    await page.screenshot({
      path: "public/icons/" + name,
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    console.log("wrote public/icons/" + name);
  }
} finally {
  await browser.close();
}
