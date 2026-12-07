// Test-only preload for tests/push.test.ts: intercepts the relay's requests to browser push
// services, records them to QUANTO_PUSH_MOCK_LOG and answers 410/404 for "/gone/" and
// "/missing/" endpoints. Every other request uses the real fetch.
import { appendFileSync } from "node:fs";

const realFetch = globalThis.fetch;
const log = process.env.QUANTO_PUSH_MOCK_LOG;
const pushHost =
  /^https:\/\/[^/]*(?:\.googleapis\.com|\.mozilla\.com|\.push\.apple\.com|\.notify\.windows\.com)\//;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url || String(input);
  if (!log || !pushHost.test(url)) return realFetch(input, init);
  appendFileSync(
    log,
    JSON.stringify({
      url,
      method: init.method || "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: init.body == null ? null : String(init.body),
    }) + "\n",
  );
  const status = url.includes("/gone/")
    ? 410
    : url.includes("/missing/")
      ? 404
      : 201;
  return new Response(null, { status });
};
