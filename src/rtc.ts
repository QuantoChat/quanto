// With max-bundle, one working relay candidate can carry all media tracks.
// Do not wait for every alternate TURN transport to finish or time out.
export function gatherRelay(
  pc: RTCPeerConnection,
  timeoutMs = 12000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(timer);
      pc.removeEventListener("icecandidate", check);
      pc.removeEventListener("icegatheringstatechange", check);
      pc.removeEventListener("connectionstatechange", check);
    };
    const check = () => {
      if (pc.connectionState === "closed") {
        cleanup();
        reject(Error("Call ended."));
      } else if (pc.localDescription?.sdp.includes(" typ relay")) {
        cleanup();
        resolve();
      } else if (pc.iceGatheringState === "complete") {
        cleanup();
        reject(Error("No relay connection is available. Try again."));
      }
    };
    timer = setTimeout(() => {
      cleanup();
      reject(Error("Call relay could not be reached. Try another network."));
    }, timeoutMs);
    pc.addEventListener("icecandidate", check);
    pc.addEventListener("icegatheringstatechange", check);
    pc.addEventListener("connectionstatechange", check);
    check();
  });
}
