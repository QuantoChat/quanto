import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * `vite build --mode native` makes the iPhone app bundle (Capacitor, see capacitor.config.json):
 * the same app, served from files inside the app, calling the public site's API.
 * The website build is unchanged.
 */
/** The relay, called directly by the production website (see src/endpoint.ts). */
const RELAY = "https://quanto-relay.78-141-217-23.sslip.io";
const APP_API_ORIGIN =
  process.env.QUANTO_APP_API_ORIGIN || "https://quantochat.xyz";

// The app's own files load from capacitor://localhost; the API is the only other origin.
const appCsp = [
  "default-src 'self' capacitor:",
  "script-src 'self' capacitor: 'wasm-unsafe-eval'",
  "style-src 'self' capacitor: 'unsafe-inline'",
  "img-src 'self' capacitor: data: blob:",
  "font-src 'self' capacitor:",
  `connect-src 'self' capacitor: ${APP_API_ORIGIN} wss://*.web.telegram.org`,
  "media-src 'self' capacitor: blob:",
  "worker-src 'self' capacitor: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

// In the app the page covers the whole screen (viewport-fit=cover). Full-height layouts
// become "screen minus status bar" and the content starts below the status bar; bottom bars
// already pad themselves for the home indicator with env(safe-area-inset-bottom).
const appCss =
  "html{background:#0e192a;overscroll-behavior:none;" +
  "--app-h:calc(100dvh - env(safe-area-inset-top))}" +
  "body{overscroll-behavior:none}" +
  "#root{padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left)}" +
  // The strip behind the status bar stays navy on every screen.
  "#root::before{content:'';position:fixed;z-index:2147483647;top:0;left:0;right:0;" +
  "height:env(safe-area-inset-top);background:#0e192a;pointer-events:none}";

function appShell(): Plugin {
  return {
    name: "quanto-app-shell",
    enforce: "pre",
    transform(code, id) {
      if (!/\/src\/[^/]+\.css$/.test(id.split("?")[0])) return;
      return { code: code.replaceAll("100dvh", "var(--app-h)"), map: null };
    },
    transformIndexHtml(html) {
      return html
        .replace(
          'content="width=device-width, initial-scale=1.0"',
          'content="width=device-width, initial-scale=1.0, viewport-fit=cover"',
        )
        .replace(
          '<meta charset="UTF-8"/>',
          `<meta charset="UTF-8"/><meta http-equiv="Content-Security-Policy" content="${appCsp}"/><style>${appCss}</style>`,
        );
    },
  };
}

export default defineConfig(({ mode }) => {
  const app = mode === "native";
  return {
    plugins: [react(), ...(app ? [appShell()] : [])],
    define: {
      __QUANTO_API_ORIGIN__: JSON.stringify(app ? APP_API_ORIGIN : ""),
      __QUANTO_NATIVE__: JSON.stringify(app),
      // Production website builds (on Vercel) call the relay directly; local builds keep /api.
      __QUANTO_RELAY_ORIGIN__: JSON.stringify(
        app ? "" : process.env.QUANTO_RELAY_ORIGIN ?? (process.env.VERCEL ? RELAY : ""),
      ),
    },
    build: { assetsInlineLimit: 0, outDir: app ? "dist-native" : "dist" },
    server: {
      host: "127.0.0.1",
      port: 47321,
      strictPort: true,
      proxy: { "/api": "http://127.0.0.1:47322" },
    },
    preview: { host: "127.0.0.1", port: 47321, strictPort: true },
  };
});
