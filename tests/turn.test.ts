import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIceServers, rtcConfig } from "../server/turn.ts";
test("TURN configuration excludes STUN and rejects malformed or unauthenticated relays", () => {
  const result = normalizeIceServers([
    { urls: "stun:stun.example.test:3478" },
    {
      urls: [
        "turn:relay.example.test:80?transport=tcp",
        "turns:relay.example.test:443?transport=tcp",
      ],
      username: "test-user",
      credential: "test-only-password",
    },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].urls.length, 2);
  assert.throws(() =>
    normalizeIceServers([
      { urls: "https://untrusted.test", username: "a", credential: "b" },
    ]),
  );
  assert.throws(() => normalizeIceServers([{ urls: "turn:relay.test:3478" }]));
  assert.throws(() => normalizeIceServers([{ urls: "stun:stun.test:3478" }]));
});
test("managed provider secrets remain server-side and failed configuration does not silently fall back", async () => {
  const original = globalThis.fetch,
    env = { ...process.env };
  let fetched = 0;
  try {
    process.env.QUANTO_METERED_DOMAIN = "https://quanto-test.metered.live";
    process.env.QUANTO_METERED_API_KEY = "test-provider-api-key";
    globalThis.fetch = async (input) => {
      fetched++;
      const url = new URL(String(input));
      assert.equal(url.hostname, "quanto-test.metered.live");
      assert.equal(url.searchParams.get("apiKey"), "test-provider-api-key");
      return new Response(
        JSON.stringify([
          {
            urls: "turns:relay.example.test:443?transport=tcp",
            username: "relay-user",
            credential: "relay-password",
          },
        ]),
        { status: 200 },
      );
    };
    const result = await rtcConfig("a".repeat(64));
    assert.equal(result.provider, "Metered");
    assert(!JSON.stringify(result).includes("test-provider-api-key"));
    await rtcConfig("b".repeat(64));
    assert.equal(fetched, 1);
    process.env.QUANTO_METERED_DOMAIN = "https://untrusted.example";
    await assert.rejects(() => rtcConfig("a".repeat(64)), /incomplete/);
  } finally {
    globalThis.fetch = original;
    for (const k of ["QUANTO_METERED_DOMAIN", "QUANTO_METERED_API_KEY"]) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
});
