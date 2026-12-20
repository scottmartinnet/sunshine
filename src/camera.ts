import type { Frame } from './camera-model';

/** The rear camera, one lens at a fixed zoom so the field of view stays constant. */
export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  async start(): Promise<void> {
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

  get active(): boolean {
    return !!this.stream && this.video.videoWidth > 0;
  }

  frame(): Frame | null {
    if (!this.active) return null;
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
