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
import type { Translate } from './shell';

interface CaptureViewProps {
  t: Translate;
  onOpenRecording: (file: File) => void;
}

interface Recording {
  file: File;
  url: string;
}

export function CaptureView({ t, onOpenRecording }: CaptureViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const delayedCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bufferRef = useRef(new DelayBuffer<string>(MAX_DELAY_SEC, DELAY_MAX_FRAMES));
  const delayRef = useRef(0);

  const [supported] = useState(
    () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
  );
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [resolution, setResolution] = useState('1280x720');
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordStartedAt, setRecordStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [delaySec, setDelaySec] = useState(0);
  const [mirror, setMirror] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRecording, setLastRecording] = useState<Recording | null>(null);
  const [delayReady, setDelayReady] = useState(false);

  delayRef.current = delaySec;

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

  const stopStream = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    bufferRef.current.clear();
    setRunning(false);
    setRecording(false);
  }, []);

  useEffect(() => stopStream, [stopStream]);

  const start = useCallback(async () => {
    setError(null);
    const [width, height] = resolution.split('x').map(Number);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          width: { ideal: width },
          height: { ideal: height },
          frameRate: { ideal: 60 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      bufferRef.current.clear();
      setRunning(true);
      void refreshDevices();
    } catch {
      setError(t('capture.denied'));
    }
  }, [deviceId, resolution, refreshDevices, t]);

  // Delayed-replay sampler + renderer.
  useEffect(() => {
    if (!running) return undefined;
    const sampleCanvas = document.createElement('canvas');
    let lastSample = 0;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const video = videoRef.current;
      if (!video || video.videoWidth === 0) return;
      const now = performance.now() / 1000;
      if (now - lastSample >= 1 / DELAY_SAMPLE_FPS) {
        lastSample = now;
        const scale = Math.min(1, 854 / video.videoWidth);
        sampleCanvas.width = Math.round(video.videoWidth * scale);
        sampleCanvas.height = Math.round(video.videoHeight * scale);
        const ctx = sampleCanvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, sampleCanvas.width, sampleCanvas.height);
          bufferRef.current.push(now, sampleCanvas.toDataURL('image/jpeg', 0.72));
        }
      }
      const delay = delayRef.current;
      const canvas = delayedCanvasRef.current;
      if (delay > 0 && canvas) {
        const entry = bufferRef.current.frameAt(now, delay);
        setDelayReady(Boolean(entry));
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

  const toggleRecording = useCallback(() => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    const stream = streamRef.current;
    if (!stream) return;
    if (typeof MediaRecorder === 'undefined') {
      setError(t('capture.noRecorder'));
      return;
    }
    const mime = pickRecordingMime((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    if (!mime) {
      setError(t('capture.noRecorder'));
      return;
    }
    chunksRef.current = [];
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mime });
      const name = recordingFileName(new Date(), mime);
      const file = new File([blob], name, { type: mime });
      setLastRecording((previous) => {
        if (previous) URL.revokeObjectURL(previous.url);
        return { file, url: URL.createObjectURL(blob) };
      });
      setRecording(false);
      setRecordStartedAt(null);
      setElapsed(0);
    };
    recorderRef.current = recorder;
    recorder.start(1000);
    setRecording(true);
    setRecordStartedAt(Date.now());
  }, [recording, t]);

  if (!supported) {
    return (
      <section className="capture-view" aria-label={t('capture.title')}>
        <h2>{t('capture.title')}</h2>
        <p className="hint-text">{t('capture.unsupported')}</p>
        <p className="hint-text">{t('capture.hint')}</p>
      </section>
    );
  }

  return (
    <section className="capture-view" aria-label={t('capture.title')}>
      <div className="capture-stage">
        <video
          ref={videoRef}
          className="capture-video"
          playsInline
          muted
          style={{
            display: delaySec > 0 ? 'none' : 'block',
            transform: mirror ? 'scaleX(-1)' : undefined,
          }}
        />
        <canvas
          ref={delayedCanvasRef}
          className="capture-video"
          style={{
            display: delaySec > 0 ? 'block' : 'none',
            transform: mirror ? 'scaleX(-1)' : undefined,
          }}
        />
        {!running && <p className="hint-text capture-empty">{t('capture.hint')}</p>}
        {running && delaySec > 0 && !delayReady && (
          <p className="hint-text capture-empty">{t('capture.delayFilling')}</p>
        )}
      </div>
      <div className="capture-controls">
        <h2>{t('capture.title')}</h2>
        <label>
          {t('capture.device')}
          <select
            value={deviceId}
            disabled={running}
            onChange={(event) => setDeviceId(event.target.value)}
          >
            <option value="">{t('capture.defaultDevice')}</option>
            {devices.map((device, index) => (
              <option key={device.deviceId || index} value={device.deviceId}>
                {device.label || `${t('capture.device')} ${index + 1}`}
              </option>
            ))}
          </select>
        </label>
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
        <div className="group">
          {!running ? (
            <button type="button" className="primary" onClick={() => void start()}>
              {t('capture.start')}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={recording ? 'primary' : undefined}
                onClick={toggleRecording}
              >
                {recording
                  ? `${t('capture.stopRecording')} · ${t('capture.recording', { time: formatStopwatch(elapsed) })}`
                  : t('capture.record')}
              </button>
              <button type="button" onClick={stopStream}>
                {t('capture.stop')}
              </button>
            </>
          )}
        </div>
        {error && <p className="hint-text" role="alert">{error}</p>}
        {lastRecording && (
          <div className="capture-last">
            <p className="hint-text">
              {t('capture.lastRecording', {
                name: lastRecording.file.name,
                size: `${Math.max(1, Math.round(lastRecording.file.size / 1024))} KB`,
              })}
            </p>
            <div className="group">
              <button
                type="button"
                className="primary"
                onClick={() => onOpenRecording(lastRecording.file)}
              >
                {t('capture.openInAnalysis')}
              </button>
              <a href={lastRecording.url} download={lastRecording.file.name}>
                {t('capture.download')}
              </a>
            </div>
          </div>
        )}
        <p className="hint-text">{t('capture.hint')}</p>
      </div>
    </section>
  );
}
