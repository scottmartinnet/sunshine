import type { Frame } from './camera-model';

/** The rear camera, one lens at a fixed zoom so the field of view stays constant. */
export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private starting = false;
  private denied = false;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  async start(): Promise<void> {
    this.starting = true;
    try {
      await this.open();
    } catch (e) {
      this.denied = e instanceof DOMException && e.name === 'NotAllowedError';
      throw e;
    } finally {
      this.starting = false;
    }
  }

  /**
   * On coming back to the page: the phone may have stopped the camera, or it may have been
   * busy before. Does nothing if it is running, or if the user said no.
   */
  async resume(): Promise<void> {
    if (this.starting || this.denied) return;
    if (!this.live) await this.start();
    else if (this.video.paused) await this.video.play();
  }

  private get live(): boolean {
    return this.stream?.getVideoTracks()[0]?.readyState === 'live';
  }

  private async open(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    const track = this.stream.getVideoTracks()[0];
    // Pin zoom at 1x where supported, so the browser doesn't switch lenses.
    const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { zoom?: { min: number; max: number } };
    if (caps.zoom) {
      const zoom = Math.max(caps.zoom.min, Math.min(caps.zoom.max, 1));
      await track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] }).catch(() => {});
    }
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();
  }

  /** Running, and showing a picture. */
  get active(): boolean {
    return this.live && this.video.videoWidth > 0;
  }

  frame(): Frame | null {
    if (!this.video.videoWidth) return null;
    return { w: this.video.videoWidth, h: this.video.videoHeight };
  }

  /** Copy the current frame into a canvas (for freeze). */
  snapshot(): HTMLCanvasElement | null {
    const f = this.frame();
    if (!f) return null;
    const c = document.createElement('canvas');
    c.width = f.w;
    c.height = f.h;
    c.getContext('2d')!.drawImage(this.video, 0, 0);
    return c;
  }
}

/** Reads the camera picture, scaled down so its long side is `size` pixels, for image analysis. */
export class FrameReader {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;

  constructor(
    private camera: Camera,
    private size: number,
  ) {}

  /** The pixels, and `k`: scaled pixels per video pixel. */
  read(): { rgba: Uint8ClampedArray; w: number; h: number; k: number } | null {
    const frame = this.camera.frame();
    if (!frame) return null;
    const k = this.size / Math.max(frame.w, frame.h);
    const w = Math.round(frame.w * k);
    const h = Math.round(frame.h * k);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(this.camera.video, 0, 0, w, h);
    return { rgba: this.ctx.getImageData(0, 0, w, h).data, w, h, k };
  }
}
