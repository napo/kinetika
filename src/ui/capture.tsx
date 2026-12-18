// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Phase 10 camera capture: webcam/USB cameras exposed through the
 * standard getUserMedia API (web and desktop webview), live preview,
 * recording to a file, and delayed replay for training feedback.
 * Driver-based machine-vision cameras are out of scope (declared in
 * the UI and in docs/ROADMAP.md). Delayed replay samples bounded
 * JPEG frames into a ring buffer (src/core/capture.ts); recording
 * uses MediaRecorder with negotiated mime (Firefox WebM, Safari
 * MP4). A finished recording can be opened straight in analysis,
 * where frame stepping and all tools apply.
 *
 * Dual capture runs two independent getUserMedia streams (A and B)
 * side by side, each with its own delay buffer/canvas under one
 * shared delay/mirror/resolution control. Record start/stop is
 * issued to both MediaRecorders back-to-back in the same tick with
 * one shared start timestamp; that is software synchronisation
 * only (typically within a frame or two, never genlock), and the
 * UI says so. Selecting the same device twice is refused up front,
 * and if the browser still hands back the same physical device for
 * both requests the session is torn down with an explicit error
 * instead of silently recording one camera twice.
 *
 * Capture triggers (Kinovea-style): motion (mean absolute difference
 * of downscaled grayscale frames), audio (microphone RMS through an
 * AnalyserNode; audio is requested only in audio trigger mode and
 * is never recorded), or a manual trigger button. When a trigger
 * fires, recording starts immediately and the pre-roll seconds
 * already sitting in the delay ring buffer are exported as a ZIP
 * of JPEG frames (A/ and B/ folders in dual mode, plus a numeric
 * manifest.json) — a frame sequence, honestly not a video clip,
 * because MediaRecorder cannot prepend the past. In motion/audio
 * mode recording auto-stops after the level stays below the
 * threshold for the configured seconds, and re-arms only once the
 * level has dropped below the threshold again (hysteresis), so a
 * manual stop during activity does not instantly restart.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DELAY_MAX_FRAMES,
  DELAY_OPTIONS_SEC,
  DELAY_SAMPLE_FPS,
  DelayBuffer,
  MAX_DELAY_SEC,
  pickRecordingMime,
  recordingFileName,
} from '../core/capture';
import { formatStopwatch } from '../core/annotations';
import { buildZip, type ZipEntry } from '../core/zip';
import type { Translate } from './shell';

interface CaptureViewProps {
  t: Translate;
  onOpenRecording: (file: File) => void;
}

type PaneId = 'A' | 'B';
type TriggerMode = 'off' | 'motion' | 'audio' | 'manual';

interface Recording {
  id: number;
  pane: PaneId;
  file: File;
  url: string;
}

interface PreRollClip {
  id: number;
  name: string;
  url: string;
  size: number;
  frames: number;
}

interface Status {
  // New capture.* keys are added to the dictionaries by the parent;
  // the key is stored so the message follows language switches.
  key: string;
  vars?: Record<string, string | number>;
}

const PANES: readonly PaneId[] = ['A', 'B'];
/** Downscaled motion-analysis frame size (grayscale, CPU-cheap). */
const MOTION_WIDTH = 64;
const MOTION_HEIGHT = 36;

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function CaptureView({ t, onOpenRecording }: CaptureViewProps) {
  const videoRefs = useRef<Record<PaneId, HTMLVideoElement | null>>({ A: null, B: null });
  const canvasRefs = useRef<Record<PaneId, HTMLCanvasElement | null>>({ A: null, B: null });
  const streamRefs = useRef<Record<PaneId, MediaStream | null>>({ A: null, B: null });
  const recorderRefs = useRef<Record<PaneId, MediaRecorder | null>>({ A: null, B: null });
  const chunksRefs = useRef<Record<PaneId, Blob[]>>({ A: [], B: [] });
  const bufferRefs = useRef<Record<PaneId, DelayBuffer<string>>>({
    A: new DelayBuffer<string>(MAX_DELAY_SEC, DELAY_MAX_FRAMES),
    B: new DelayBuffer<string>(MAX_DELAY_SEC, DELAY_MAX_FRAMES),
  });
  const prevMotionRefs = useRef<Record<PaneId, Uint8Array | null>>({ A: null, B: null });
  const motionLevelRef = useRef(0);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioTokenRef = useRef(0);
  const recordingRef = useRef(false);
  const armedRef = useRef(true);
  const lastAboveRef = useRef<number | null>(null);
  const idRef = useRef(0);
  const urlsRef = useRef<string[]>([]);

  const [supported] = useState(
    () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
  );
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [deviceIdB, setDeviceIdB] = useState('');
  const [dual, setDual] = useState(false);
  const [resolution, setResolution] = useState('1280x720');
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordStartedAt, setRecordStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [delaySec, setDelaySec] = useState(0);
  const [mirror, setMirror] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [preRolls, setPreRolls] = useState<PreRollClip[]>([]);
  const [delayReady, setDelayReady] = useState<Record<PaneId, boolean>>({ A: false, B: false });
  const [triggerMode, setTriggerMode] = useState<TriggerMode>('off');
  const [thresholdPct, setThresholdPct] = useState(8);
  const [preRollSec, setPreRollSec] = useState(3);
  const [autoStopSec, setAutoStopSec] = useState(5);
  const [levelPct, setLevelPct] = useState(0);

  // Refs mirrored for the requestAnimationFrame loop.
  const delayRef = useRef(0);
  delayRef.current = delaySec;
  const dualRef = useRef(false);
  dualRef.current = dual;
  const triggerModeRef = useRef<TriggerMode>('off');
  triggerModeRef.current = triggerMode;
  const thresholdRef = useRef(thresholdPct);
  thresholdRef.current = thresholdPct;
  const preRollRef = useRef(preRollSec);
  preRollRef.current = preRollSec;
  const autoStopRef = useRef(autoStopSec);
  autoStopRef.current = autoStopSec;
  const tRef = useRef(t);
  tRef.current = t;

  const activePanes = useCallback((): PaneId[] => (dualRef.current ? ['A', 'B'] : ['A']), []);

  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((device) => device.kind === 'videoinput'));
    } catch {
      // Device list is a nicety; default camera still works.
    }
  }, []);

  useEffect(() => {
    if (supported) void refreshDevices();
  }, [supported, refreshDevices]);

  const stopAudio = useCallback(() => {
    audioTokenRef.current += 1;
    analyserRef.current = null;
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
  }, []);

  const stopRecording = useCallback((reason: 'manual' | 'auto' | 'teardown') => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    // Require the level to drop below the threshold before the next
    // automatic trigger, even after a manual stop during activity.
    armedRef.current = false;
    lastAboveRef.current = null;
    for (const pane of PANES) {
      const recorder = recorderRefs.current[pane];
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }
    setRecording(false);
    setRecordStartedAt(null);
    setElapsed(0);
    if (reason === 'auto') setStatus({ key: 'capture.triggerAutoStopped' });
  }, []);

  const stopStream = useCallback(() => {
    stopRecording('teardown');
    stopAudio();
    for (const pane of PANES) {
      streamRefs.current[pane]?.getTracks().forEach((track) => track.stop());
      streamRefs.current[pane] = null;
      bufferRefs.current[pane].clear();
      prevMotionRefs.current[pane] = null;
      const video = videoRefs.current[pane];
      if (video) video.srcObject = null;
    }
    motionLevelRef.current = 0;
    armedRef.current = true;
    setLevelPct(0);
    setRunning(false);
  }, [stopAudio, stopRecording]);

  // Unmount: release devices and object URLs.
  useEffect(
    () => () => {
      stopStream();
      urlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      void audioContextRef.current?.close().catch(() => undefined);
    },
    [stopStream],
  );

  /**
   * Create/resume the AudioContext inside a user gesture (start
   * button, trigger select) so it is not born suspended; the
   * microphone stream itself is requested by the effect below, and
   * only while the audio trigger is selected.
   */
  const ensureAudioContext = useCallback(() => {
    if (typeof AudioContext === 'undefined') return;
    if (!audioContextRef.current) audioContextRef.current = new AudioContext();
    void audioContextRef.current.resume().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!running || triggerMode !== 'audio') {
      stopAudio();
      return undefined;
    }
    const token = audioTokenRef.current + 1;
    audioTokenRef.current = token;
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        if (audioTokenRef.current !== token) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        ensureAudioContext();
        const context = audioContextRef.current;
        if (!context) throw new Error('no AudioContext');
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        context.createMediaStreamSource(stream).connect(analyser);
        audioStreamRef.current = stream;
        analyserRef.current = analyser;
      } catch {
        if (audioTokenRef.current === token) setError(tRef.current('capture.audioDenied'));
      }
    })();
    return () => stopAudio();
  }, [running, triggerMode, ensureAudioContext, stopAudio]);

  const start = useCallback(async () => {
    setError(null);
    setStatus(null);
    if (dual && deviceId && deviceId === deviceIdB) {
      setError(t('capture.sameDevice'));
      return;
    }
    if (triggerMode === 'audio') ensureAudioContext();
    const [width, height] = resolution.split('x').map(Number);
    const constraints = (id: string): MediaStreamConstraints => ({
      video: {
        ...(id ? { deviceId: { exact: id } } : {}),
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 60 },
      },
      audio: false,
    });
    let streamA: MediaStream;
    try {
      streamA = await navigator.mediaDevices.getUserMedia(constraints(deviceId));
    } catch {
      setError(t('capture.denied'));
      return;
    }
    streamRefs.current.A = streamA;
    if (dual) {
      let streamB: MediaStream;
      try {
        streamB = await navigator.mediaDevices.getUserMedia(constraints(deviceIdB));
      } catch {
        streamA.getTracks().forEach((track) => track.stop());
        streamRefs.current.A = null;
        setError(t('capture.secondDenied'));
        return;
      }
      // Honest same-device check: two "default" selections (or a
      // browser remapping) can return the same physical camera.
      const actualA = streamA.getVideoTracks()[0]?.getSettings().deviceId;
      const actualB = streamB.getVideoTracks()[0]?.getSettings().deviceId;
      if (actualA && actualB && actualA === actualB) {
        streamA.getTracks().forEach((track) => track.stop());
        streamB.getTracks().forEach((track) => track.stop());
        streamRefs.current.A = null;
        setError(t('capture.sameDevice'));
        return;
      }
      streamRefs.current.B = streamB;
    }
    for (const pane of dual ? PANES : (['A'] as PaneId[])) {
      const video = videoRefs.current[pane];
      if (video) {
        video.srcObject = streamRefs.current[pane];
        await video.play().catch(() => undefined);
      }
      bufferRefs.current[pane].clear();
      prevMotionRefs.current[pane] = null;
    }
    armedRef.current = true;
    setRunning(true);
    void refreshDevices();
  }, [dual, deviceId, deviceIdB, resolution, triggerMode, ensureAudioContext, refreshDevices, t]);

  /**
   * Export the pre-roll seconds from the ring buffers as a ZIP of
   * JPEG frames. DelayBuffer exposes no frame list, so frames are
   * collected by stepping frameAt() from the oldest delay down to
   * live and de-duplicating by timestamp. Fewer frames than
   * requested simply means the buffer had not filled yet; the
   * manifest records what was actually saved.
   */
  const exportPreRoll = useCallback(
    (triggerNowSec: number): number => {
      const seconds = preRollRef.current;
      if (seconds <= 0) return 0;
      const entries: ZipEntry[] = [];
      const manifest: Record<string, unknown> = {
        format: 'kinetika-preroll-jpeg-sequence',
        sampleFps: DELAY_SAMPLE_FPS,
        requestedSeconds: seconds,
        panes: {} as Record<string, unknown>,
      };
      let total = 0;
      for (const pane of activePanes()) {
        const buffer = bufferRefs.current[pane];
        const seen = new Set<number>();
        const frames: { time: number; dataUrl: string }[] = [];
        for (let delay = seconds; delay >= 0; delay -= 1 / DELAY_SAMPLE_FPS) {
          const entry = buffer.frameAt(triggerNowSec, delay);
          if (!entry || seen.has(entry.time)) continue;
          if (entry.time < triggerNowSec - seconds - 1 / DELAY_SAMPLE_FPS) continue;
          seen.add(entry.time);
          frames.push({ time: entry.time, dataUrl: entry.frame });
        }
        frames.sort((a, b) => a.time - b.time);
        frames.forEach((frame, index) => {
          entries.push({
            name: `${pane}/frame-${String(index + 1).padStart(4, '0')}.jpg`,
            data: dataUrlToBytes(frame.dataUrl),
          });
        });
        (manifest.panes as Record<string, unknown>)[pane] = {
          frames: frames.length,
          offsetsSec: frames.map((frame) =>
            Number((frame.time - triggerNowSec).toFixed(3)),
          ),
        };
        total += frames.length;
      }
      if (total === 0) return 0;
      entries.push({
        name: 'manifest.json',
        data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
      });
      const zip = buildZip(entries);
      const blob = new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      urlsRef.current.push(url);
      const name = `kinetika-preroll-${stamp(new Date())}.zip`;
      idRef.current += 1;
      const clip: PreRollClip = { id: idRef.current, name, url, size: blob.size, frames: total };
      setPreRolls((previous) => [clip, ...previous]);
      return total;
    },
    [activePanes],
  );

  const startRecording = useCallback((): boolean => {
    if (recordingRef.current) return true;
    const panes = activePanes().filter((pane) => streamRefs.current[pane]);
    if (panes.length === 0) return false;
    if (typeof MediaRecorder === 'undefined') {
      setError(t('capture.noRecorder'));
      return false;
    }
    const mime = pickRecordingMime((candidate) => MediaRecorder.isTypeSupported(candidate));
    if (!mime) {
      setError(t('capture.noRecorder'));
      return false;
    }
    // One shared start timestamp; recorders are created first, then
    // started back-to-back in the same tick for the closest sync
    // software can offer.
    const startedAt = new Date();
    const recorders: { pane: PaneId; recorder: MediaRecorder }[] = [];
    for (const pane of panes) {
      const stream = streamRefs.current[pane] as MediaStream;
      chunksRefs.current[pane] = [];
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRefs.current[pane].push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRefs.current[pane], { type: mime });
        let name = recordingFileName(startedAt, mime);
        if (dualRef.current) {
          const dot = name.lastIndexOf('.');
          name = `${name.slice(0, dot)}-${pane}${name.slice(dot)}`;
        }
        const file = new File([blob], name, { type: mime });
        const url = URL.createObjectURL(blob);
        urlsRef.current.push(url);
        idRef.current += 1;
        const item: Recording = { id: idRef.current, pane, file, url };
        setRecordings((previous) =>
          [item, ...previous].sort((a, b) => b.id - a.id || a.pane.localeCompare(b.pane)),
        );
      };
      recorder.onerror = () => setError(t('capture.noRecorder'));
      recorderRefs.current[pane] = recorder;
      recorders.push({ pane, recorder });
    }
    for (const { recorder } of recorders) recorder.start(1000);
    recordingRef.current = true;
    lastAboveRef.current = performance.now() / 1000;
    setRecording(true);
    setRecordStartedAt(startedAt.getTime());
    setElapsed(0);
    return true;
  }, [activePanes, t]);

  /** Trigger fired: save pre-roll first, then record from now. */
  const fireTrigger = useCallback(() => {
    if (recordingRef.current) return;
    armedRef.current = false;
    const frames = exportPreRoll(performance.now() / 1000);
    const started = startRecording();
    if (frames > 0) {
      setStatus({ key: 'capture.prerollSaved', vars: { count: frames } });
    } else if (started) {
      setStatus({ key: 'capture.triggerFired' });
    }
  }, [exportPreRoll, startRecording]);

  const fireTriggerRef = useRef(fireTrigger);
  fireTriggerRef.current = fireTrigger;
  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

  const toggleRecording = useCallback(() => {
    if (recordingRef.current) stopRecording('manual');
    else startRecording();
  }, [startRecording, stopRecording]);

  const manualTrigger = useCallback(() => {
    if (recordingRef.current) stopRecording('manual');
    else fireTrigger();
  }, [fireTrigger, stopRecording]);

  // Sampler + delayed-replay renderer + trigger evaluation.
  useEffect(() => {
    if (!running) return undefined;
    const sampleCanvas = document.createElement('canvas');
    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = MOTION_WIDTH;
    motionCanvas.height = MOTION_HEIGHT;
    const audioData = new Float32Array(2048);
    let lastSample = 0;
    let lastLevelUi = 0;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = performance.now() / 1000;
      const panes = dualRef.current ? PANES : (['A'] as PaneId[]);
      const sampling = now - lastSample >= 1 / DELAY_SAMPLE_FPS;
      if (sampling) lastSample = now;
      let motion = 0;
      for (const pane of panes) {
        const video = videoRefs.current[pane];
        if (!video || video.videoWidth === 0) continue;
        if (sampling) {
          const scale = Math.min(1, 854 / video.videoWidth);
          sampleCanvas.width = Math.round(video.videoWidth * scale);
          sampleCanvas.height = Math.round(video.videoHeight * scale);
          const ctx = sampleCanvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, sampleCanvas.width, sampleCanvas.height);
            bufferRefs.current[pane].push(now, sampleCanvas.toDataURL('image/jpeg', 0.72));
          }
          // Motion level: mean absolute grayscale difference of a
          // 64x36 downscale versus the previous sampled frame.
          const mctx = motionCanvas.getContext('2d', { willReadFrequently: true });
          if (mctx) {
            mctx.drawImage(video, 0, 0, MOTION_WIDTH, MOTION_HEIGHT);
            const pixels = mctx.getImageData(0, 0, MOTION_WIDTH, MOTION_HEIGHT).data;
            const gray = new Uint8Array(MOTION_WIDTH * MOTION_HEIGHT);
            for (let i = 0; i < gray.length; i++) {
              gray[i] =
                ((pixels[i * 4] as number) +
                  (pixels[i * 4 + 1] as number) +
                  (pixels[i * 4 + 2] as number)) /
                3;
            }
            const previous = prevMotionRefs.current[pane];
            if (previous) {
              let sum = 0;
              for (let i = 0; i < gray.length; i++) {
                sum += Math.abs((gray[i] as number) - (previous[i] as number));
              }
              motion = Math.max(motion, sum / gray.length / 255);
            }
            prevMotionRefs.current[pane] = gray;
          }
        }
        const delay = delayRef.current;
        const canvas = canvasRefs.current[pane];
        if (delay > 0 && canvas) {
          const entry = bufferRefs.current[pane].frameAt(now, delay);
          setDelayReady((previous) =>
            previous[pane] === Boolean(entry)
              ? previous
              : { ...previous, [pane]: Boolean(entry) },
          );
          if (entry) {
            const image = new Image();
            image.onload = () => {
              if (canvas.width !== image.width) {
                canvas.width = image.width;
                canvas.height = image.height;
              }
              canvas.getContext('2d')?.drawImage(image, 0, 0);
            };
            image.src = entry.frame;
          }
        }
      }
      if (sampling) motionLevelRef.current = motion;

      // Trigger evaluation.
      const mode = triggerModeRef.current;
      let level = 0;
      if (mode === 'motion') {
        level = motionLevelRef.current;
      } else if (mode === 'audio' && analyserRef.current) {
        const analyser = analyserRef.current;
        const data =
          analyser.fftSize === audioData.length
            ? audioData
            : new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += (data[i] as number) ** 2;
        level = Math.sqrt(sum / data.length); // RMS, 0..1
      }
      if (mode === 'motion' || mode === 'audio') {
        const threshold = thresholdRef.current / 100;
        if (level >= threshold) {
          lastAboveRef.current = now;
          if (!recordingRef.current && armedRef.current) fireTriggerRef.current();
        } else {
          if (!recordingRef.current && level < threshold * 0.8) armedRef.current = true;
          if (
            recordingRef.current &&
            lastAboveRef.current !== null &&
            now - lastAboveRef.current >= autoStopRef.current
          ) {
            stopRecordingRef.current('auto');
          }
        }
        if (now - lastLevelUi >= 0.15) {
          lastLevelUi = now;
          setLevelPct(Math.min(100, Math.round(level * 100)));
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  useEffect(() => {
    if (!recording || recordStartedAt === null) return undefined;
    const timer = window.setInterval(
      () => setElapsed((Date.now() - recordStartedAt) / 1000),
      200,
    );
    return () => window.clearInterval(timer);
  }, [recording, recordStartedAt]);

  const removeRecording = useCallback((item: Recording) => {
    URL.revokeObjectURL(item.url);
    urlsRef.current = urlsRef.current.filter((url) => url !== item.url);
    setRecordings((previous) => previous.filter((entry) => entry.id !== item.id));
  }, []);

  const removePreRoll = useCallback((clip: PreRollClip) => {
    URL.revokeObjectURL(clip.url);
    urlsRef.current = urlsRef.current.filter((url) => url !== clip.url);
    setPreRolls((previous) => previous.filter((entry) => entry.id !== clip.id));
  }, []);

  if (!supported) {
    return (
      <section className="capture-view" aria-label={t('capture.title')}>
        <h2>{t('capture.title')}</h2>
        <p className="hint-text">{t('capture.unsupported')}</p>
        <p className="hint-text">{t('capture.hint')}</p>
      </section>
    );
  }

  const deviceOptions = (value: string, onChange: (id: string) => void) => (
    <select value={value} disabled={running} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t('capture.defaultDevice')}</option>
      {devices.map((device, index) => (
        <option key={device.deviceId || index} value={device.deviceId}>
          {device.label || `${t('capture.device')} ${index + 1}`}
        </option>
      ))}
    </select>
  );

  const paneStage = (pane: PaneId) => (
    <div
      key={pane}
      style={{
        flex: 1,
        minWidth: 0,
        position: 'relative',
        display: pane === 'B' && !dual ? 'none' : 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <video
        ref={(element) => {
          videoRefs.current[pane] = element;
        }}
        className="capture-video"
        playsInline
        muted
        style={{
          display: delaySec > 0 ? 'none' : 'block',
          transform: mirror ? 'scaleX(-1)' : undefined,
        }}
      />
      <canvas
        ref={(element) => {
          canvasRefs.current[pane] = element;
        }}
        className="capture-video"
        style={{
          display: delaySec > 0 ? 'block' : 'none',
          transform: mirror ? 'scaleX(-1)' : undefined,
        }}
      />
      {dual && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            padding: '2px 8px',
            borderRadius: 6,
            background: 'rgba(0,0,0,0.55)',
            color: '#fff',
            fontWeight: 700,
          }}
        >
          {pane}
        </span>
      )}
      {running && delaySec > 0 && !delayReady[pane] && (
        <p className="hint-text capture-empty">{t('capture.delayFilling')}</p>
      )}
    </div>
  );

  const triggerActive = triggerMode === 'motion' || triggerMode === 'audio';

  return (
    <section className="capture-view" aria-label={t('capture.title')}>
      <div className="capture-stage" style={{ display: 'flex', gap: 8 }}>
        {paneStage('A')}
        {paneStage('B')}
        {!running && <p className="hint-text capture-empty">{t('capture.hint')}</p>}
      </div>
      <div className="capture-controls">
        <h2>{t('capture.title')}</h2>
        <label>
          {dual ? `${t('capture.device')} A` : t('capture.device')}
          {deviceOptions(deviceId, setDeviceId)}
        </label>
        <label className="capture-check">
          <input
            type="checkbox"
            checked={dual}
            disabled={running}
            onChange={(event) => setDual(event.target.checked)}
          />
          {t('capture.dual')}
        </label>
        {dual && (
          <>
            <label>
              {`${t('capture.device')} B`}
              {deviceOptions(deviceIdB, setDeviceIdB)}
            </label>
            <p className="hint-text">{t('capture.dualHint')}</p>
          </>
        )}
        <label>
          {t('capture.resolution')}
          <select
            value={resolution}
            disabled={running}
            onChange={(event) => setResolution(event.target.value)}
          >
            <option value="640x480">640×480</option>
            <option value="1280x720">1280×720</option>
            <option value="1920x1080">1920×1080</option>
          </select>
        </label>
        <label>
          {t('capture.delay')}
          <select
            value={delaySec}
            onChange={(event) => setDelaySec(Number(event.target.value))}
          >
            {DELAY_OPTIONS_SEC.map((sec) => (
              <option key={sec} value={sec}>
                {sec === 0 ? t('capture.live') : t('capture.delaySec', { sec })}
              </option>
            ))}
          </select>
        </label>
        <label className="capture-check">
          <input
            type="checkbox"
            checked={mirror}
            onChange={(event) => setMirror(event.target.checked)}
          />
          {t('capture.mirror')}
        </label>

        <label>
          {t('capture.trigger')}
          <select
            value={triggerMode}
            onChange={(event) => {
              const mode = event.target.value as TriggerMode;
              if (mode === 'audio') ensureAudioContext();
              setTriggerMode(mode);
              setLevelPct(0);
              prevMotionRefs.current = { A: null, B: null };
            }}
          >
            <option value="off">{t('capture.triggerOff')}</option>
            <option value="motion">{t('capture.triggerMotion')}</option>
            <option value="audio">{t('capture.triggerAudio')}</option>
            <option value="manual">{t('capture.triggerManual')}</option>
          </select>
        </label>
        {triggerMode !== 'off' && <p className="hint-text">{t('capture.triggerHint')}</p>}
        {triggerMode === 'audio' && (
          <p className="hint-text">{t('capture.triggerAudioHint')}</p>
        )}
        {triggerActive && (
          <>
            <label>
              {`${t('capture.threshold')}: ${thresholdPct}%`}
              <input
                type="range"
                min={1}
                max={60}
                step={1}
                value={thresholdPct}
                onChange={(event) => setThresholdPct(Number(event.target.value))}
              />
            </label>
            <div aria-label={t('capture.level')}>
              <div
                style={{
                  height: 8,
                  borderRadius: 4,
                  background: 'var(--border, #334)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${levelPct}%`,
                    background: levelPct >= thresholdPct ? '#c0392b' : '#7f8c8d',
                  }}
                />
              </div>
              <p className="hint-text">{`${t('capture.level')}: ${levelPct}%`}</p>
            </div>
            <label>
              {t('capture.autoStop')}
              <select
                value={autoStopSec}
                onChange={(event) => setAutoStopSec(Number(event.target.value))}
              >
                {[2, 5, 10].map((sec) => (
                  <option key={sec} value={sec}>
                    {t('capture.seconds', { sec })}
                  </option>
                ))}
              </select>
            </label>
            {running && !recording && (
              <p className="hint-text">{t('capture.triggerArmed')}</p>
            )}
          </>
        )}
        {triggerMode !== 'off' && (
          <label>
            {`${t('capture.preroll')}: ${t('capture.seconds', { sec: preRollSec })}`}
            <input
              type="range"
              min={0}
              max={10}
              step={1}
              value={preRollSec}
              onChange={(event) => setPreRollSec(Number(event.target.value))}
            />
          </label>
        )}

        <div className="group">
          {!running ? (
            <button type="button" className="primary" onClick={() => void start()}>
              {t('capture.start')}
            </button>
          ) : (
            <>
              {triggerMode === 'manual' ? (
                <button
                  type="button"
                  className="primary"
                  onClick={manualTrigger}
                >
                  {recording
                    ? `${t('capture.manualTriggerStop')} · ${t('capture.recording', { time: formatStopwatch(elapsed) })}`
                    : t('capture.manualTrigger')}
                </button>
              ) : (
                <button
                  type="button"
                  className={recording ? 'primary' : undefined}
                  onClick={toggleRecording}
                >
                  {recording
                    ? `${t('capture.stopRecording')} · ${t('capture.recording', { time: formatStopwatch(elapsed) })}`
                    : t('capture.record')}
                </button>
              )}
              <button type="button" onClick={stopStream}>
                {t('capture.stop')}
              </button>
            </>
          )}
        </div>
        {error && <p className="hint-text" role="alert">{error}</p>}
        {status && (
          <p className="hint-text" role="status">
            {t(status.key as Parameters<Translate>[0], status.vars)}
          </p>
        )}
        {recordings.length > 0 && (
          <div className="capture-last">
            <p className="hint-text">{t('capture.recordings')}</p>
            {recordings.map((item) => (
              <div key={item.id}>
                <p className="hint-text">
                  {`${item.pane} · ${t('capture.lastRecording', {
                    name: item.file.name,
                    size: `${Math.max(1, Math.round(item.file.size / 1024))} KB`,
                  })}`}
                </p>
                <div className="group">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => onOpenRecording(item.file)}
                  >
                    {t('capture.openInAnalysis')}
                  </button>
                  <a href={item.url} download={item.file.name}>
                    {t('capture.download')}
                  </a>
                  <button type="button" onClick={() => removeRecording(item)}>
                    {t('capture.remove')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {preRolls.length > 0 && (
          <div className="capture-last">
            {preRolls.map((clip) => (
              <div key={clip.id}>
                <p className="hint-text">
                  {t('capture.prerollItem', {
                    name: clip.name,
                    size: `${Math.max(1, Math.round(clip.size / 1024))} KB`,
                    count: clip.frames,
                  })}
                </p>
                <div className="group">
                  <a href={clip.url} download={clip.name}>
                    {t('capture.prerollDownload')}
                  </a>
                  <button type="button" onClick={() => removePreRoll(clip)}>
                    {t('capture.remove')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="hint-text">{t('capture.hint')}</p>
      </div>
    </section>
  );
}
