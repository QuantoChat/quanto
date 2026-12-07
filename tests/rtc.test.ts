import test from "node:test";
import assert from "node:assert/strict";
import { gatherRelay } from "../src/rtc.ts";
class Peer extends EventTarget {
  connectionState = "new";
  iceGatheringState = "gathering";
  localDescription = { sdp: "" };
  asRTC() {
    return this as unknown as RTCPeerConnection;
  }
}
test("call setup proceeds on the first relay while other transports are still gathering", async () => {
  const p = new Peer();
  const ready = gatherRelay(p.asRTC(), 1000);
  p.localDescription.sdp = "a=candidate:1 1 udp 1 192.0.2.1 1234 typ relay";
  p.dispatchEvent(new Event("icecandidate"));
  await ready;
  assert.equal(p.iceGatheringState, "gathering");
});
test("call setup accepts an already available relay", async () => {
  const p = new Peer();
  p.localDescription.sdp = "a=candidate:1 typ relay";
  await gatherRelay(p.asRTC(), 1000);
});
test("host candidates do not bypass relay-only setup and empty completion fails", async () => {
  const p = new Peer();
  p.localDescription.sdp = "a=candidate:1 typ host";
  const ready = gatherRelay(p.asRTC(), 1000);
  p.iceGatheringState = "complete";
  p.dispatchEvent(new Event("icegatheringstatechange"));
  await assert.rejects(ready, /No relay/);
});
test("call setup stops on closure or bounded timeout", async () => {
  const p = new Peer();
  const ready = gatherRelay(p.asRTC(), 1000);
  p.connectionState = "closed";
  p.dispatchEvent(new Event("connectionstatechange"));
  await assert.rejects(ready, /Call ended/);
  await assert.rejects(
    gatherRelay(new Peer().asRTC(), 10),
    /could not be reached/,
  );
});
