export type CameraMode = "natural" | "mono" | "pixel" | "party" | "avatar";
export class CameraEffects {
  readonly canvas = document.createElement("canvas");
  readonly video = document.createElement("video");
  readonly stream: MediaStream;
  mode: CameraMode = "natural";
  private frame = 0;
  private stopped = false;
  private last = 0;
  constructor(track: MediaStreamTrack) {
    this.canvas.width = 640;
    this.canvas.height = 480;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([track]);
    void this.video.play().catch(() => {});
    this.stream = this.canvas.captureStream(24);
    const ctx = this.canvas.getContext("2d")!;
    const small = document.createElement("canvas");
    small.width = 32;
    small.height = 24;
    const tiny = small.getContext("2d")!;
    const draw = (time: number) => {
      if (this.stopped) return;
      this.frame = requestAnimationFrame(draw);
      if (time - this.last < 1000 / 24) return;
      this.last = time;
      ctx.filter = "none";
      ctx.fillStyle = "#273756";
      ctx.fillRect(0, 0, 640, 480);
      if (this.mode === "avatar") {
        ctx.fillStyle = "#8196ed";
        ctx.beginPath();
        ctx.arc(320, 225, 124, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#263452";
        for (const x of [276, 364]) {
          ctx.beginPath();
          ctx.ellipse(x, 205, 10, 16, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = "#263452";
        ctx.lineWidth = 10;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(320, 234, 48, 0.18, Math.PI - 0.18);
        ctx.stroke();
        ctx.fillStyle = "#e4ebff";
        ctx.font = "20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Camera hidden", 320, 409);
        return;
      }
      if (this.video.readyState >= 2) {
        if (this.mode === "pixel") {
          tiny.drawImage(this.video, 0, 0, 32, 24);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(small, 0, 0, 640, 480);
          ctx.imageSmoothingEnabled = true;
        } else {
          ctx.filter =
            this.mode === "mono" ? "grayscale(1) contrast(1.1)" : "none";
          ctx.drawImage(this.video, 0, 0, 640, 480);
          ctx.filter = "none";
        }
      }
      if (this.mode === "party") {
        const colors = ["#ffce74", "#fa8cc3", "#90b8ff", "#a2ebcb"];
        for (let n = 0; n < 28; n++) {
          ctx.fillStyle = colors[n % 4];
          const x = (n * 83 + Math.sin(time / 600 + n) * 25) % 640,
            y = (time / 10 + n * 39) % 480;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(time / 600 + n);
          ctx.fillRect(-4, -7, 8, 14);
          ctx.restore();
        }
      }
    };
    this.frame = requestAnimationFrame(draw);
  }
  stop() {
    this.stopped = true;
    cancelAnimationFrame(this.frame);
    this.video.pause();
    this.video.srcObject = null;
    this.stream.getTracks().forEach((t) => t.stop());
  }
}
