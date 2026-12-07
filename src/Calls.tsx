import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Video,
  VideoOff,
  X,
  Sparkles,
} from "lucide-react";
import { api } from "./api";
import { ring } from "./feel";
import "./call-full.css";
import { CameraEffects, type CameraMode } from "./cameraEffects";
import { gatherRelay } from "./rtc";
import {
  sanitizeName,
  encryptMessage,
  decryptMessage,
  type Contact,
  validateCard,
  type Identity,
  type Envelope,
} from "./crypto";
import { parseSignal, type CallSignal } from "./social";
export type CallHandle = {
  start: (contact: Contact, video: boolean) => void;
  /** True while a call is ringing or connected (counts as activity for idle lock). */
  active: () => boolean;
};
type Session = {
  id: string;
  peer: Contact;
  video: boolean;
  incoming: boolean;
  phase: string;
  pc?: RTCPeerConnection;
  local?: MediaStream;
  remote?: MediaStream;
  offer?: string;
  camera?: MediaStreamTrack;
  effects?: CameraEffects;
  connectedAt?: number;
  timer?: ReturnType<typeof setTimeout>;
};
const Calls = forwardRef<
  CallHandle,
  { identity: Identity; contacts: Contact[]; blocked: string[] | null }
>(function Calls({ identity, contacts, blocked }, ref) {
  const [view, setView] = useState<Session | null>(null),
    [error, setError] = useState(""),
    [muted, setMuted] = useState(false),
    [cameraOff, setCameraOff] = useState(false);
  const [effectsOpen, setEffectsOpen] = useState(false),
    [mode, setMode] = useState<CameraMode>("natural"),
    [elapsed, setElapsed] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<Session | null>(null),
    alive = useRef(true),
    owner = useRef(false),
    contactRef = useRef(contacts),
    blockedRef = useRef(blocked),
    localVideo = useRef<HTMLVideoElement>(null),
    remoteVideo = useRef<HTMLVideoElement>(null),
    audio = useRef<HTMLAudioElement>(null),
    ended = useRef(new Set<string>());
  contactRef.current = contacts;
  /** A caller you haven't added who uses the name of someone you have. */
  const lookalike = (peer: Contact) => {
    const name = sanitizeName(peer.card.name).trim().toLowerCase();
    return contactRef.current.some(
      (c) =>
        !c.request &&
        c.card.id !== peer.card.id &&
        sanitizeName(c.card.name).trim().toLowerCase() === name,
    );
  };
  blockedRef.current = blocked;
  const claimCalls = useRef<() => Promise<void>>(async () => {});
  const strangers = useRef(new Map<string, Contact>());
  function show(s: Session) {
    if (alive.current && current.current === s) setView({ ...s });
  }
  function dispose(s: Session) {
    clearTimeout(s.timer);
    s.pc?.close();
    s.effects?.stop();
    s.camera?.stop();
    s.local?.getTracks().forEach((t) => t.stop());
    s.remote?.getTracks().forEach((t) => t.stop());
  }
  async function signal(s: Session, type: CallSignal["type"], sdp?: string) {
    const payload: CallSignal = {
      protocol: "quanto.call.v1",
      call: s.id,
      type,
      video: s.video,
      time: Date.now(),
      ...(sdp ? { sdp } : {}),
    };
    const envelope = await encryptMessage(identity, s.peer.card, {
      text: JSON.stringify(payload),
    });
    // ring: only an offer may wake the callee via push; the relay cannot read the type.
    await api(identity, "signal", {
      envelope,
      ...(type === "offer" ? { ring: true } : {}),
    });
  }
  function end(notify = true) {
    const s = current.current;
    if (!s) return;
    current.current = null;
    dispose(s);
    ended.current.add(s.id);
    if (ended.current.size > 100)
      ended.current.delete(ended.current.values().next().value!);
    if (alive.current) {
      setView(null);
      setMuted(false);
      setCameraOff(false);
      setMode("natural");
      setEffectsOpen(false);
      setElapsed(0);
    }
    if (notify) void signal(s, "end").catch(() => {});
  }
  function fail(e: unknown, s?: Session) {
    if (s && current.current !== s) {
      dispose(s);
      return;
    }
    if (alive.current) setError((e as Error).message || "Call failed.");
    end();
  }
  function timeout(s: Session) {
    s.timer = setTimeout(() => {
      if (current.current === s) {
        setError("The call was not answered or could not connect.");
        end();
      }
    }, 60000);
  }
  async function prepare(s: Session) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error("Calling needs a supported browser over HTTPS.");
    const config = await api(identity, "rtc-config", { peer: s.peer.card.id });
    if (current.current !== s) return false;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: s.video
        ? {
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24, max: 30 },
          }
        : false,
    });
    if (current.current !== s || !alive.current) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    s.local = stream;
    s.camera = stream.getVideoTracks()[0];
    s.remote = new MediaStream();
    // Always relay media through TURN so the peer never learns this device's IP addresses.
    const pc = new RTCPeerConnection({
      ...config,
      iceTransportPolicy: "relay",
      bundlePolicy: "max-bundle",
    });
    s.pc = pc;
    stream.getTracks().forEach((t) => {
      pc.addTrack(t, stream);
      t.onended = () => {
        if (current.current === s)
          fail(Error("A media device disconnected."), s);
      };
    });
    pc.ontrack = (e) => {
      if (current.current !== s) return;
      s.remote!.addTrack(e.track);
      show(s);
    };
    pc.onconnectionstatechange = () => {
      if (current.current !== s) return;
      if (pc.connectionState === "connected") {
        clearTimeout(s.timer);
        s.phase = "Connected";
        s.connectedAt ||= Date.now();
        show(s);
      } else if (pc.connectionState === "failed") {
        fail(Error("Call connection failed. End the call and try again."), s);
      } else if (pc.connectionState === "disconnected") {
        s.phase = "Reconnecting…";
        show(s);
        clearTimeout(s.timer);
        s.timer = setTimeout(() => {
          if (current.current === s)
            fail(Error("Call connection was lost."), s);
        }, 15000);
      }
    };
    show(s);
    return true;
  }
  async function start(peer: Contact, video: boolean) {
    setError("");
    if (!owner.current) await claimCalls.current();
    if (!owner.current) {
      setError("You are already in a call in another Quanto tab.");
      return;
    }
    if (current.current) {
      setError("End your current call first.");
      return;
    }
    if (
      peer.card.id === identity.card.id ||
      blockedRef.current === null ||
      blockedRef.current.includes(peer.card.id)
    ) {
      setError("Verify and unblock this contact before calling.");
      return;
    }
    const s: Session = {
      id: crypto.randomUUID(),
      peer,
      video,
      incoming: false,
      phase: "Preparing call…",
    };
    current.current = s;
    show(s);
    timeout(s);
    try {
      if (!(await prepare(s))) return;
      await s.pc!.setLocalDescription(await s.pc!.createOffer());
      await gatherRelay(s.pc!);
      if (current.current !== s) return;
      await signal(s, "offer", s.pc!.localDescription!.sdp);
      if (current.current === s) {
        s.phase = "Ringing…";
        show(s);
      }
    } catch (e) {
      fail(e, s);
    }
  }
  async function accept() {
    const s = current.current;
    if (!s || !s.incoming || s.phase !== "Incoming call") return;
    s.phase = "Connecting…";
    show(s);
    try {
      if (!(await prepare(s))) return;
      await s.pc!.setRemoteDescription({ type: "offer", sdp: s.offer! });
      await s.pc!.setLocalDescription(await s.pc!.createAnswer());
      await gatherRelay(s.pc!);
      if (current.current !== s) return;
      await signal(s, "answer", s.pc!.localDescription!.sdp);
    } catch (e) {
      fail(e, s);
    }
  }
  useEffect(() => {
    if (view && !dialog.current?.open) dialog.current?.showModal();
  }, [!!view]);
  useEffect(() => {
    if (!view?.connectedAt) return;
    const tick = () =>
      setElapsed(Math.floor((Date.now() - view.connectedAt!) / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [view?.connectedAt]);
  async function changeEffect(next: CameraMode) {
    const s = current.current;
    if (!s?.camera || !s.pc || !s.local) return;
    try {
      if (next !== "natural" && !s.effects)
        s.effects = new CameraEffects(s.camera);
      if (s.effects) s.effects.mode = next;
      const track =
        next === "natural" ? s.camera : s.effects!.stream.getVideoTracks()[0];
      track.enabled = !cameraOff;
      const sender = s.pc
        .getSenders()
        .find((sender) => sender.track?.kind === "video");
      if (!sender) throw Error("Camera is unavailable.");
      await sender.replaceTrack(track);
      if (current.current !== s) return;
      s.local = new MediaStream([...s.local.getAudioTracks(), track]);
      setMode(next);
      show(s);
      if (next === "natural") {
        s.effects?.stop();
        s.effects = undefined;
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useImperativeHandle(ref, () => ({
    start: (c, v) => {
      void start(c, v);
    },
    active: () => !!current.current,
  }));
  useEffect(() => {
    alive.current = true;
    let stopped = false,
      polling = false,
      cursor = 0;
    let timer: ReturnType<typeof setTimeout>;
    let release: () => void = () => {};
    let waiting: AbortController | null = null;
    const cursorKey = "quanto.sigcursor." + identity.card.id;
    const run = async () => {
      if (stopped || !owner.current) {
        polling = false;
        return;
      }
      polling = true;
      clearTimeout(timer);
      // Tabs share their place in the signal stream, so a tab taking over calls
      // skips calls another tab already answered or declined.
      try {
        cursor = Math.max(cursor, Number(localStorage.getItem(cursorKey)) || 0);
      } catch {}
      const ctl = new AbortController();
      waiting = ctl;
      let failed = false;
      try {
        // Long-poll: the relay answers the moment a call signal arrives.
        const result = await api(
          identity,
          "signals",
          { after: cursor, wait: 25000 },
          { timeout: 40000, signal: ctl.signal },
        );
        for (const item of result.messages as {
          seq: number;
          envelope: Envelope;
        }[]) {
          if (stopped) break;
          cursor = Math.max(cursor, item.seq);
          let peer = contactRef.current.find(
            (c) => c.card.id === item.envelope.from,
          );
          // Anyone who may message you may call you: look up a caller you have not added.
          if (!peer && /^[a-f0-9]{64}$/.test(String(item.envelope.from))) {
            peer = strangers.current.get(item.envelope.from);
            if (!peer && strangers.current.size < 50) {
              try {
                const r = await api(identity, "contact", {
                  id: item.envelope.from,
                });
                const card = await validateCard(r.card);
                if (card.id === item.envelope.from) {
                  peer = { card, verified: false, request: true };
                  strangers.current.set(card.id, peer);
                }
              } catch {}
            }
          }
          if (
            !peer ||
            blockedRef.current === null ||
            blockedRef.current.includes(peer.card.id)
          )
            continue;
          let msg: CallSignal;
          try {
            msg = parseSignal(
              (await decryptMessage(identity, peer.card, item.envelope)).text,
            );
          } catch {
            continue;
          }
          if (stopped || ended.current.has(msg.call)) continue;
          const s = current.current;
          if (msg.type === "offer") {
            if (Date.now() - msg.time > 45000) continue;
            if (s) {
              if (s.id !== msg.call)
                void signal(
                  {
                    id: msg.call,
                    peer,
                    video: msg.video,
                    incoming: true,
                    phase: "",
                  },
                  "end",
                ).catch(() => {});
              continue;
            }
            const incoming: Session = {
              id: msg.call,
              peer,
              video: msg.video,
              incoming: true,
              phase: "Incoming call",
              offer: msg.sdp,
            };
            current.current = incoming;
            show(incoming);
            timeout(incoming);
          } else if (
            s &&
            s.id === msg.call &&
            s.peer.card.id === peer.card.id
          ) {
            if (msg.type === "end") end(false);
            else if (
              !s.incoming &&
              s.pc?.signalingState === "have-local-offer" &&
              msg.video === s.video
            ) {
              await s.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
              s.phase = "Connecting…";
              show(s);
            }
          }
        }
      } catch (e) {
        if (!ctl.signal.aborted) {
          failed = true;
          if (!stopped && current.current)
            setError("Call signalling interrupted. " + (e as Error).message);
        }
      } finally {
        if (waiting === ctl) waiting = null;
        try {
          if (cursor > (Number(localStorage.getItem(cursorKey)) || 0))
            localStorage.setItem(cursorKey, String(cursor));
        } catch {}
      }
      if (!stopped && owner.current) timer = setTimeout(run, failed ? 3000 : 50);
      else polling = false;
    };
    // One tab handles calls at a time. The tab you are looking at takes over, unless
    // another tab is in the middle of a call.
    const name = "quanto-calls-" + identity.card.id;
    const channel =
      "BroadcastChannel" in window ? new BroadcastChannel(name) : null;
    let otherBusyUntil = 0;
    channel?.addEventListener("message", (e) => {
      if (e.data === "ask" && current.current) channel.postMessage("busy");
      if (e.data === "busy") otherBusyUntil = Date.now() + 2000;
    });
    const take = (steal: boolean) => {
      if (owner.current || stopped) return;
      if (!navigator.locks) {
        owner.current = true;
        if (!polling) void run();
        return;
      }
      void navigator.locks
        // Hidden tabs queue up, so calls still reach one when the active tab closes.
        .request(name, steal ? { steal: true } : {}, async (lock) => {
          if (!lock || stopped) return;
          owner.current = true;
          if (!polling) void run();
          await new Promise<void>((r) => {
            release = r;
          });
        })
        .catch(() => {})
        .finally(() => {
          owner.current = false;
          waiting?.abort();
        });
    };
    const claim = async () => {
      if (owner.current || stopped) return;
      channel?.postMessage("ask");
      await new Promise((r) => setTimeout(r, 200));
      if (Date.now() < otherBusyUntil) return;
      take(true);
      await new Promise((r) => setTimeout(r, 50));
    };
    claimCalls.current = claim;
    const onVisible = () => {
      if (document.visibilityState === "visible") void claim();
    };
    if (document.visibilityState === "visible") void claim();
    else take(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      alive.current = false;
      clearTimeout(timer);
      waiting?.abort();
      release();
      owner.current = false;
      document.removeEventListener("visibilitychange", onVisible);
      channel?.close();
      claimCalls.current = async () => {};
      end();
    };
  }, [identity.card.id]);
  // Live video: the buttons fade out after a few quiet seconds and come back on any touch.
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const liveVideo = !!view?.video && view.phase === "Connected";
  function wake() {
    setIdle(false);
    clearTimeout(idleTimer.current);
    if (liveVideo) idleTimer.current = setTimeout(() => setIdle(true), 4000);
  }
  useEffect(() => {
    wake();
    return () => clearTimeout(idleTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveVideo]);
  // Ringtone for an incoming call; quiet ringback while the other side rings.
  useEffect(() => {
    if (view?.phase === "Incoming call") return ring("incoming");
    if (view?.phase === "Ringing…") return ring("outgoing");
  }, [view?.phase]);
  useEffect(() => {
    const s = current.current;
    if (s && blocked?.includes(s.peer.card.id)) end();
  }, [blocked]);
  useEffect(() => {
    if (localVideo.current) localVideo.current.srcObject = view?.local || null;
    if (remoteVideo.current)
      remoteVideo.current.srcObject = view?.remote || null;
    if (audio.current) {
      audio.current.srcObject = view?.remote || null;
      if (view?.remote?.getAudioTracks().length)
        void audio.current.play().catch(() => {
          if (alive.current && current.current)
            setError("Tap Enable audio to hear the call.");
        });
    }
  }, [view?.local, view?.remote, view?.phase]);
  return (
    <>
      {error && !view && (
        <div className="call-notice" role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss call notice" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {view && (
        <dialog
          ref={dialog}
          className="call-overlay"
          onCancel={(e) => {
            e.preventDefault();
            end();
          }}
          aria-label="Quanto call"
        >
          <div
            className={
              "call-surface " +
              (view.video ? "with-video " : "") +
              (liveVideo ? "live " : "") +
              (view.phase === "Incoming call" ? "incoming " : "") +
              (idle && !effectsOpen && !error ? "idle" : "")
            }
            onPointerMove={wake}
            onPointerDown={wake}
            onKeyDown={wake}
          >
            <div className="call-top">
              <span>quanto calls</span>
              <span>{view.video ? "Video" : "Voice"} · WebRTC encryption</span>
            </div>
            <div className="call-stage">
              {view.video && view.phase !== "Incoming call" ? (
                <>
                  <video
                    className="call-remote"
                    ref={remoteVideo}
                    autoPlay
                    playsInline
                    muted
                  />
                  <video
                    className="call-local"
                    ref={localVideo}
                    autoPlay
                    playsInline
                    muted
                  />
                </>
              ) : (
                <span className="call-avatar">
                  {sanitizeName(view.peer.card.name).slice(0, 2).toUpperCase()}
                </span>
              )}
              <div className="call-title">
                <h2>{sanitizeName(view.peer.card.name)}</h2>
                {view.peer.request && (
                  <p className="call-stranger" role="note">
                    {lookalike(view.peer)
                      ? "Not your contact — a different account with the same name"
                      : "Not in your contacts"}
                  </p>
                )}
                <p role="status">
                  {view.phase === "Connected"
                    ? String(Math.floor(elapsed / 60)).padStart(2, "0") +
                      ":" +
                      String(elapsed % 60).padStart(2, "0")
                    : view.phase}
                </p>
              </div>
            </div>
            <audio ref={audio} autoPlay />
            {error && (
              <div className="call-inline-notice" role="alert">
                <span>{error}</span>
                <button
                  onClick={() => {
                    void audio.current
                      ?.play()
                      .then(() => setError(""))
                      .catch(() =>
                        setError(
                          "Browser blocked audio playback. Check site permissions.",
                        ),
                      );
                  }}
                >
                  Enable audio
                </button>
                <button
                  aria-label="Dismiss call notice"
                  onClick={() => setError("")}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            {effectsOpen && view.video && (
              <div className="call-effects">
                <header>
                  <strong>Camera effects</strong>
                  <button
                    aria-label="Close effects"
                    onClick={() => setEffectsOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </header>
                <div>
                  {(
                    [
                      ["natural", "Original"],
                      ["mono", "Mono"],
                      ["pixel", "Pixel"],
                      ["party", "Confetti"],
                      ["avatar", "Hide camera"],
                    ] as [CameraMode, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      aria-pressed={mode === key}
                      onClick={() => void changeEffect(key)}
                    >
                      {key === "avatar"
                        ? "●"
                        : key === "party"
                          ? "✦"
                          : key === "pixel"
                            ? "▦"
                            : key === "mono"
                              ? "◐"
                              : "◯"}
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <p>
                  {mode === "avatar"
                    ? "An avatar replaces your outgoing video. Your camera stays active locally."
                    : "Effects are sent to the other person. Pixelation is a look, not an anonymity guarantee."}
                </p>
              </div>
            )}
            <p className="call-disclosure">
              Calls are not post-quantum encrypted. Your camera and microphone
              activate only when you call or accept.
            </p>
            <div className="call-controls">
              {view.phase === "Incoming call" ? (
                <button className="call-accept" onClick={() => void accept()}>
                  <Phone />
                  Accept
                </button>
              ) : (
                <>
                  <button
                    aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                    aria-pressed={muted}
                    disabled={!view.local}
                    onClick={() => {
                      const next = !muted;
                      current.current?.local
                        ?.getAudioTracks()
                        .forEach((t) => (t.enabled = !next));
                      setMuted(next);
                    }}
                  >
                    {muted ? <MicOff /> : <Mic />}
                  </button>
                  {view.video && (
                    <button
                      aria-label="Camera effects"
                      aria-pressed={effectsOpen}
                      disabled={!view.local}
                      onClick={() => setEffectsOpen(!effectsOpen)}
                    >
                      <Sparkles />
                      <span>Effects</span>
                    </button>
                  )}
                  {view.video && (
                    <button
                      aria-label={
                        cameraOff ? "Turn camera on" : "Turn camera off"
                      }
                      aria-pressed={cameraOff}
                      disabled={!view.local}
                      onClick={() => {
                        const next = !cameraOff;
                        current.current?.local
                          ?.getVideoTracks()
                          .forEach((t) => (t.enabled = !next));
                        setCameraOff(next);
                      }}
                    >
                      {cameraOff ? <VideoOff /> : <Video />}
                    </button>
                  )}
                </>
              )}
              <button
                className="call-end"
                onClick={() => end()}
                aria-label={
                  view.phase === "Incoming call" ? "Decline call" : "End call"
                }
              >
                <PhoneOff />
                {view.phase === "Incoming call" ? "Decline" : "End"}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
});
export default Calls;
