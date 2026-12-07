import { createIdentity, request } from "../src/crypto.ts";
const origin = "https://quantochat.xyz";
const a = createIdentity("RPC probe");
const post = async (action: string, data: unknown) => {
  const r = await fetch(origin + "/api/" + action, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(request(a, action, data)), signal: AbortSignal.timeout(20000) });
  return [r.status, await r.json().catch(() => ({}))] as const;
};
console.log("register", (await post("register", { card: a.card }))[0]);
for (const [chain, method] of [["eth", "eth_chainId"], ["base", "eth_chainId"], ["bnb", "eth_chainId"], ["rh", "eth_chainId"], ["sol", "getLatestBlockhash"]] as const) {
  const [s, b] = await post("chain-rpc", { chain, method, params: chain === "sol" ? [{ commitment: "confirmed" }] : [] });
  console.log(chain, s, JSON.stringify(b).slice(0, 90));
}
