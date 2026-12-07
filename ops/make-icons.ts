// Renders the PWA icons in public/icons from the brand glyph (public/brand/quanto-symbol.svg)
// with headless Chromium. Run on the VPS: [CHROME_PATH=...] npx tsx ops/make-icons.ts
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

const glyph = readFileSync("public/brand/quanto-symbol.svg", "utf8").match(
  / d="([^"]+)"/,
)![1];
const navy = "#142137",
  peach = "#f4bd9f";
// The glyph spans x 4..92, y 4..94 of a 96 box; centre it and scale it.
const mark = (scale: number, color: string) =>
  `<g transform="translate(48 48) scale(${scale}) translate(-48 -49)"><path fill="${color}" fill-rule="evenodd" d="${glyph}"/></g>`;
const svg = (size: number, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 96 96">${inner}</svg>`;
const icons: [string, number, string][] = [
  // "any": the app's rounded tile, same proportions as public/quanto.svg.
  ...[192, 512].map(
    (n) =>
      [
        `icon-${n}.png`,
        n,
        `<rect width="96" height="96" rx="22" fill="${navy}"/>${mark(0.74, peach)}`,
      ] as [string, number, string],
  ),
  // Maskable: full bleed, glyph inside the 40% safe-zone radius.
  ...[192, 512].map(
    (n) =>
      [
        `maskable-${n}.png`,
        n,
        `<rect width="96" height="96" fill="${navy}"/>${mark(0.56, peach)}`,
      ] as [string, number, string],
  ),
  // iOS rounds the corners itself and turns transparency black: full bleed.
  [
    "apple-touch-icon.png",
    180,
    `<rect width="96" height="96" fill="${navy}"/>${mark(0.64, peach)}`,
  ],
  // Android status-bar badge: only the alpha channel is used.
  ["badge-96.png", 96, mark(0.9, "#ffffff")],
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
