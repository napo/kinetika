// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Web annotated-video export (phase 7b): MediaRecorder over a canvas
 * capture stream. Honest limits, stated in the UI: the result is
 * WebM (VP9/VP8), recording runs in real time (a 0.25x export takes
 * four times the clip duration), there is no audio track, and if
 * frame rendering falls behind, held frames stretch the timing.
 * The desktop path (MP4 via the FFmpeg engine) has none of these
 * limits except rendering time.
 */

/** Base64-encode bytes in chunks (frame streaming to the engine). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Mime negotiation, never assumed: Chromium/Firefox WebM VP9/VP8,
 * newer Firefox/Safari MP4/H.264 as fallback. isTypeSupported is
 * the only authority; no supported type is an honest error.
 */
const WEBM_MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1',
  'video/mp4',
] as const;

/** Supported MediaRecorder WebM mime type, or null when unavailable. */
export function webVideoMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  if (typeof HTMLCanvasElement === 'undefined') return null;
  if (!('captureStream' in HTMLCanvasElement.prototype)) return null;
  for (const mime of WEBM_MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return null;
}

export interface WebVideoRecordOptions {
  canvas: HTMLCanvasElement;
  fps: number;
  totalFrames: number;
  /** Draw output frame `index` onto the canvas; false aborts. */
  renderFrame: (index: number) => Promise<boolean>;
  isCancelled: () => boolean;
  onProgress: (done: number) => void;
}

/**
 * Record `totalFrames` composited frames in real time. Frames are
 * paced against a start timestamp; rendering slower than the frame
 * interval simply holds the previous frame longer (documented).
 * Resolves to the WebM blob, or null when cancelled/failed.
 */
export interface WebVideoResult {
  blob: Blob | null;
  mimeType: string;
  /** Frame index where recording failed, when it did. */
  failedFrame: number | null;
  cause: string;
}

export async function recordWebVideo(
  options: WebVideoRecordOptions,
): Promise<WebVideoResult> {
  const mimeType = webVideoMimeType();
  if (!mimeType) {
    return { blob: null, mimeType: '', failedFrame: null, cause: 'MediaRecorder: no supported video mime type' };
  }
  const { canvas, fps, totalFrames } = options;
  // captureStream(0) + requestFrame where available (Chromium,
  // Firefox): frames pushed manually, captured exactly once.
  // Without requestFrame, fall back to captureStream(fps) and the
  // real-time pacing below — never fail for this alone.
  let stream = canvas.captureStream(0);
  let track = stream.getVideoTracks()[0] as
    | (MediaStreamTrack & { requestFrame?: () => void })
    | undefined;
  if (!track?.requestFrame) {
    stream.getTracks().forEach((t) => t.stop());
    stream = canvas.captureStream(Math.max(1, fps));
    track = stream.getVideoTracks()[0] as typeof track;
    if (!track) {
      return {
        blob: null, mimeType, failedFrame: null,
        cause: 'canvas captureStream unavailable',
      };
    }
  }
  const pushFrame = () => track?.requestFrame?.();
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Render the first frame before starting so the recording does
  // not begin with a blank canvas.
  if (!(await options.renderFrame(0))) {
    return { blob: null, mimeType, failedFrame: 0, cause: 'frame capture failed' };
  }
  recorder.start(250);
  pushFrame();
  options.onProgress(1);
  const frameMs = 1000 / Math.max(1, fps);
  const startAt = performance.now();
  let ok = true;
  let failedFrame: number | null = null;
  for (let index = 1; index < totalFrames; index++) {
    if (options.isCancelled()) {
      ok = false;
      break;
    }
    if (!(await options.renderFrame(index))) {
      ok = false;
      failedFrame = index;
      break;
    }
    pushFrame();
    options.onProgress(index + 1);
    const dueAt = startAt + index * frameMs;
    const wait = dueAt - performance.now();
    if (wait > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, wait));
    }
  }
  // Hold the last frame for one interval before stopping.
  if (ok && !options.isCancelled()) {
    await new Promise((resolve) => window.setTimeout(resolve, frameMs));
  }
  recorder.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  if (!ok || chunks.length === 0) {
    return {
      blob: null,
      mimeType,
      failedFrame,
      cause: failedFrame !== null ? 'frame capture failed' : 'recorder produced no data',
    };
  }
  return { blob: new Blob(chunks, { type: mimeType }), mimeType, failedFrame: null, cause: '' };
}

/**
 * Ask where to save before encoding starts (desktop native dialog).
 * Returns the chosen absolute path, or null when cancelled.
 */
export async function askExportDestination(
  defaultFilename: string,
): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const chosen = await save({
    defaultPath: defaultFilename,
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  return chosen ?? null;
}

/**
 * Web destination-first: ask where to save before recording, where
 * File System Access exists. Returns a writable handle, 'download'
 * for the classic fallback, or null when the user cancels.
 */
export async function askWebExportDestination(
  suggestedName: string,
): Promise<
  | { kind: 'handle'; write: (blob: Blob) => Promise<void> }
  | { kind: 'download' }
  | null
> {
  const picker = (
    window as unknown as {
      showSaveFilePicker?: (options?: unknown) => Promise<{
        createWritable: () => Promise<{
          write: (data: Blob) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    }
  ).showSaveFilePicker;
  if (!picker) return { kind: 'download' };
  try {
    const handle = await picker({
      suggestedName,
      types: [{ description: 'WebM video', accept: { 'video/webm': ['.webm'] } }],
    });
    return {
      kind: 'handle',
      write: async (blob: Blob) => {
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
      },
    };
  } catch {
    return null; // Cancelled: abort cleanly before recording.
  }
}
