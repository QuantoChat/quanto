/**
 * Small touches: message chime, call ringtones, vibration and swipe-to-reply.
 * Sounds are synthesised with Web Audio, so there are no audio files to load.
 */
let ctx: AudioContext | null = null;
/** Browsers only allow sound after a tap or key press; call this from one. */
export function unlockAudio() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {}
}
function tone(freq: number, at: number, length: number, volume = 0.05) {
  if (!ctx || ctx.state !== "running") return;
  const o = ctx.createOscillator(),
    g = ctx.createGain(),
    t = ctx.currentTime + at;
  o.type = "sine";
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(volume, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + length);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + length + 0.05);
}
const vibrate = (p: number | number[]) => {
  try {
    navigator.vibrate?.(p);
  } catch {}
};

export const soundOn = () => {
  try {
    return localStorage.getItem("quanto.sound") !== "off";
  } catch {
    return true;
  }
};
export const setSoundOn = (on: boolean) => {
  try {
    localStorage.setItem("quanto.sound", on ? "on" : "off");
  } catch {}
};

let lastChime = 0;
/** Soft two-note chime for a new message; `buzz` adds a short vibration. */
export function chime(buzz = false) {
  if (!soundOn() || document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastChime < 1200) return;
  lastChime = now;
  tone(880, 0, 0.16, 0.045);
  tone(1320, 0.09, 0.22, 0.035);
  if (buzz) vibrate(18);
}

/** Repeating ringtone for an incoming call, or a quiet ringback while calling out. */
export function ring(kind: "incoming" | "outgoing"): () => void {
  let stopped = false;
  const once = () => {
    if (stopped) return;
    if (kind === "incoming") {
      tone(784, 0, 0.18, 0.06);
      tone(988, 0.2, 0.18, 0.06);
      tone(784, 0.6, 0.18, 0.06);
      tone(988, 0.8, 0.18, 0.06);
      vibrate([400, 200, 400]);
    } else {
      tone(440, 0, 0.9, 0.025);
      tone(480, 0, 0.9, 0.025);
    }
  };
  once();
  const t = setInterval(once, kind === "incoming" ? 2400 : 3500);
  return () => {
    stopped = true;
    clearInterval(t);
    vibrate(0);
  };
}

/** One swipe at a time: drag a bubble left to reply (touch screens only). */
let gesture: {
  el: HTMLElement;
  x: number;
  y: number;
  dx: number;
  decided: boolean;
  horizontal: boolean;
} | null = null;
export function swipeToReply(onReply: () => void) {
  return {
    onTouchStart(e: React.TouchEvent<HTMLElement>) {
      const t = e.touches[0];
      if (!t || e.touches.length > 1) return;
      gesture = {
        el: e.currentTarget,
        x: t.clientX,
        y: t.clientY,
        dx: 0,
        decided: false,
        horizontal: false,
      };
    },
    onTouchMove(e: React.TouchEvent<HTMLElement>) {
      const g = gesture,
        t = e.touches[0];
      if (!g || !t || g.el !== e.currentTarget) return;
      const mx = t.clientX - g.x,
        my = t.clientY - g.y;
      if (!g.decided && (Math.abs(mx) > 8 || Math.abs(my) > 8)) {
        g.decided = true;
        g.horizontal = mx < 0 && Math.abs(mx) > Math.abs(my) * 1.3;
      }
      if (!g.horizontal) return;
      g.dx = Math.max(-84, Math.min(0, mx));
      g.el.style.transition = "none";
      g.el.style.transform = `translateX(${g.dx}px)`;
      g.el.classList.toggle("swipe-armed", g.dx <= -56);
    },
    onTouchEnd() {
      const g = gesture;
      gesture = null;
      if (!g) return;
      if (g.horizontal && g.dx <= -56) {
        vibrate(10);
        onReply();
      }
      g.el.style.transition = "transform 0.18s ease";
      g.el.style.transform = "";
      g.el.classList.remove("swipe-armed");
    },
    onTouchCancel() {
      const g = gesture;
      gesture = null;
      if (!g) return;
      g.el.style.transform = "";
      g.el.classList.remove("swipe-armed");
    },
  };
}
