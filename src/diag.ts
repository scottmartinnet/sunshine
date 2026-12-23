import { version } from '../package.json';

/** The camera's label, settings and capabilities. */
export function cameraInfo(video: HTMLVideoElement): object | null {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (!track) return null;
  return { label: track.label, settings: track.getSettings(), capabilities: track.getCapabilities?.() };
}

/** Share or download a diagnostics file: `data`, the camera picture as captured, and the screen as drawn over it. */
export async function saveDiag(data: object, picture: HTMLCanvasElement, screen: HTMLCanvasElement): Promise<void> {
  const all = {
    app: 'sunshine',
    version,
    userAgent: navigator.userAgent,
    ...data,
    rawFrame: picture.width ? picture.toDataURL('image/jpeg', 0.92) : null,
    screen: screen.toDataURL('image/jpeg', 0.85),
  };
  const name = `sunshine-diag-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const file = new File([JSON.stringify(all)], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch {
      /* cancelled or refused: fall back to a download */
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
