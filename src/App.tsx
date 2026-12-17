// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_FPS,
  EMPTY_LOOP,
  FPS_OPTIONS,
  PLAYBACK_RATES,
  formatDuration,
  formatRate,
  formatTimecode,
  loopJumpTarget,
  loopRange,
  stepFrameTime,
  timeToFrame,
  totalFrames,
  type LoopSegment,
} from './core/playback';
import {
  DEFAULT_PERFORMANCE_MODE,
  PERFORMANCE_MODES,
  isPerformanceMode,
  recommendProxy,
  type PerformanceMode,
} from './core/performance';
import { formatFileSize, formatFps, proxyDecision } from './core/engine';
import {
  ANNOTATION_COLORS,
  TOOL_POINT_COUNT,
  hitTestAnnotation,
  measureAnnotation,
  nearestPointIndex,
  newAnnotationId,
  translateAnnotation,
  visibleAnnotations,
  type Annotation,
  type AnnotationType,
} from './core/annotations';
import {
  applyHomography,
  invertHomography,
  reprojectionError,
  type Point,
} from './core/homography';
import {
  PLANE_PRESETS,
  calibrationTargets,
  isInsidePlane,
  planePreset,
} from './core/plane';
import {
  annotationsToCsv,
  calibrationHomography,
  emptyProject,
  parseProject,
  serializeProject,
  type CalibrationPoint,
  type ProjectFile,
} from './core/project';
import {
  engineErrorKey,
  extractFrame,
  makeProxy,
  onProxyProgress,
  probeVideo,
  type VideoProbe,
} from './platform/ffmpegEngine';
import {
  isTauri,
  looksLikeVideo,
  pickVideoNative,
  sourceFromFile,
  sourceFromPath,
} from './platform/openVideo';
import { Html5Player } from './player/html5Player';
import type { VideoMetadata, VideoPlayer, VideoSource } from './player/types';
import { LANGUAGES, isLanguage, useI18n, type TranslationKey } from './i18n';
import { AnnotationOverlay, MiniPlane, SpeedChart } from './ui/overlay';
import {
  TRACK_COLORS,
  emptyTrack,
  nudgeLastSample,
  removeLastSample,
  trackKinematics,
  trackPathLength,
  tracksToCsv,
  upsertSample,
  type Track,
} from './core/tracks';
import { extractTemplate, matchTemplate } from './core/matcher';
import { captureFrameGray } from './platform/frameCapture';

declare const __APP_VERSION__: string;

type Tool = 'select' | AnnotationType | 'eraser' | 'calibrate' | 'track';

const TOOLS: readonly { id: Tool; labelKey: TranslationKey; hintKey: TranslationKey }[] = [
  { id: 'select', labelKey: 'tools.select', hintKey: 'tools.hintSelect' },
  { id: 'marker', labelKey: 'tools.marker', hintKey: 'tools.hintMarker' },
  { id: 'line', labelKey: 'tools.line', hintKey: 'tools.hintLine' },
  { id: 'angle', labelKey: 'tools.angle', hintKey: 'tools.hintAngle' },
  { id: 'freehand', labelKey: 'tools.freehand', hintKey: 'tools.hintFreehand' },
  { id: 'text', labelKey: 'tools.text', hintKey: 'tools.hintText' },
  { id: 'eraser', labelKey: 'tools.eraser', hintKey: 'tools.hintEraser' },
  { id: 'calibrate', labelKey: 'tools.calibrate', hintKey: 'calibration.dragHint' },
  { id: 'track', labelKey: 'tools.track', hintKey: 'tools.hintTrack' },
];

const AUTOSAVE_KEY = 'kinetika-project-autosave-v1';
const DURATION_OPTIONS = ['1', '3', '5', '10', 'always'] as const;

interface Snapshot {
  annotations: Annotation[];
  tracks: Track[];
  calibration: CalibrationPoint[];
  presetId: string;
  planeWidth: number;
  planeHeight: number;
}

function downloadText(filename: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function App() {
  const { t, language, setLanguage } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<VideoPlayer | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLElement>(null);

  const [source, setSource] = useState<VideoSource | null>(null);
  const [meta, setMeta] = useState<VideoMetadata>({ duration: Number.NaN, width: 0, height: 0 });
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [rate, setRate] = useState<number>(1);
  const [fps, setFps] = useState<number>(DEFAULT_FPS);
  const [loop, setLoop] = useState<LoopSegment>(EMPTY_LOOP);
  const [loopOn, setLoopOn] = useState(false);
  const [perfMode, setPerfMode] = useState<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [probe, setProbe] = useState<VideoProbe | null>(null);
  const [proxyPath, setProxyPath] = useState<string | null>(null);
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyPercent, setProxyPercent] = useState(0);
  const [frameOverlay, setFrameOverlay] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  // Phase 3 state.
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [durationOption, setDurationOption] = useState<string>('3');
  const [textInput, setTextInput] = useState('');
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [calibration, setCalibration] = useState<CalibrationPoint[]>([]);
  const [presetId, setPresetId] = useState('volleyball');
  const [planeWidth, setPlaneWidth] = useState(18);
  const [planeHeight, setPlaneHeight] = useState(9);
  const [showGrid, setShowGrid] = useState(true);
  const [cursor, setCursor] = useState<Point | null>(null);
  // Phase 4 state.
  const [tracks, setTracks] = useState<Track[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [trackStep, setTrackStep] = useState(1);
  const [smoothingWindow, setSmoothingWindow] = useState(5);
  const [trailSeconds, setTrailSeconds] = useState(0);
  const [speedColor, setSpeedColor] = useState(false);
  const [templateSize, setTemplateSize] = useState(31);
  const [matchThreshold, setMatchThreshold] = useState(0.6);
  const [autoTracking, setAutoTracking] = useState(false);
  const autoCancelRef = useRef(false);
  const [undoStack, setUndoStack] = useState<Snapshot[]>([]);
  const [redoStack, setRedoStack] = useState<Snapshot[]>([]);

  const loadTokenRef = useRef(0);
  const overlayTokenRef = useRef(0);
  const overlayTimerRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const probeRef = useRef<VideoProbe | null>(null);
  const sourceRef = useRef<VideoSource | null>(null);
  const proxyPathRef = useRef<string | null>(null);
  const perfModeRef = useRef<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
  const dragRef = useRef<
    | { kind: 'annotation'; id: string; last: Point }
    | { kind: 'point'; id: string; index: number }
    | { kind: 'calibration'; index: number }
    | { kind: 'freehand' }
    | null
  >(null);
  sourceRef.current = source;
  proxyPathRef.current = proxyPath;
  perfModeRef.current = perfMode;

  const duration = Number.isFinite(meta.duration) ? meta.duration : 0;
  const range = loopRange(loop);
  const proxy = probe
    ? proxyDecision({
        width: probe.width,
        height: probe.height,
        durationSec: probe.durationSec,
        fileSizeBytes: probe.fileSizeBytes,
        codec: probe.codec,
      })
    : { needed: recommendProxy(meta.width, meta.height, duration), reasons: [] };

  const plane = useMemo(
    () => ({ width: planeWidth, height: planeHeight }),
    [planeWidth, planeHeight],
  );
  const preset = planePreset(presetId);
  const targets = useMemo(() => calibrationTargets(plane), [plane]);
  const homography = useMemo(() => calibrationHomography(calibration), [calibration]);
  const planeToImage = useMemo(
    () => (homography ? invertHomography(homography) : null),
    [homography],
  );
  const reprojection = useMemo(
    () =>
      homography
        ? reprojectionError(
            homography,
            calibration.map((c) => ({ from: c.image, to: c.plane })),
          )
        : null,
    [homography, calibration],
  );
  const visible = useMemo(() => visibleAnnotations(annotations, time), [annotations, time]);
  const cursorPlane = useMemo(
    () => (cursor && homography ? applyHomography(homography, cursor) : null),
    [cursor, homography],
  );
  const aspect = meta.width > 0 && meta.height > 0 ? meta.width / meta.height : 16 / 9;
  const stageInner = useMemo(() => {
    const maxW = Math.max(0, stageSize.width - 36);
    const maxH = Math.max(0, stageSize.height - 36);
    if (maxW === 0 || maxH === 0) return { width: 0, height: 0 };
    const width = Math.min(maxW, maxH * aspect);
    return { width, height: width / aspect };
  }, [stageSize, aspect]);

  const snapshot = useCallback(
    (): Snapshot => ({
      annotations,
      tracks,
      calibration,
      presetId,
      planeWidth,
      planeHeight,
    }),
    [annotations, tracks, calibration, presetId, planeWidth, planeHeight],
  );

  const pushHistory = useCallback(() => {
    setUndoStack((stack) => [...stack.slice(-99), snapshot()]);
    setRedoStack([]);
  }, [snapshot]);

  const applySnapshot = useCallback((snap: Snapshot) => {
    setAnnotations(snap.annotations);
    setTracks(snap.tracks ?? []);
    setCalibration(snap.calibration);
    setPresetId(snap.presetId);
    setPlaneWidth(snap.planeWidth);
    setPlaneHeight(snap.planeHeight);
    setDraftPoints([]);
  }, []);

  const undo = useCallback(() => {
    setUndoStack((stack) => {
      const previous = stack[stack.length - 1];
      if (!previous) return stack;
      setRedoStack((redo) => [...redo, snapshot()]);
      applySnapshot(previous);
      return stack.slice(0, -1);
    });
  }, [snapshot, applySnapshot]);

  const redo = useCallback(() => {
    setRedoStack((stack) => {
      const next = stack[stack.length - 1];
      if (!next) return stack;
      setUndoStack((undoStackPrev) => [...undoStackPrev, snapshot()]);
      applySnapshot(next);
      return stack.slice(0, -1);
    });
  }, [snapshot, applySnapshot]);

  const engineNotice = useCallback(
    (e: unknown) => {
      const { key, raw } = engineErrorKey(e);
      setNotice(t(key, { raw }));
    },
    [t],
  );

  // Frame-accurate still from the FFmpeg engine, shown while paused/stepping.
  const showEngineFrame = useCallback(
    (tSec: number) => {
      const path = proxyPathRef.current ?? sourceRef.current?.path;
      if (!path || !isTauri()) return;
      const token = ++overlayTokenRef.current;
      extractFrame(path, tSec * 1000, 1280, perfModeRef.current)
        .then((frame) => {
          if (frame && token === overlayTokenRef.current) {
            setFrameOverlay(`data:${frame.mimeType};base64,${frame.jpegBase64}`);
          }
        })
        .catch((e: unknown) => {
          if (token === overlayTokenRef.current) engineNotice(e);
        });
    },
    [engineNotice],
  );

  const showEngineFrameDebounced = useCallback(
    (tSec: number) => {
      if (overlayTimerRef.current !== null) window.clearTimeout(overlayTimerRef.current);
      overlayTimerRef.current = window.setTimeout(() => showEngineFrame(tSec), 120);
    },
    [showEngineFrame],
  );

  const loadSource = useCallback(
    (next: VideoSource) => {
      const token = ++loadTokenRef.current;
      setError(null);
      setNotice(null);
      setProbe(null);
      probeRef.current = null;
      setProxyPath(null);
      setProxyBusy(false);
      setFrameOverlay(null);
      setLoop(EMPTY_LOOP);
      setLoopOn(false);
      setTime(0);
      setPlaying(false);
      setMeta({ duration: Number.NaN, width: 0, height: 0 });
      setSource(next);
      playerRef.current?.load(next);
      playerRef.current?.setRate(rate);
      if (next.path && isTauri()) {
        probeVideo(next.path)
          .then((result) => {
            if (!result || token !== loadTokenRef.current) return;
            setProbe(result);
            probeRef.current = result;
            setMeta({
              duration: result.durationSec,
              width: result.width,
              height: result.height,
            });
            if (result.fps > 0) setFps(Math.round(result.fps * 1000) / 1000);
          })
          .catch((e: unknown) => {
            if (token === loadTokenRef.current) engineNotice(e);
          });
      }
    },
    [rate, engineNotice],
  );

  useEffect(() => {
    if (!videoRef.current || playerRef.current) return;
    const player = new Html5Player(videoRef.current);
    playerRef.current = player;
    const offs = [
      player.on('metadata', () => {
        if (!probeRef.current) setMeta(player.getMetadata());
        if (pendingSeekRef.current !== null) {
          player.seek(pendingSeekRef.current);
          pendingSeekRef.current = null;
        }
      }),
      player.on('play', () => {
        setPlaying(true);
        setFrameOverlay(null);
      }),
      player.on('pause', () => setPlaying(false)),
      player.on('ended', () => setPlaying(false)),
      player.on('error', () => setError(t('error.playback'))),
    ];
    return () => {
      offs.forEach((off) => off());
      player.dispose();
      playerRef.current = null;
    };
    // Player is created once; the error string uses the initial language
    // only if it fires before any interaction, which is acceptable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const player = playerRef.current;
      if (player) {
        const tSec = player.getState().time;
        const jump = loopJumpTarget(tSec, loop, loopOn);
        if (jump !== null) {
          player.seek(jump);
          setTime(jump);
        } else {
          setTime(tSec);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, loop, loopOn]);

  // Measure the stage so the video, frame still and annotation canvas
  // share exactly the same letterboxed rectangle.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () =>
      setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Restore autosaved project once, then autosave on every change.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    try {
      const saved = localStorage.getItem(AUTOSAVE_KEY);
      if (!saved) return;
      const project = parseProject(saved);
      if (!project) return;
      setAnnotations(project.annotations);
      setTracks(project.tracks);
      setSelectedTrackId(project.tracks[0]?.id ?? null);
      setCalibration(project.calibration);
      setPresetId(project.plane.presetId);
      setPlaneWidth(project.plane.width);
      setPlaneHeight(project.plane.height);
    } catch {
      // Autosave is best-effort.
    }
  }, []);

  const currentProject = useCallback((): ProjectFile => {
    const project = emptyProject(source?.name ?? '', source?.path ?? null);
    project.annotations = annotations;
    project.tracks = tracks;
    project.calibration = calibration;
    project.plane = { presetId, width: planeWidth, height: planeHeight };
    return project;
  }, [source, annotations, tracks, calibration, presetId, planeWidth, planeHeight]);

  useEffect(() => {
    if (!restoredRef.current) return;
    try {
      localStorage.setItem(AUTOSAVE_KEY, serializeProject(currentProject()));
    } catch {
      // Autosave is best-effort.
    }
  }, [currentProject]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player || !source) return;
    if (player.getState().playing) {
      player.pause();
      const tSec = player.getState().time;
      setTime(tSec);
      showEngineFrame(tSec);
    } else {
      void player.play().catch(() => setError(t('error.playFailed')));
    }
  }, [source, showEngineFrame, t]);

  const step = useCallback(
    (deltaFrames: number) => {
      const player = playerRef.current;
      if (!player || !source) return;
      player.pause();
      const target = stepFrameTime(player.getState().time, deltaFrames, fps, duration);
      player.seek(target);
      setTime(target);
      showEngineFrame(target);
    },
    [source, fps, duration, showEngineFrame],
  );

  const seekTo = useCallback(
    (tSec: number) => {
      playerRef.current?.seek(tSec);
      setTime(tSec);
      if (!playerRef.current?.getState().playing) showEngineFrameDebounced(tSec);
    },
    [showEngineFrameDebounced],
  );

  const createProxy = useCallback(async () => {
    const original = sourceRef.current;
    if (!original?.path || proxyBusy) return;
    setProxyBusy(true);
    setProxyPercent(0);
    setNotice(null);
    const off = await onProxyProgress((progress) => {
      if (progress.path === original.path) setProxyPercent(Math.max(0, progress.percent));
    });
    try {
      const result = await makeProxy(original.path, 720, perfModeRef.current);
      if (!result) return;
      const proxySource = await sourceFromPath(result.proxyPath, original.name);
      pendingSeekRef.current = playerRef.current?.getState().time ?? 0;
      setProxyPath(result.proxyPath);
      playerRef.current?.load(proxySource);
      playerRef.current?.setRate(rate);
      setFrameOverlay(null);
      setNotice(result.cached ? t('proxy.reused') : t('proxy.ready'));
    } catch (e) {
      engineNotice(e);
    } finally {
      off();
      setProxyBusy(false);
    }
  }, [proxyBusy, rate, t, engineNotice]);

  const changeRate = useCallback((next: number) => {
    setRate(next);
    playerRef.current?.setRate(next);
  }, []);

  const openPicker = useCallback(async () => {
    if (isTauri()) {
      const picked = await pickVideoNative().catch(() => null);
      if (picked) loadSource(picked);
    } else {
      fileInputRef.current?.click();
    }
  }, [loadSource]);

  // --- Phase 3 interactions -------------------------------------------------

  const finishAnnotation = useCallback(
    (type: AnnotationType, points: Point[]) => {
      pushHistory();
      const annotation: Annotation = {
        id: newAnnotationId(),
        type,
        points,
        time,
        endTime: durationOption === 'always' ? null : time + Number(durationOption),
        color,
        ...(type === 'text' ? { text: textInput.trim() } : {}),
      };
      setAnnotations((prev) => [...prev, annotation]);
      setSelectedId(annotation.id);
      setDraftPoints([]);
    },
    [pushHistory, time, durationOption, color, textInput],
  );

  const deleteAnnotation = useCallback(
    (id: string) => {
      pushHistory();
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
      setSelectedId((prev) => (prev === id ? null : prev));
    },
    [pushHistory],
  );

  // --- Phase 4: tracking ----------------------------------------------------

  const selectedTrack = tracks.find((track) => track.id === selectedTrackId) ?? null;

  const createTrack = useCallback(() => {
    pushHistory();
    const track = emptyTrack(
      t('tracks.defaultName', { index: tracks.length + 1 }),
      TRACK_COLORS[tracks.length % TRACK_COLORS.length] as string,
    );
    setTracks((prev) => [...prev, track]);
    setSelectedTrackId(track.id);
    setTool('track');
    return track;
  }, [pushHistory, t, tracks.length]);

  const updateTrack = useCallback((id: string, update: (track: Track) => Track) => {
    setTracks((prev) => prev.map((track) => (track.id === id ? update(track) : track)));
  }, []);

  const recordTrackSample = useCallback(
    (point: Point) => {
      let track = selectedTrack;
      if (!track) {
        track = emptyTrack(
          t('tracks.defaultName', { index: tracks.length + 1 }),
          TRACK_COLORS[tracks.length % TRACK_COLORS.length] as string,
        );
        pushHistory();
        setTracks((prev) => [...prev, upsertSample(track as Track, {
          time, point, source: 'manual', confidence: 1,
        })]);
        setSelectedTrackId(track.id);
      } else {
        pushHistory();
        updateTrack(track.id, (current) =>
          upsertSample(current, { time, point, source: 'manual', confidence: 1 }),
        );
      }
      if (trackStep > 0) step(trackStep);
    },
    [selectedTrack, tracks.length, t, pushHistory, time, updateTrack, trackStep, step],
  );

  /**
   * Semi-automatic tracking: seed template from the last sample, then
   * frame-by-frame NCC matching around a velocity-predicted position.
   * Chunked with awaits so the UI stays responsive; cancellable; stops
   * when similarity drops below the threshold (lost target).
   */
  const runAutoTrack = useCallback(async () => {
    const track = selectedTrack;
    if (!track || !source || autoTracking) return;
    const seed = track.samples[track.samples.length - 1];
    if (!seed) {
      setNotice(t('tracks.needSeed'));
      return;
    }
    const path = proxyPathRef.current ?? source.path ?? null;
    const seedTime = seed.time;
    const seedGray = await captureFrameGray(
      videoRef.current, path, seedTime, perfModeRef.current,
    ).catch(() => null);
    if (!seedGray) {
      setNotice(t('tracks.captureFailed'));
      return;
    }
    const template = extractTemplate(
      seedGray,
      seed.point.x * seedGray.width,
      seed.point.y * seedGray.height,
      Math.round((templateSize / 640) * seedGray.width),
    );
    if (!template) {
      setNotice(t('tracks.flatSeed'));
      return;
    }
    pushHistory();
    autoCancelRef.current = false;
    setAutoTracking(true);
    playerRef.current?.pause();
    let reason: 'end' | 'lost' | 'cancelled' = 'end';
    let current = { ...seed.point };
    let previous: Point | null =
      track.samples.length >= 2
        ? (track.samples[track.samples.length - 2]?.point ?? null)
        : null;
    let currentTime = seedTime;
    const frameStep = Math.max(1, trackStep);
    try {
      for (;;) {
        if (autoCancelRef.current) {
          reason = 'cancelled';
          break;
        }
        const nextTime = currentTime + frameStep / fps;
        if (duration > 0 && nextTime > duration) {
          reason = 'end';
          break;
        }
        // Web path: seek the element and wait for the frame.
        if (!path || !isTauri()) {
          const video = videoRef.current;
          if (!video) break;
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            video.addEventListener('seeked', done, { once: true });
            video.currentTime = nextTime;
            window.setTimeout(done, 500);
          });
        }
        const gray = await captureFrameGray(
          videoRef.current, path, nextTime, perfModeRef.current,
        ).catch(() => null);
        if (!gray) {
          reason = 'lost';
          break;
        }
        const predicted = previous
          ? {
              x: current.x + (current.x - previous.x),
              y: current.y + (current.y - previous.y),
            }
          : current;
        const radius = Math.max(12, Math.round(gray.width * 0.06));
        const match = matchTemplate(
          gray, template, predicted.x * gray.width, predicted.y * gray.height, radius,
        );
        if (!match || match.score < matchThreshold) {
          reason = 'lost';
          break;
        }
        previous = current;
        current = { x: match.x / gray.width, y: match.y / gray.height };
        currentTime = nextTime;
        const sample = {
          time: nextTime,
          point: current,
          source: 'auto' as const,
          confidence: Math.max(0, Math.min(1, match.score)),
        };
        updateTrack(track.id, (currentTrack) => upsertSample(currentTrack, sample));
        seekTo(nextTime);
        setNotice(
          t('tracks.autoProgress', {
            frame: Math.round(nextTime * fps),
            confidence: match.score.toFixed(2),
          }),
        );
        // Yield so progress paints and cancel clicks land.
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    } finally {
      setAutoTracking(false);
      setNotice(
        t('tracks.autoDone', {
          time: formatTimecode(currentTime).slice(3),
          reason: t(
            reason === 'end'
              ? 'tracks.reasonEnd'
              : reason === 'lost'
                ? 'tracks.reasonLost'
                : 'tracks.reasonCancelled',
          ),
        }),
      );
    }
  }, [
    selectedTrack, source, autoTracking, templateSize, trackStep, fps,
    duration, matchThreshold, pushHistory, updateTrack, seekTo, t,
  ]);

  const onOverlayDown = useCallback(
    (point: Point) => {
      if (!source) return;
      if (tool === 'track') {
        recordTrackSample(point);
        return;
      }
      if (tool === 'calibrate') {
        const handleIndex = calibration.findIndex(
          (c) => Math.hypot(c.image.x - point.x, (c.image.y - point.y) / aspect) < 0.025,
        );
        if (handleIndex >= 0) {
          pushHistory();
          dragRef.current = { kind: 'calibration', index: handleIndex };
          return;
        }
        const target = targets[calibration.length];
        if (!target) return;
        pushHistory();
        setCalibration((prev) => [
          ...prev,
          { targetId: target.id, image: point, plane: target.plane },
        ]);
        return;
      }
      if (tool === 'select') {
        const hit = hitTestAnnotation(visible, point, 0.025, aspect);
        setSelectedId(hit?.id ?? null);
        if (hit) {
          pushHistory();
          const pointIndex = nearestPointIndex(hit, point, 0.025, aspect);
          dragRef.current =
            pointIndex >= 0 && hit.type !== 'freehand'
              ? { kind: 'point', id: hit.id, index: pointIndex }
              : { kind: 'annotation', id: hit.id, last: point };
        }
        return;
      }
      if (tool === 'eraser') {
        const hit = hitTestAnnotation(visible, point, 0.025, aspect);
        if (hit) deleteAnnotation(hit.id);
        return;
      }
      if (tool === 'freehand') {
        dragRef.current = { kind: 'freehand' };
        setDraftPoints([point]);
        return;
      }
      // marker / line / angle / text: collect points until complete.
      const next = [...draftPoints, point];
      if (next.length >= TOOL_POINT_COUNT[tool]) {
        finishAnnotation(tool, next);
      } else {
        setDraftPoints(next);
      }
    },
    [source, tool, calibration, targets, visible, aspect, draftPoints, finishAnnotation, deleteAnnotation, pushHistory, recordTrackSample],
  );

  const onOverlayMove = useCallback(
    (point: Point, buttons: number) => {
      setCursor(point);
      const drag = dragRef.current;
      if (!drag || buttons === 0) return;
      if (drag.kind === 'calibration') {
        setCalibration((prev) =>
          prev.map((c, i) => (i === drag.index ? { ...c, image: point } : c)),
        );
      } else if (drag.kind === 'point') {
        setAnnotations((prev) =>
          prev.map((a) =>
            a.id === drag.id
              ? { ...a, points: a.points.map((p, i) => (i === drag.index ? point : p)) }
              : a,
          ),
        );
      } else if (drag.kind === 'annotation') {
        const dx = point.x - drag.last.x;
        const dy = point.y - drag.last.y;
        drag.last = point;
        setAnnotations((prev) =>
          prev.map((a) => (a.id === drag.id ? translateAnnotation(a, dx, dy) : a)),
        );
      } else if (drag.kind === 'freehand') {
        setDraftPoints((prev) => {
          const last = prev[prev.length - 1];
          if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.004) return prev;
          return [...prev, point];
        });
      }
    },
    [],
  );

  const onOverlayUp = useCallback(() => {
    if (dragRef.current?.kind === 'freehand') {
      if (draftPoints.length >= 2) finishAnnotation('freehand', draftPoints);
      else setDraftPoints([]);
    }
    dragRef.current = null;
  }, [draftPoints, finishAnnotation]);

  const changePreset = useCallback(
    (id: string) => {
      pushHistory();
      const next = planePreset(id);
      setPresetId(id);
      setPlaneWidth(next.width);
      setPlaneHeight(next.height);
      setCalibration([]);
    },
    [pushHistory],
  );

  const applyPlaneSize = useCallback(
    (width: number, height: number) => {
      if (!(width > 0) || !(height > 0)) return;
      if (width === planeWidth && height === planeHeight) return;
      pushHistory();
      setPlaneWidth(width);
      setPlaneHeight(height);
      setPresetId('custom');
      setCalibration([]);
    },
    [planeWidth, planeHeight, pushHistory],
  );

  const saveProject = useCallback(() => {
    const base = (source?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
    downloadText(`${base}.kinetika.json`, serializeProject(currentProject()), 'application/json');
  }, [source, currentProject]);

  const exportCsv = useCallback(() => {
    const base = (source?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
    downloadText(
      `${base}-annotations.csv`,
      annotationsToCsv(annotations, homography, meta.width || 1920, meta.height || 1080),
      'text/csv',
    );
  }, [source, annotations, homography, meta]);

  const loadProjectFile = useCallback(
    async (file: File) => {
      const project = parseProject(await file.text());
      if (!project) {
        setError(t('project.loadFailed'));
        return;
      }
      pushHistory();
      setAnnotations(project.annotations);
      setTracks(project.tracks);
      setSelectedTrackId(project.tracks[0]?.id ?? null);
      setCalibration(project.calibration);
      setPresetId(project.plane.presetId);
      setPlaneWidth(project.plane.width);
      setPlaneHeight(project.plane.height);
      setError(null);
      setNotice(
        source && project.video.name && project.video.name !== source.name
          ? t('project.videoMismatch', { name: project.video.name })
          : t('project.loaded', { count: project.annotations.length }),
      );
    },
    [pushHistory, source, t],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (tool === 'track' && selectedTrackId && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const delta = e.shiftKey ? 0.0005 : 0.003;
        const dx = e.key === 'ArrowRight' ? delta : e.key === 'ArrowLeft' ? -delta : 0;
        const dy = e.key === 'ArrowDown' ? delta : e.key === 'ArrowUp' ? -delta : 0;
        updateTrack(selectedTrackId, (track) => nudgeLastSample(track, dx, dy));
        return;
      }
      if (tool === 'track' && selectedTrackId && e.key === 'Backspace') {
        e.preventDefault();
        pushHistory();
        updateTrack(selectedTrackId, removeLastSample);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        deleteAnnotation(selectedId);
        return;
      }
      if (!source) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(e.shiftKey ? 10 : 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(e.shiftKey ? -10 : -1);
      } else if (e.key.toLowerCase() === 'i') {
        setLoop((prev) => ({ ...prev, a: playerRef.current?.getState().time ?? 0 }));
      } else if (e.key.toLowerCase() === 'o') {
        setLoop((prev) => ({ ...prev, b: playerRef.current?.getState().time ?? 0 }));
      } else if (e.key === 'Escape') {
        setDraftPoints([]);
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [source, togglePlay, step, undo, redo, selectedId, deleteAnnotation, tool, selectedTrackId, updateTrack, pushHistory]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && looksLikeVideo(file)) loadSource(sourceFromFile(file));
    else if (file) setError(t('error.notVideo', { name: file.name }));
  };

  const calibrating = tool === 'calibrate';
  const nextTarget = targets[calibration.length];
  const calibrationHint = !calibrating
    ? null
    : nextTarget
      ? t(nextTarget.corner ? 'calibration.clickCorner' : 'calibration.clickExtra', {
          index: calibration.length + 1,
          x: nextTarget.plane.x,
          y: nextTarget.plane.y,
        })
      : t('calibration.allPoints');

  const miniMarkers = useMemo(() => {
    if (!homography) return [];
    return visible.flatMap((annotation) =>
      annotation.points.flatMap((point) => {
        const planePoint = applyHomography(homography, point);
        return planePoint ? [{ point: planePoint, color: annotation.color }] : [];
      }),
    );
  }, [visible, homography]);

  const miniPaths = useMemo(() => {
    if (!homography) return [];
    return tracks
      .filter((track) => track.visible)
      .map((track) => ({
        color: track.color,
        selected: track.id === selectedTrackId,
        points: track.samples.flatMap((sample) => {
          const planePoint = applyHomography(homography, sample.point);
          return planePoint ? [planePoint] : [];
        }),
      }));
  }, [tracks, homography, selectedTrackId]);

  const selectedKinematics = useMemo(
    () =>
      selectedTrack
        ? trackKinematics(selectedTrack, homography, { smoothingWindow })
        : [],
    [selectedTrack, homography, smoothingWindow],
  );

  const measureLabel = useCallback(
    (annotation: Annotation): string => {
      const measurement = measureAnnotation(
        annotation, homography, meta.width || 1920, meta.height || 1080,
      );
      if (!measurement) return '';
      const digits = measurement.unit === 'px' ? 0 : 2;
      return `${measurement.value.toFixed(digits)} ${measurement.unit}`;
    },
    [homography, meta],
  );

  return (
    <div
      className={`app${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>Kinetika</h1>
            <p>{t('app.tagline', { version: __APP_VERSION__ })}</p>
          </div>
        </div>
        <div className="topbar-actions">
          <label className="field">
            {t('app.language')}
            <select
              value={language}
              onChange={(e) => {
                if (isLanguage(e.target.value)) setLanguage(e.target.value);
              }}
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {t('performance.label')}
            <select
              value={perfMode}
              onChange={(e) => {
                if (isPerformanceMode(e.target.value)) setPerfMode(e.target.value);
              }}
              title={t('performance.title')}
            >
              {PERFORMANCE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode === 'auto' ? t('performance.auto') : t('performance.cpu')}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" onClick={() => void openPicker()}>
            {t('openVideo')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,.mkv,.ts"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) loadSource(sourceFromFile(file));
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <div className="workspace">
        <main className="stage" ref={stageRef}>
          <div
            className="stage-inner"
            style={{ width: stageInner.width, height: stageInner.height }}
          >
            <video ref={videoRef} className={source ? 'video' : 'video hidden'} />
            {source && frameOverlay && (
              <img className="frame-overlay" src={frameOverlay} alt="" aria-hidden="true" />
            )}
            {source && (
              <AnnotationOverlay
                annotations={visible}
                draft={
                  draftPoints.length > 0 && tool !== 'select' && tool !== 'eraser' && tool !== 'calibrate' && tool !== 'track'
                    ? { type: tool, points: draftPoints, color }
                    : null
                }
                selectedId={selectedId}
                calibration={calibration}
                calibrating={calibrating}
                showGrid={showGrid}
                plane={plane}
                preset={preset}
                planeToImage={planeToImage}
                cursor={cursor}
                tracks={tracks}
                selectedTrackId={selectedTrackId}
                time={time}
                trailSeconds={trailSeconds}
                speedColor={speedColor}
                smoothingWindow={smoothingWindow}
                homography={homography}
                onPointerDown={onOverlayDown}
                onPointerMove={onOverlayMove}
                onPointerUp={onOverlayUp}
                onPointerLeave={() => setCursor(null)}
              />
            )}
            {source && cursorPlane && (
              <div className="cursor-readout">
                {t(
                  isInsidePlane(plane, cursorPlane)
                    ? 'calibration.cursor'
                    : 'calibration.cursorOutside',
                  { x: cursorPlane.x.toFixed(2), y: cursorPlane.y.toFixed(2) },
                )}
              </div>
            )}
            {!source && (
              <div className="empty">
                <h2>{t('empty.title')}</h2>
                <p>{t('empty.body', { button: t('openVideo') })}</p>
                <p className="hint">{t('empty.hint')}</p>
              </div>
            )}
          </div>
          {dragging && <div className="drop-overlay">{t('drop.release')}</div>}
        </main>

        <aside className="sidepanel">
          <section aria-label={t('tools.label')}>
            <h2>{t('tools.label')}</h2>
            <div className="tool-grid">
              {TOOLS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={tool === item.id ? 'active' : ''}
                  disabled={!source}
                  onClick={() => {
                    setTool(item.id);
                    setDraftPoints([]);
                  }}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
            <p className="hint-text">
              {calibrationHint ?? t(TOOLS.find((item) => item.id === tool)?.hintKey ?? 'tools.hintSelect')}
            </p>
            <div className="tool-options">
              <span className="field">
                {t('tools.color')}
                <span className="swatches">
                  {ANNOTATION_COLORS.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      className={color === swatch ? 'swatch active' : 'swatch'}
                      style={{ background: swatch }}
                      aria-label={swatch}
                      onClick={() => setColor(swatch)}
                    />
                  ))}
                  <input
                    type="color"
                    value={color}
                    aria-label={t('tools.color')}
                    onChange={(e) => setColor(e.target.value)}
                  />
                </span>
              </span>
              <label className="field">
                {t('tools.duration')}
                <select value={durationOption} onChange={(e) => setDurationOption(e.target.value)}>
                  {DURATION_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option === 'always'
                        ? t('tools.durationAlways')
                        : t('tools.durationSeconds', { seconds: option })}
                    </option>
                  ))}
                </select>
              </label>
              {tool === 'text' && (
                <input
                  type="text"
                  value={textInput}
                  placeholder={t('tools.textPlaceholder')}
                  onChange={(e) => setTextInput(e.target.value)}
                />
              )}
              <span className="group">
                <button type="button" disabled={undoStack.length === 0} onClick={undo}>
                  {t('tools.undo')}
                </button>
                <button type="button" disabled={redoStack.length === 0} onClick={redo}>
                  {t('tools.redo')}
                </button>
              </span>
            </div>
          </section>

          <section aria-label={t('calibration.title')}>
            <h2>{t('calibration.title')}</h2>
            <label className="field">
              {t('calibration.preset')}
              <select value={presetId} onChange={(e) => changePreset(e.target.value)}>
                {PLANE_PRESETS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {t(`calibration.preset.${item.id}` as TranslationKey)}
                  </option>
                ))}
              </select>
            </label>
            <div className="plane-size">
              <label className="field">
                {t('calibration.width')}
                <input
                  type="number"
                  min="0.1"
                  step="0.01"
                  key={`w-${planeWidth}`}
                  defaultValue={planeWidth}
                  onBlur={(e) => applyPlaneSize(Number(e.target.value), planeHeight)}
                />
              </label>
              <label className="field">
                {t('calibration.height')}
                <input
                  type="number"
                  min="0.1"
                  step="0.01"
                  key={`h-${planeHeight}`}
                  defaultValue={planeHeight}
                  onBlur={(e) => applyPlaneSize(planeWidth, Number(e.target.value))}
                />
              </label>
            </div>
            <div className="group">
              <button
                type="button"
                className={calibrating ? 'active' : ''}
                disabled={!source}
                onClick={() => setTool(calibrating ? 'select' : 'calibrate')}
              >
                {calibrating ? t('calibration.stop') : t('calibration.start')}
              </button>
              <button
                type="button"
                disabled={calibration.length === 0}
                onClick={() => {
                  pushHistory();
                  setCalibration([]);
                }}
              >
                {t('calibration.reset')}
              </button>
              <label className="field">
                <input
                  type="checkbox"
                  checked={showGrid}
                  onChange={(e) => setShowGrid(e.target.checked)}
                />
                {t('calibration.showGrid')}
              </label>
            </div>
            <p className="hint-text">
              {reprojection
                ? t('calibration.error', {
                    rms: reprojection.rms.toFixed(3),
                    max: reprojection.max.toFixed(3),
                    count: reprojection.count,
                  })
                : calibration.length >= 4
                  ? t('calibration.degenerate')
                  : t('calibration.notCalibrated')}
            </p>
            <h3>{t('mini.title')}</h3>
            <MiniPlane
              plane={plane}
              preset={preset}
              markers={miniMarkers}
              cursorPlane={cursorPlane}
              paths={miniPaths}
            />
          </section>

          <section aria-label={t('tracks.title')}>
            <h2>{t('tracks.title')}</h2>
            <div className="group">
              <button type="button" disabled={!source} onClick={createTrack}>
                {t('tracks.new')}
              </button>
              <button
                type="button"
                disabled={!selectedTrack || selectedTrack.samples.length === 0}
                onClick={() => {
                  if (!selectedTrack) return;
                  pushHistory();
                  updateTrack(selectedTrack.id, removeLastSample);
                }}
              >
                {t('tracks.deleteLast')}
              </button>
              <button
                type="button"
                disabled={!selectedTrack || selectedTrack.samples.length === 0}
                onClick={() => {
                  const last = selectedTrack?.samples[selectedTrack.samples.length - 1];
                  if (last) seekTo(last.time);
                }}
              >
                {t('tracks.jumpLast')}
              </button>
            </div>
            <div className="tool-options">
              <label className="field">
                {t('tracks.step')}
                <select
                  value={trackStep}
                  onChange={(e) => setTrackStep(Number(e.target.value))}
                >
                  {[1, 2, 5].map((frames) => (
                    <option key={frames} value={frames}>
                      {t('tracks.stepFrames', { frames })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t('tracks.smoothing')}
                <select
                  value={smoothingWindow}
                  onChange={(e) => setSmoothingWindow(Number(e.target.value))}
                >
                  <option value={1}>{t('tracks.smoothingOff')}</option>
                  {[3, 5, 7, 9].map((window) => (
                    <option key={window} value={window}>
                      {window}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t('tracks.trail')}
                <select
                  value={trailSeconds}
                  onChange={(e) => setTrailSeconds(Number(e.target.value))}
                >
                  <option value={0}>{t('tracks.trailAll')}</option>
                  {[1, 2, 5].map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {t('tracks.trailSeconds', { seconds })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <input
                  type="checkbox"
                  checked={speedColor}
                  onChange={(e) => setSpeedColor(e.target.checked)}
                />
                {t('tracks.speedColor')}
              </label>
              <label className="field">
                {t('tracks.templateSize')}
                <select
                  value={templateSize}
                  onChange={(e) => setTemplateSize(Number(e.target.value))}
                >
                  {[21, 31, 41, 61].map((size) => (
                    <option key={size} value={size}>
                      {size}px
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t('tracks.threshold')}
                <select
                  value={matchThreshold}
                  onChange={(e) => setMatchThreshold(Number(e.target.value))}
                >
                  {[0.4, 0.5, 0.6, 0.7, 0.8].map((value) => (
                    <option key={value} value={value}>
                      {value.toFixed(1)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={autoTracking ? 'active' : ''}
                disabled={!source || !selectedTrack}
                onClick={() => {
                  if (autoTracking) autoCancelRef.current = true;
                  else void runAutoTrack();
                }}
              >
                {autoTracking ? t('tracks.autoStop') : t('tracks.auto')}
              </button>
              <p className="hint-text">{t('tracks.keysHint')}</p>
            </div>
            {tracks.length === 0 ? (
              <p className="hint-text">{t('tracks.empty')}</p>
            ) : (
              <ul className="annotation-list track-list">
                {tracks.map((track) => {
                  const kinematics = trackKinematics(track, homography, {
                    smoothingWindow,
                  });
                  const maxSpeed = kinematics.reduce(
                    (max, point) => Math.max(max, point.speed),
                    0,
                  );
                  const length = trackPathLength(track, homography, smoothingWindow);
                  return (
                    <li
                      key={track.id}
                      className={track.id === selectedTrackId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        onClick={() => {
                          setSelectedTrackId(track.id);
                          setTool('track');
                        }}
                      >
                        <span
                          className="annotation-dot"
                          style={{ background: track.color }}
                        />
                        <span className="track-meta">
                          {track.name} - {t('tracks.samples', { count: track.samples.length })}
                          {track.samples.length >= 2 &&
                            ` - ${t('tracks.pathLength', {
                              length: `${length.toFixed(2)} ${t(homography ? 'tracks.unitMeters' : 'tracks.unitNormalized')}`,
                            })} - ${t('tracks.maxSpeed', {
                              speed: `${maxSpeed.toFixed(2)} ${t(homography ? 'tracks.unitSpeed' : 'tracks.unitSpeedNormalized')}`,
                            })}`}
                        </span>
                      </button>
                      <input
                        type="checkbox"
                        checked={track.visible}
                        aria-label={t('tracks.visible')}
                        title={t('tracks.visible')}
                        onChange={(e) =>
                          updateTrack(track.id, (current) => ({
                            ...current,
                            visible: e.target.checked,
                          }))
                        }
                      />
                      <input
                        type="color"
                        value={track.color}
                        aria-label={t('tools.color')}
                        onChange={(e) =>
                          updateTrack(track.id, (current) => ({
                            ...current,
                            color: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        aria-label={t('tracks.delete')}
                        title={t('tracks.delete')}
                        onClick={() => {
                          pushHistory();
                          setTracks((prev) => prev.filter((item) => item.id !== track.id));
                          setSelectedTrackId((prev) => (prev === track.id ? null : prev));
                        }}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {selectedTrack && (
              <div className="tool-options">
                <input
                  type="text"
                  value={selectedTrack.name}
                  aria-label={t('tracks.rename')}
                  placeholder={t('tracks.rename')}
                  onChange={(e) =>
                    updateTrack(selectedTrack.id, (current) => ({
                      ...current,
                      name: e.target.value,
                    }))
                  }
                />
                <h3>{t('tracks.chartTitle')}</h3>
                {selectedKinematics.length >= 2 ? (
                  <SpeedChart
                    series={selectedKinematics.map((point) => ({
                      time: point.time,
                      speed: point.speed,
                    }))}
                    time={time}
                    color={selectedTrack.color}
                    label={t('tracks.chartTitle')}
                  />
                ) : (
                  <p className="hint-text">{t('tracks.chartEmpty')}</p>
                )}
              </div>
            )}
          </section>

          <section aria-label={t('annotations.title')}>
            <h2>{t('annotations.title')}</h2>
            {annotations.length === 0 ? (
              <p className="hint-text">{t('annotations.empty')}</p>
            ) : (
              <ul className="annotation-list">
                {[...annotations]
                  .sort((a, b) => a.time - b.time)
                  .map((annotation) => (
                    <li
                      key={annotation.id}
                      className={annotation.id === selectedId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        title={t('annotations.jumpTitle')}
                        onClick={() => {
                          setSelectedId(annotation.id);
                          seekTo(annotation.time);
                        }}
                      >
                        <span
                          className="annotation-dot"
                          style={{ background: annotation.color }}
                        />
                        {formatTimecode(annotation.time).slice(3)}{' '}
                        {annotation.text ||
                          t(`annotations.type.${annotation.type}` as TranslationKey)}
                        {measureLabel(annotation) ? ` - ${measureLabel(annotation)}` : ''}
                      </button>
                      <button
                        type="button"
                        aria-label={t('annotations.delete')}
                        title={t('annotations.delete')}
                        onClick={() => deleteAnnotation(annotation.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </section>

          <section aria-label={t('project.title')}>
            <h2>{t('project.title')}</h2>
            <div className="group">
              <button type="button" onClick={saveProject}>
                {t('project.save')}
              </button>
              <button type="button" onClick={() => projectInputRef.current?.click()}>
                {t('project.load')}
              </button>
              <button type="button" disabled={annotations.length === 0} onClick={exportCsv}>
                {t('project.exportCsv')}
              </button>
              <button
                type="button"
                disabled={tracks.every((track) => track.samples.length === 0)}
                onClick={() => {
                  const base = (source?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
                  downloadText(
                    `${base}-tracks.csv`,
                    tracksToCsv(tracks, homography, fps, smoothingWindow),
                    'text/csv',
                  );
                }}
              >
                {t('tracks.exportCsv')}
              </button>
              <input
                ref={projectInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void loadProjectFile(file);
                  e.target.value = '';
                }}
              />
            </div>
            <p className="hint-text">{t('project.autosaved')}</p>
          </section>
        </aside>
      </div>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      <section className="panel" aria-label={t('transport.label')}>
        <div className="fileline">
          {source ? (
            <>
              <span className="filename" title={source.path ?? source.name}>
                {source.name}
              </span>
              <span className="filemeta">
                {meta.width > 0 ? `${meta.width}x${meta.height}` : t('file.resolutionUnknown')}
                {' - '}
                {duration > 0 ? formatDuration(duration) : t('file.durationUnknown')}
                {duration > 0 &&
                  ` - ${t('file.frames', {
                    frames: totalFrames(duration, fps),
                    fps: formatFps(fps),
                  })}`}
                {probe &&
                  ` - ${probe.codec} - ${formatFileSize(probe.fileSizeBytes)}` +
                    (probe.rotationDeg !== 0
                      ? ` - ${t('file.rotation', { degrees: probe.rotationDeg })}`
                      : '')}
              </span>
              {proxyPath ? (
                <span className="badge" title={t('proxy.activeTitle')}>
                  {t('proxy.active')}
                </span>
              ) : (
                proxy.needed && (
                  <span className="badge" title={t('proxy.recommendedTitle')}>
                    {t('proxy.recommended')}
                  </span>
                )
              )}
              {source.path && !proxyPath && (
                <button
                  type="button"
                  disabled={proxyBusy}
                  onClick={() => void createProxy()}
                  title={t('proxy.createTitle')}
                >
                  {proxyBusy
                    ? t('proxy.progress', { percent: Math.round(proxyPercent) })
                    : t('proxy.create')}
                </button>
              )}
              {proxyBusy && (
                <span className="proxy-progress" aria-label={t('proxy.progressLabel')}>
                  <span style={{ width: `${Math.min(100, proxyPercent)}%` }} />
                </span>
              )}
            </>
          ) : (
            <span className="filemeta">{t('file.none')}</span>
          )}
        </div>

        <div className="timeline-row">
          <span className="timecode">{formatTimecode(time)}</span>
          <div className="timeline-wrap">
            <input
              type="range"
              className="timeline"
              min={0}
              max={duration || 0}
              step={duration > 0 ? 1 / fps : 0.01}
              value={Math.min(time, duration || 0)}
              disabled={!source || duration === 0}
              onChange={(e) => seekTo(Number(e.target.value))}
              aria-label={t('timeline.label')}
            />
            {range && duration > 0 && (
              <div
                className="loop-region"
                style={{
                  left: `${(range.start / duration) * 100}%`,
                  width: `${((range.end - range.start) / duration) * 100}%`,
                }}
              />
            )}
          </div>
          <span className="timecode dim">{formatTimecode(duration)}</span>
          <span className="framebox" title={t('timeline.frameTitle')}>
            f {timeToFrame(time, fps)}
            {duration > 0 ? ` / ${totalFrames(duration, fps)}` : ''}
          </span>
        </div>

        <div className="controls">
          <div className="group" role="group" aria-label={t('transport.label')}>
            <button type="button" disabled={!source} onClick={() => step(-10)} title={t('transport.back10')}>
              {t('transport.back10Label')}
            </button>
            <button type="button" disabled={!source} onClick={() => step(-1)} title={t('transport.prevFrame')}>
              {t('transport.prevLabel')}
            </button>
            <button type="button" className="play" disabled={!source} onClick={togglePlay} title={t('transport.playPause')}>
              {playing ? t('transport.pause') : t('transport.play')}
            </button>
            <button type="button" disabled={!source} onClick={() => step(1)} title={t('transport.nextFrame')}>
              {t('transport.nextLabel')}
            </button>
            <button type="button" disabled={!source} onClick={() => step(10)} title={t('transport.forward10')}>
              {t('transport.forward10Label')}
            </button>
          </div>

          <div className="group" role="group" aria-label={t('rates.label')}>
            {PLAYBACK_RATES.map((r) => (
              <button
                key={r}
                type="button"
                className={rate === r ? 'active' : ''}
                disabled={!source}
                onClick={() => changeRate(r)}
              >
                {formatRate(r)}
              </button>
            ))}
          </div>

          <label className="field">
            {t('fps.label')}
            <select
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              title={t('fps.title')}
            >
              {!(FPS_OPTIONS as readonly number[]).includes(fps) && (
                <option value={fps}>{t('fps.fromFile', { fps: formatFps(fps) })}</option>
              )}
              {FPS_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <div className="group" role="group" aria-label={t('loop.label')}>
            <button
              type="button"
              disabled={!source}
              onClick={() => setLoop((p) => ({ ...p, a: playerRef.current?.getState().time ?? 0 }))}
              title={t('loop.setA')}
            >
              {t('loop.pointA')}{loop.a !== null ? ` ${formatTimecode(loop.a).slice(3)}` : ''}
            </button>
            <button
              type="button"
              disabled={!source}
              onClick={() => setLoop((p) => ({ ...p, b: playerRef.current?.getState().time ?? 0 }))}
              title={t('loop.setB')}
            >
              {t('loop.pointB')}{loop.b !== null ? ` ${formatTimecode(loop.b).slice(3)}` : ''}
            </button>
            <button
              type="button"
              className={loopOn ? 'active' : ''}
              disabled={!range}
              onClick={() => setLoopOn((v) => !v)}
              title={t('loop.toggleTitle')}
            >
              {t('loop.toggle')}
            </button>
            <button
              type="button"
              disabled={loop.a === null && loop.b === null}
              onClick={() => {
                setLoop(EMPTY_LOOP);
                setLoopOn(false);
              }}
            >
              {t('loop.clear')}
            </button>
          </div>
        </div>

        <p className="keys">
          {t('keys.help', {
            mode: perfMode === 'cpu' ? t('keys.modeCpu') : t('keys.modeAuto'),
          })}
        </p>
      </section>
    </div>
  );
}
