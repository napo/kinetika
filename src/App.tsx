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
import {
  DEFAULT_SYNC,
  clampedTimeAForB,
  clampedTimeBForA,
  commonRange,
  playbackRateB,
  shiftAnchorBFrames,
  swappedSync,
  type CompareLayout,
  type SyncModel,
} from './core/sync';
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

type PaneId = 'A' | 'B';

/** Per-pane analysis data: annotations, tracks, calibration (phase 5). */
interface PaneBundle {
  annotations: Annotation[];
  tracks: Track[];
  calibration: CalibrationPoint[];
  presetId: string;
  planeWidth: number;
  planeHeight: number;
  selectedId: string | null;
  selectedTrackId: string | null;
}

const EMPTY_BUNDLE: PaneBundle = {
  annotations: [],
  tracks: [],
  calibration: [],
  presetId: 'volleyball',
  planeWidth: 18,
  planeHeight: 9,
  selectedId: null,
  selectedTrackId: null,
};

interface Snapshot extends PaneBundle {
  pane: PaneId;
}

const PANE_TINT: Record<PaneId, string> = { A: '#37c8d9', B: '#f5a623' };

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

  // Phase 5: second video slot and comparison state.
  const videoRefB = useRef<HTMLVideoElement>(null);
  const playerRefB = useRef<VideoPlayer | null>(null);
  const fileInputRefB = useRef<HTMLInputElement>(null);
  const [sourceB, setSourceB] = useState<VideoSource | null>(null);
  const [metaB, setMetaB] = useState<VideoMetadata>({ duration: Number.NaN, width: 0, height: 0 });
  const [timeB, setTimeB] = useState(0);
  const [fpsB, setFpsB] = useState<number>(DEFAULT_FPS);
  const [probeB, setProbeB] = useState<VideoProbe | null>(null);
  const [proxyPathB, setProxyPathB] = useState<string | null>(null);
  const [proxyBusyB, setProxyBusyB] = useState(false);
  const [proxyPercentB, setProxyPercentB] = useState(0);
  const [frameOverlayB, setFrameOverlayB] = useState<string | null>(null);
  const [paneB, setPaneB] = useState<PaneBundle>(EMPTY_BUNDLE);
  const [activePane, setActivePane] = useState<PaneId>('A');
  const [layout, setLayout] = useState<CompareLayout>('side');
  const [sync, setSync] = useState<SyncModel>(DEFAULT_SYNC);
  const [linked, setLinked] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(0.5);
  const [blend, setBlend] = useState(false);
  const [tint, setTint] = useState(true);
  const syncRef = useRef<SyncModel>(DEFAULT_SYNC);
  const linkedRef = useRef(true);
  const sourceBRef = useRef<VideoSource | null>(null);
  const proxyPathBRef = useRef<string | null>(null);
  const probeBRef = useRef<VideoProbe | null>(null);
  const loadTokenBRef = useRef(0);
  const pendingSeekBRef = useRef<number | null>(null);
  syncRef.current = sync;
  linkedRef.current = linked;
  sourceBRef.current = sourceB;
  proxyPathBRef.current = proxyPathB;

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
    | { kind: 'annotation'; id: string; last: Point; pane: PaneId }
    | { kind: 'point'; id: string; index: number; pane: PaneId }
    | { kind: 'calibration'; index: number; pane: PaneId }
    | { kind: 'freehand'; pane: PaneId }
    | null
  >(null);
  const bundleARef = useRef<PaneBundle>(EMPTY_BUNDLE);
  sourceRef.current = source;
  proxyPathRef.current = proxyPath;
  perfModeRef.current = perfMode;

  bundleARef.current = {
    annotations, tracks, calibration, presetId, planeWidth, planeHeight,
    selectedId, selectedTrackId,
  };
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

  // Per-pane bundles: A lives in the phase 3/4 state variables above,
  // B in paneB. Panels and tools act on the active pane.
  const bundleA: PaneBundle = {
    annotations, tracks, calibration, presetId, planeWidth, planeHeight,
    selectedId, selectedTrackId,
  };
  const bundleOf = useCallback(
    (pane: PaneId): PaneBundle => (pane === 'A' ? bundleA : paneB),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [annotations, tracks, calibration, presetId, planeWidth, planeHeight, selectedId, selectedTrackId, paneB],
  );
  const updateBundle = useCallback(
    (pane: PaneId, update: (bundle: PaneBundle) => PaneBundle) => {
      if (pane === 'B') {
        setPaneB((prev) => update(prev));
        return;
      }
      const next = update(bundleARef.current);
      setAnnotations(next.annotations);
      setTracks(next.tracks);
      setCalibration(next.calibration);
      setPresetId(next.presetId);
      setPlaneWidth(next.planeWidth);
      setPlaneHeight(next.planeHeight);
      setSelectedId(next.selectedId);
      setSelectedTrackId(next.selectedTrackId);
    },
    [],
  );
  const activeBundle = activePane === 'A' ? bundleA : paneB;
  const durationB = Number.isFinite(metaB.duration) ? metaB.duration : 0;
  const aspectA = meta.width > 0 && meta.height > 0 ? meta.width / meta.height : 16 / 9;
  const aspectB = metaB.width > 0 && metaB.height > 0 ? metaB.width / metaB.height : 16 / 9;

  const planeOf = (bundle: PaneBundle) => ({ width: bundle.planeWidth, height: bundle.planeHeight });
  const planeA = planeOf(bundleA);
  const planeB = planeOf(paneB);
  const plane = planeOf(activeBundle);
  const preset = planePreset(activeBundle.presetId);
  const targets = useMemo(
    () => calibrationTargets(plane),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plane.width, plane.height],
  );
  const homographyA = useMemo(() => calibrationHomography(calibration), [calibration]);
  const homographyB = useMemo(
    () => calibrationHomography(paneB.calibration),
    [paneB.calibration],
  );
  const homography = activePane === 'A' ? homographyA : homographyB;
  const reprojection = useMemo(
    () =>
      homography
        ? reprojectionError(
            homography,
            activeBundle.calibration.map((c) => ({ from: c.image, to: c.plane })),
          )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [homography, activeBundle.calibration],
  );
  const visibleA = useMemo(() => visibleAnnotations(annotations, time), [annotations, time]);
  const visibleB = useMemo(
    () => visibleAnnotations(paneB.annotations, timeB),
    [paneB.annotations, timeB],
  );
  const visible = activePane === 'A' ? visibleA : visibleB;
  const cursorPlane = useMemo(
    () => (cursor && homography ? applyHomography(homography, cursor) : null),
    [cursor, homography],
  );
  const common = useMemo(
    () => (sourceB ? commonRange(sync, duration, durationB) : null),
    [sourceB, sync, duration, durationB],
  );

  // Letterboxed pane boxes inside the stage, per layout.
  const paneBoxes = useMemo(() => {
    const fit = (maxW: number, maxH: number, ratio: number) => {
      if (maxW <= 0 || maxH <= 0) return { width: 0, height: 0 };
      const width = Math.min(maxW, maxH * ratio);
      return { width, height: width / ratio };
    };
    const innerW = Math.max(0, stageSize.width - 36);
    const innerH = Math.max(0, stageSize.height - 36);
    if (!sourceB || layout === 'overlay') {
      const box = fit(innerW, innerH, aspectA);
      return { A: box, B: box };
    }
    if (layout === 'side') {
      const maxW = (innerW - 12) / 2;
      return { A: fit(maxW, innerH, aspectA), B: fit(maxW, innerH, aspectB) };
    }
    const maxH = (innerH - 12) / 2;
    return { A: fit(innerW, maxH, aspectA), B: fit(innerW, maxH, aspectB) };
  }, [stageSize, sourceB, layout, aspectA, aspectB]);

  const snapshot = useCallback(
    (pane: PaneId): Snapshot => ({
      pane,
      ...(pane === 'A' ? bundleARef.current : paneB),
    }),
    [paneB],
  );

  const pushHistory = useCallback(
    (pane: PaneId = activePane) => {
      setUndoStack((stack) => [...stack.slice(-99), snapshot(pane)]);
      setRedoStack([]);
    },
    [snapshot, activePane],
  );

  const applySnapshot = useCallback(
    (snap: Snapshot) => {
      const { pane, ...bundle } = snap;
      updateBundle(pane, () => ({ ...bundle, tracks: bundle.tracks ?? [] }));
      setDraftPoints([]);
    },
    [updateBundle],
  );

  const undo = useCallback(() => {
    setUndoStack((stack) => {
      const previous = stack[stack.length - 1];
      if (!previous) return stack;
      setRedoStack((redo) => [...redo, snapshot(previous.pane)]);
      applySnapshot(previous);
      return stack.slice(0, -1);
    });
  }, [snapshot, applySnapshot]);

  const redo = useCallback(() => {
    setRedoStack((stack) => {
      const next = stack[stack.length - 1];
      if (!next) return stack;
      setUndoStack((undoStackPrev) => [...undoStackPrev, snapshot(next.pane)]);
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
    (tSec: number, pane: PaneId = 'A') => {
      const path =
        pane === 'A'
          ? (proxyPathRef.current ?? sourceRef.current?.path)
          : (proxyPathBRef.current ?? sourceBRef.current?.path);
      if (!path || !isTauri()) return;
      const token = ++overlayTokenRef.current;
      extractFrame(path, tSec * 1000, 1280, perfModeRef.current)
        .then((frame) => {
          if (frame && token === overlayTokenRef.current) {
            const url = `data:${frame.mimeType};base64,${frame.jpegBase64}`;
            if (pane === 'A') setFrameOverlay(url);
            else setFrameOverlayB(url);
          }
        })
        .catch((e: unknown) => {
          if (token === overlayTokenRef.current) engineNotice(e);
        });
    },
    [engineNotice],
  );

  const showEngineFrameDebounced = useCallback(
    (tSec: number, pane: PaneId = 'A') => {
      if (overlayTimerRef.current !== null) window.clearTimeout(overlayTimerRef.current);
      overlayTimerRef.current = window.setTimeout(() => showEngineFrame(tSec, pane), 120);
    },
    [showEngineFrame],
  );

  /** Seek B to the instant matching A time `tA` (linked transport). */
  const syncBToA = useCallback(
    (tA: number, showFrame = true) => {
      const playerB = playerRefB.current;
      if (!playerB || !sourceBRef.current || !linkedRef.current) return;
      const durationBNow = playerB.getMetadata().duration;
      const target = clampedTimeBForA(
        syncRef.current,
        tA,
        Number.isFinite(durationBNow) ? durationBNow : 0,
      );
      playerB.seek(target);
      setTimeB(target);
      if (showFrame && !playerB.getState().playing) showEngineFrame(target, 'B');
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

  const loadSourceB = useCallback(
    (next: VideoSource) => {
      const token = ++loadTokenBRef.current;
      setError(null);
      setProbeB(null);
      probeBRef.current = null;
      setProxyPathB(null);
      setProxyBusyB(false);
      setFrameOverlayB(null);
      setMetaB({ duration: Number.NaN, width: 0, height: 0 });
      setSourceB(next);
      sourceBRef.current = next;
      playerRefB.current?.load(next);
      playerRefB.current?.setRate(playbackRateB(syncRef.current, rate));
      // Land B on the instant matching A's current time.
      pendingSeekBRef.current = clampedTimeBForA(
        syncRef.current,
        playerRef.current?.getState().time ?? 0,
        Number.POSITIVE_INFINITY,
      );
      if (next.path && isTauri()) {
        probeVideo(next.path)
          .then((result) => {
            if (!result || token !== loadTokenBRef.current) return;
            setProbeB(result);
            probeBRef.current = result;
            setMetaB({
              duration: result.durationSec,
              width: result.width,
              height: result.height,
            });
            if (result.fps > 0) setFpsB(Math.round(result.fps * 1000) / 1000);
          })
          .catch((e: unknown) => {
            if (token === loadTokenBRef.current) engineNotice(e);
          });
      }
    },
    [rate, engineNotice],
  );

  const closeB = useCallback(() => {
    playerRefB.current?.pause();
    setSourceB(null);
    sourceBRef.current = null;
    setProbeB(null);
    probeBRef.current = null;
    setProxyPathB(null);
    setFrameOverlayB(null);
    setMetaB({ duration: Number.NaN, width: 0, height: 0 });
    setTimeB(0);
    setActivePane('A');
  }, []);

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
    if (!videoRefB.current || playerRefB.current) return;
    const player = new Html5Player(videoRefB.current);
    playerRefB.current = player;
    const offs = [
      player.on('metadata', () => {
        if (!probeBRef.current) setMetaB(player.getMetadata());
        if (pendingSeekBRef.current !== null) {
          const target = Math.min(
            pendingSeekBRef.current,
            player.getMetadata().duration || pendingSeekBRef.current,
          );
          player.seek(target);
          setTimeB(target);
          pendingSeekBRef.current = null;
        }
      }),
      player.on('play', () => setFrameOverlayB(null)),
      player.on('error', () => setError(t('error.playback'))),
    ];
    return () => {
      offs.forEach((off) => off());
      player.dispose();
      playerRefB.current = null;
    };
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
          syncBToA(jump, false);
        } else {
          setTime(tSec);
          const playerB = playerRefB.current;
          if (playerB && sourceBRef.current && linkedRef.current) {
            setTimeB(playerB.getState().time);
            const expected = clampedTimeBForA(
              syncRef.current,
              tSec,
              playerB.getMetadata().duration || 0,
            );
            // Drift correction: resync only beyond ~1.5 B frames.
            if (Math.abs(playerB.getState().time - expected) > 1.5 / Math.max(1, fpsB)) {
              playerB.seek(expected);
            }
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, loop, loopOn, syncBToA, fpsB]);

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

  const applyProject = useCallback(
    (project: ProjectFile) => {
      setAnnotations(project.annotations);
      setTracks(project.tracks);
      setSelectedTrackId(project.tracks[0]?.id ?? null);
      setCalibration(project.calibration);
      setPresetId(project.plane.presetId);
      setPlaneWidth(project.plane.width);
      setPlaneHeight(project.plane.height);
      if (project.compare) {
        setLayout(project.compare.layout);
        setSync(project.compare.sync);
        setOverlayOpacity(project.compare.overlayOpacity);
        setBlend(project.compare.blend);
        const second = project.compare.second;
        if (second) {
          setPaneB({
            annotations: second.annotations,
            tracks: second.tracks,
            calibration: second.calibration,
            presetId: second.plane.presetId,
            planeWidth: second.plane.width,
            planeHeight: second.plane.height,
            selectedId: null,
            selectedTrackId: second.tracks[0]?.id ?? null,
          });
          if (second.video.path && isTauri()) {
            void sourceFromPath(second.video.path, second.video.name)
              .then((src) => loadSourceB(src))
              .catch(() => undefined);
          }
        }
      }
    },
    [loadSourceB],
  );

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
      applyProject(project);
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
    if (sourceB || paneB.annotations.length > 0 || paneB.tracks.length > 0) {
      project.compare = {
        layout,
        sync,
        overlayOpacity,
        blend,
        second: {
          video: { name: sourceB?.name ?? '', path: sourceB?.path ?? null },
          annotations: paneB.annotations,
          calibration: paneB.calibration,
          plane: {
            presetId: paneB.presetId,
            width: paneB.planeWidth,
            height: paneB.planeHeight,
          },
          tracks: paneB.tracks,
        },
      };
    }
    return project;
  }, [source, annotations, tracks, calibration, presetId, planeWidth, planeHeight, sourceB, paneB, layout, sync, overlayOpacity, blend]);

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
    const playerB = playerRefB.current;
    if (player.getState().playing) {
      player.pause();
      playerB?.pause();
      const tSec = player.getState().time;
      setTime(tSec);
      showEngineFrame(tSec);
      if (playerB && sourceBRef.current) {
        setTimeB(playerB.getState().time);
        showEngineFrame(playerB.getState().time, 'B');
      }
    } else {
      if (playerB && sourceBRef.current && linkedRef.current) {
        syncBToA(player.getState().time, false);
        playerB.setRate(playbackRateB(syncRef.current, rate));
        void playerB.play().catch(() => undefined);
      }
      void player.play().catch(() => setError(t('error.playFailed')));
    }
  }, [source, showEngineFrame, syncBToA, rate, t]);

  const step = useCallback(
    (deltaFrames: number) => {
      const player = playerRef.current;
      if (!player || !source) return;
      player.pause();
      playerRefB.current?.pause();
      const target = stepFrameTime(player.getState().time, deltaFrames, fps, duration);
      player.seek(target);
      setTime(target);
      showEngineFrame(target);
      syncBToA(target);
    },
    [source, fps, duration, showEngineFrame, syncBToA],
  );

  const seekTo = useCallback(
    (tSec: number) => {
      playerRef.current?.seek(tSec);
      setTime(tSec);
      if (!playerRef.current?.getState().playing) showEngineFrameDebounced(tSec);
      syncBToA(tSec);
    },
    [showEngineFrameDebounced, syncBToA],
  );

  /** Independent B seek (unlinked scrubbing or B-pane tools). */
  const seekB = useCallback(
    (tSec: number) => {
      playerRefB.current?.seek(tSec);
      setTimeB(tSec);
      if (!playerRefB.current?.getState().playing) showEngineFrameDebounced(tSec, 'B');
    },
    [showEngineFrameDebounced],
  );

  /** Step one pane by frames; linked mode moves the master instead. */
  const stepPane = useCallback(
    (pane: PaneId, deltaFrames: number) => {
      if (pane === 'A' || linkedRef.current) {
        if (pane === 'A') {
          step(deltaFrames);
        } else {
          // B frames -> equivalent A time, then master-step there.
          const playerB = playerRefB.current;
          if (!playerB) return;
          const targetB = stepFrameTime(playerB.getState().time, deltaFrames, fpsB, durationB);
          seekTo(clampedTimeAForB(syncRef.current, targetB, duration));
        }
        return;
      }
      const playerB = playerRefB.current;
      if (!playerB || !sourceBRef.current) return;
      playerB.pause();
      const target = stepFrameTime(playerB.getState().time, deltaFrames, fpsB, durationB);
      seekB(target);
      showEngineFrame(target, 'B');
    },
    [step, seekTo, seekB, showEngineFrame, fpsB, durationB, duration],
  );

  const createProxyFor = useCallback(
    async (pane: PaneId) => {
      const original = pane === 'A' ? sourceRef.current : sourceBRef.current;
      const busy = pane === 'A' ? proxyBusy : proxyBusyB;
      if (!original?.path || busy) return;
      const setBusy = pane === 'A' ? setProxyBusy : setProxyBusyB;
      const setPercent = pane === 'A' ? setProxyPercent : setProxyPercentB;
      setBusy(true);
      setPercent(0);
      setNotice(null);
      const off = await onProxyProgress((progress) => {
        if (progress.path === original.path) setPercent(Math.max(0, progress.percent));
      });
      try {
        const result = await makeProxy(original.path, 720, perfModeRef.current);
        if (!result) return;
        const proxySource = await sourceFromPath(result.proxyPath, original.name);
        const player = pane === 'A' ? playerRef.current : playerRefB.current;
        if (pane === 'A') {
          pendingSeekRef.current = player?.getState().time ?? 0;
          setProxyPath(result.proxyPath);
          setFrameOverlay(null);
        } else {
          pendingSeekBRef.current = player?.getState().time ?? 0;
          setProxyPathB(result.proxyPath);
          proxyPathBRef.current = result.proxyPath;
          setFrameOverlayB(null);
        }
        player?.load(proxySource);
        player?.setRate(
          pane === 'A' ? rate : playbackRateB(syncRef.current, rate),
        );
        setNotice(result.cached ? t('proxy.reused') : t('proxy.ready'));
      } catch (e) {
        engineNotice(e);
      } finally {
        off();
        setBusy(false);
      }
    },
    [proxyBusy, proxyBusyB, rate, t, engineNotice],
  );

  const createProxy = useCallback(() => createProxyFor('A'), [createProxyFor]);

  const changeRate = useCallback(
    (next: number) => {
      setRate(next);
      playerRef.current?.setRate(next);
      playerRefB.current?.setRate(playbackRateB(syncRef.current, next));
    },
    [],
  );

  const openPicker = useCallback(async () => {
    if (isTauri()) {
      const picked = await pickVideoNative().catch(() => null);
      if (picked) loadSource(picked);
    } else {
      fileInputRef.current?.click();
    }
  }, [loadSource]);

  const openPickerB = useCallback(async () => {
    if (isTauri()) {
      const picked = await pickVideoNative().catch(() => null);
      if (picked) loadSourceB(picked);
    } else {
      fileInputRefB.current?.click();
    }
  }, [loadSourceB]);

  /** Swap A and B contents (videos, bundles, sync anchors invert). */
  const swapPanes = useCallback(async () => {
    if (!sourceBRef.current) return;
    const aSource = sourceRef.current;
    const bSource = sourceBRef.current;
    const aBundle = bundleARef.current;
    playerRef.current?.pause();
    playerRefB.current?.pause();
    setPlaying(false);
    // Bundles and metadata swap; players reload the other source
    // (proxy file when one exists, original otherwise).
    updateBundle('A', () => paneB);
    setPaneB(aBundle);
    setSource(bSource);
    setSourceB(aSource);
    sourceRef.current = bSource;
    sourceBRef.current = aSource;
    setMeta(metaB);
    setMetaB(meta);
    setFps(fpsB);
    setFpsB(fps);
    setProbe(probeB);
    setProbeB(probe);
    probeRef.current = probeB;
    probeBRef.current = probe;
    setProxyPath(proxyPathB);
    setProxyPathB(proxyPath);
    proxyPathRef.current = proxyPathB;
    proxyPathBRef.current = proxyPath;
    setTime(timeB);
    setTimeB(time);
    setFrameOverlay(frameOverlayB);
    setFrameOverlayB(frameOverlay);
    setSync((prev) => swappedSync(prev));
    setLoop(EMPTY_LOOP);
    setLoopOn(false);
    const loadInto = async (
      player: VideoPlayer | null,
      src: VideoSource | null,
      proxy: string | null,
      seek: number,
    ) => {
      if (!player || !src) return;
      const effective = proxy ? await sourceFromPath(proxy, src.name) : src;
      player.load(effective);
      player.seek(seek);
    };
    await loadInto(playerRef.current, bSource, proxyPathB, timeB);
    await loadInto(playerRefB.current, aSource, proxyPath, time);
  }, [paneB, updateBundle, metaB, meta, fpsB, fps, probeB, probe, proxyPathB, proxyPath, timeB, time, frameOverlayB, frameOverlay]);

  // --- Phase 3 interactions -------------------------------------------------

  const timeOf = useCallback(
    (pane: PaneId) => (pane === 'A' ? time : timeB),
    [time, timeB],
  );

  const finishAnnotation = useCallback(
    (type: AnnotationType, points: Point[], pane: PaneId = activePane) => {
      pushHistory(pane);
      const paneTime = timeOf(pane);
      const annotation: Annotation = {
        id: newAnnotationId(),
        type,
        points,
        time: paneTime,
        endTime:
          durationOption === 'always' ? null : paneTime + Number(durationOption),
        color,
        ...(type === 'text' ? { text: textInput.trim() } : {}),
      };
      updateBundle(pane, (bundle) => ({
        ...bundle,
        annotations: [...bundle.annotations, annotation],
        selectedId: annotation.id,
      }));
      setDraftPoints([]);
    },
    [pushHistory, timeOf, durationOption, color, textInput, activePane, updateBundle],
  );

  const deleteAnnotation = useCallback(
    (id: string, pane: PaneId = activePane) => {
      pushHistory(pane);
      updateBundle(pane, (bundle) => ({
        ...bundle,
        annotations: bundle.annotations.filter((a) => a.id !== id),
        selectedId: bundle.selectedId === id ? null : bundle.selectedId,
      }));
    },
    [pushHistory, activePane, updateBundle],
  );

  // --- Phase 4: tracking ----------------------------------------------------

  const selectedTrack =
    activeBundle.tracks.find((track) => track.id === activeBundle.selectedTrackId) ?? null;

  const createTrack = useCallback(() => {
    pushHistory(activePane);
    const count = activeBundle.tracks.length;
    const track = emptyTrack(
      t('tracks.defaultName', { index: count + 1 }),
      TRACK_COLORS[count % TRACK_COLORS.length] as string,
    );
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      tracks: [...bundle.tracks, track],
      selectedTrackId: track.id,
    }));
    setTool('track');
    return track;
  }, [pushHistory, t, activeBundle.tracks.length, activePane, updateBundle]);

  const updateTrack = useCallback(
    (id: string, update: (track: Track) => Track, pane: PaneId = activePane) => {
      updateBundle(pane, (bundle) => ({
        ...bundle,
        tracks: bundle.tracks.map((track) => (track.id === id ? update(track) : track)),
      }));
    },
    [activePane, updateBundle],
  );

  const recordTrackSample = useCallback(
    (point: Point, pane: PaneId = activePane) => {
      const bundle = bundleOf(pane);
      const paneTime = timeOf(pane);
      let track = bundle.tracks.find((item) => item.id === bundle.selectedTrackId) ?? null;
      pushHistory(pane);
      if (!track) {
        track = emptyTrack(
          t('tracks.defaultName', { index: bundle.tracks.length + 1 }),
          TRACK_COLORS[bundle.tracks.length % TRACK_COLORS.length] as string,
        );
        const created = upsertSample(track, {
          time: paneTime, point, source: 'manual', confidence: 1,
        });
        updateBundle(pane, (current) => ({
          ...current,
          tracks: [...current.tracks, created],
          selectedTrackId: created.id,
        }));
      } else {
        const trackId = track.id;
        updateTrack(
          trackId,
          (current) =>
            upsertSample(current, {
              time: paneTime, point, source: 'manual', confidence: 1,
            }),
          pane,
        );
      }
      if (trackStep > 0) stepPane(pane, trackStep);
    },
    [bundleOf, timeOf, t, pushHistory, updateBundle, updateTrack, trackStep, stepPane, activePane],
  );

  /**
   * Semi-automatic tracking: seed template from the last sample, then
   * frame-by-frame NCC matching around a velocity-predicted position.
   * Chunked with awaits so the UI stays responsive; cancellable; stops
   * when similarity drops below the threshold (lost target).
   */
  const runAutoTrack = useCallback(async () => {
    const track = selectedTrack;
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!track || !paneSource || autoTracking) return;
    const paneVideoRef = pane === 'A' ? videoRef : videoRefB;
    const paneFps = pane === 'A' ? fps : fpsB;
    const paneDuration = pane === 'A' ? duration : durationB;
    const seed = track.samples[track.samples.length - 1];
    if (!seed) {
      setNotice(t('tracks.needSeed'));
      return;
    }
    const path =
      (pane === 'A' ? proxyPathRef.current : proxyPathBRef.current) ??
      paneSource.path ??
      null;
    const seedTime = seed.time;
    const seedGray = await captureFrameGray(
      paneVideoRef.current, path, seedTime, perfModeRef.current,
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
    pushHistory(pane);
    autoCancelRef.current = false;
    setAutoTracking(true);
    (pane === 'A' ? playerRef : playerRefB).current?.pause();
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
        const nextTime = currentTime + frameStep / paneFps;
        if (paneDuration > 0 && nextTime > paneDuration) {
          reason = 'end';
          break;
        }
        // Web path: seek the element and wait for the frame.
        if (!path || !isTauri()) {
          const video = paneVideoRef.current;
          if (!video) break;
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            video.addEventListener('seeked', done, { once: true });
            video.currentTime = nextTime;
            window.setTimeout(done, 500);
          });
        }
        const gray = await captureFrameGray(
          paneVideoRef.current, path, nextTime, perfModeRef.current,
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
        updateTrack(track.id, (currentTrack) => upsertSample(currentTrack, sample), pane);
        if (pane === 'A') seekTo(nextTime);
        else seekB(nextTime);
        setNotice(
          t('tracks.autoProgress', {
            frame: Math.round(nextTime * paneFps),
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
    selectedTrack, source, sourceB, autoTracking, templateSize, trackStep, fps,
    fpsB, duration, durationB, matchThreshold, pushHistory, updateTrack, seekTo,
    seekB, t, activePane,
  ]);

  const onOverlayDown = useCallback(
    (pane: PaneId, point: Point) => {
      const paneSource = pane === 'A' ? source : sourceB;
      if (!paneSource) return;
      if (pane !== activePane) setActivePane(pane);
      const bundle = bundleOf(pane);
      const paneAspect = pane === 'A' ? aspectA : aspectB;
      const paneVisible = pane === 'A' ? visibleA : visibleB;
      const paneTargets = calibrationTargets(planeOf(bundle));
      if (tool === 'track') {
        recordTrackSample(point, pane);
        return;
      }
      if (tool === 'calibrate') {
        const handleIndex = bundle.calibration.findIndex(
          (c) => Math.hypot(c.image.x - point.x, (c.image.y - point.y) / paneAspect) < 0.025,
        );
        if (handleIndex >= 0) {
          pushHistory(pane);
          dragRef.current = { kind: 'calibration', index: handleIndex, pane };
          return;
        }
        const target = paneTargets[bundle.calibration.length];
        if (!target) return;
        pushHistory(pane);
        updateBundle(pane, (current) => ({
          ...current,
          calibration: [
            ...current.calibration,
            { targetId: target.id, image: point, plane: target.plane },
          ],
        }));
        return;
      }
      if (tool === 'select') {
        const hit = hitTestAnnotation(paneVisible, point, 0.025, paneAspect);
        updateBundle(pane, (current) => ({ ...current, selectedId: hit?.id ?? null }));
        if (hit) {
          pushHistory(pane);
          const pointIndex = nearestPointIndex(hit, point, 0.025, paneAspect);
          dragRef.current =
            pointIndex >= 0 && hit.type !== 'freehand'
              ? { kind: 'point', id: hit.id, index: pointIndex, pane }
              : { kind: 'annotation', id: hit.id, last: point, pane };
        }
        return;
      }
      if (tool === 'eraser') {
        const hit = hitTestAnnotation(paneVisible, point, 0.025, paneAspect);
        if (hit) deleteAnnotation(hit.id, pane);
        return;
      }
      if (tool === 'freehand') {
        dragRef.current = { kind: 'freehand', pane };
        setDraftPoints([point]);
        return;
      }
      const next = [...draftPoints, point];
      if (next.length >= TOOL_POINT_COUNT[tool]) {
        finishAnnotation(tool, next, pane);
      } else {
        setDraftPoints(next);
      }
    },
    [source, sourceB, activePane, bundleOf, aspectA, aspectB, visibleA, visibleB, tool, draftPoints, finishAnnotation, deleteAnnotation, pushHistory, recordTrackSample, updateBundle],
  );

  const onOverlayMove = useCallback(
    (pane: PaneId, point: Point, buttons: number) => {
      if (pane === activePane) setCursor(point);
      const drag = dragRef.current;
      if (!drag || buttons === 0 || drag.pane !== pane) return;
      if (drag.kind === 'calibration') {
        updateBundle(pane, (bundle) => ({
          ...bundle,
          calibration: bundle.calibration.map((c, i) =>
            i === drag.index ? { ...c, image: point } : c,
          ),
        }));
      } else if (drag.kind === 'point') {
        updateBundle(pane, (bundle) => ({
          ...bundle,
          annotations: bundle.annotations.map((a) =>
            a.id === drag.id
              ? { ...a, points: a.points.map((pt, i) => (i === drag.index ? point : pt)) }
              : a,
          ),
        }));
      } else if (drag.kind === 'annotation') {
        const dx = point.x - drag.last.x;
        const dy = point.y - drag.last.y;
        drag.last = point;
        updateBundle(pane, (bundle) => ({
          ...bundle,
          annotations: bundle.annotations.map((a) =>
            a.id === drag.id ? translateAnnotation(a, dx, dy) : a,
          ),
        }));
      } else if (drag.kind === 'freehand') {
        setDraftPoints((prev) => {
          const last = prev[prev.length - 1];
          if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.004) return prev;
          return [...prev, point];
        });
      }
    },
    [activePane, updateBundle],
  );

  const onOverlayUp = useCallback(() => {
    if (dragRef.current?.kind === 'freehand') {
      if (draftPoints.length >= 2) {
        finishAnnotation('freehand', draftPoints, dragRef.current.pane);
      } else setDraftPoints([]);
    }
    dragRef.current = null;
  }, [draftPoints, finishAnnotation]);

  const changePreset = useCallback(
    (id: string) => {
      pushHistory(activePane);
      const next = planePreset(id);
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        presetId: id,
        planeWidth: next.width,
        planeHeight: next.height,
        calibration: [],
      }));
    },
    [pushHistory, activePane, updateBundle],
  );

  const applyPlaneSize = useCallback(
    (width: number, height: number) => {
      if (!(width > 0) || !(height > 0)) return;
      if (width === activeBundle.planeWidth && height === activeBundle.planeHeight) return;
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        planeWidth: width,
        planeHeight: height,
        presetId: 'custom',
        calibration: [],
      }));
    },
    [activeBundle.planeWidth, activeBundle.planeHeight, pushHistory, activePane, updateBundle],
  );

  const saveProject = useCallback(() => {
    const base = (source?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
    downloadText(`${base}.kinetika.json`, serializeProject(currentProject()), 'application/json');
  }, [source, currentProject]);

  const exportCsv = useCallback(() => {
    const activeMeta = activePane === 'A' ? meta : metaB;
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    downloadText(
      `${base}-annotations.csv`,
      annotationsToCsv(
        activeBundle.annotations,
        homography,
        activeMeta.width || 1920,
        activeMeta.height || 1080,
      ),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.annotations, homography, meta, metaB, activePane]);

  const loadProjectFile = useCallback(
    async (file: File) => {
      const project = parseProject(await file.text());
      if (!project) {
        setError(t('project.loadFailed'));
        return;
      }
      pushHistory('A');
      applyProject(project);
      setError(null);
      setNotice(
        source && project.video.name && project.video.name !== source.name
          ? t('project.videoMismatch', { name: project.video.name })
          : t('project.loaded', { count: project.annotations.length }),
      );
    },
    [pushHistory, source, t, applyProject],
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
      if (tool === 'track' && activeBundle.selectedTrackId && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const delta = e.shiftKey ? 0.0005 : 0.003;
        const dx = e.key === 'ArrowRight' ? delta : e.key === 'ArrowLeft' ? -delta : 0;
        const dy = e.key === 'ArrowDown' ? delta : e.key === 'ArrowUp' ? -delta : 0;
        updateTrack(activeBundle.selectedTrackId as string, (track) => nudgeLastSample(track, dx, dy));
        return;
      }
      if (tool === 'track' && activeBundle.selectedTrackId && e.key === 'Backspace') {
        e.preventDefault();
        pushHistory();
        updateTrack(activeBundle.selectedTrackId as string, removeLastSample);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && activeBundle.selectedId) {
        deleteAnnotation(activeBundle.selectedId);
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
        updateBundle(activePane, (bundle) => ({ ...bundle, selectedId: null }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [source, togglePlay, step, undo, redo, activeBundle.selectedId, activeBundle.selectedTrackId, deleteAnnotation, tool, updateTrack, pushHistory, updateBundle, activePane]);

  const onDropPane = (pane: PaneId) => (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && looksLikeVideo(file)) {
      if (pane === 'A') loadSource(sourceFromFile(file));
      else loadSourceB(sourceFromFile(file));
    } else if (file) setError(t('error.notVideo', { name: file.name }));
  };

  const onDrop = (e: React.DragEvent) => {
    // Drop outside a pane: first video if empty, otherwise second.
    onDropPane(source ? 'B' : 'A')(e);
  };

  const calibrating = tool === 'calibrate';
  const activeSource = activePane === 'A' ? source : sourceB;
  const activeFps = activePane === 'A' ? fps : fpsB;
  const seekActive = (tSec: number) => {
    if (activePane === 'A') seekTo(tSec);
    else if (linked) seekTo(clampedTimeAForB(sync, tSec, duration));
    else seekB(tSec);
  };
  const nextTarget = targets[activeBundle.calibration.length];
  const calibrationHint = !calibrating
    ? null
    : nextTarget
      ? t(nextTarget.corner ? 'calibration.clickCorner' : 'calibration.clickExtra', {
          index: activeBundle.calibration.length + 1,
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
    return activeBundle.tracks
      .filter((track) => track.visible)
      .map((track) => ({
        color: track.color,
        selected: track.id === activeBundle.selectedTrackId,
        points: track.samples.flatMap((sample) => {
          const planePoint = applyHomography(homography, sample.point);
          return planePoint ? [planePoint] : [];
        }),
      }));
  }, [activeBundle.tracks, homography, activeBundle.selectedTrackId]);

  const selectedKinematics = useMemo(
    () =>
      selectedTrack
        ? trackKinematics(selectedTrack, homography, { smoothingWindow })
        : [],
    [selectedTrack, homography, smoothingWindow],
  );

  const measureLabel = useCallback(
    (annotation: Annotation): string => {
      const activeMeta = activePane === 'A' ? meta : metaB;
      const measurement = measureAnnotation(
        annotation, homography, activeMeta.width || 1920, activeMeta.height || 1080,
      );
      if (!measurement) return '';
      const digits = measurement.unit === 'px' ? 0 : 2;
      return `${measurement.value.toFixed(digits)} ${measurement.unit}`;
    },
    [homography, meta, metaB, activePane],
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
          <div className={`panes layout-${sourceB ? layout : 'single'}`}>
            {(['A', 'B'] as PaneId[]).map((pane) => {
                const bundle = pane === 'A' ? bundleA : paneB;
                const paneSource = pane === 'A' ? source : sourceB;
                const paneTime = pane === 'A' ? time : timeB;
                const paneVisible = pane === 'A' ? visibleA : visibleB;
                const paneHomography = pane === 'A' ? homographyA : homographyB;
                const panePlane = pane === 'A' ? planeA : planeB;
                const tinted = tint && layout === 'overlay' && sourceB;
                const overlayAnnotations = tinted
                  ? paneVisible.map((a) => ({ ...a, color: PANE_TINT[pane] }))
                  : paneVisible;
                const overlayTracks = tinted
                  ? bundle.tracks.map((track) => ({ ...track, color: PANE_TINT[pane] }))
                  : bundle.tracks;
                const isOverlayB = layout === 'overlay' && pane === 'B' && sourceB;
                return (
                  <div
                    key={pane}
                    className={`pane${activePane === pane && sourceB ? ' pane-active' : ''}${isOverlayB ? ' pane-overlay' : ''}${pane === 'B' && !sourceB ? ' pane-hidden' : ''}`}
                    style={{
                      width: paneBoxes[pane].width,
                      height: paneBoxes[pane].height,
                      ...(isOverlayB
                        ? {
                            opacity: overlayOpacity,
                            mixBlendMode: blend ? ('difference' as const) : undefined,
                          }
                        : {}),
                    }}
                    onDrop={onDropPane(pane)}
                    onDragOver={(e) => e.preventDefault()}
                  >
                    {sourceB && (
                      <button
                        type="button"
                        className="pane-label"
                        onClick={() => setActivePane(pane)}
                        title={t('compare.activePane', { pane: t(pane === 'A' ? 'compare.paneA' : 'compare.paneB') })}
                      >
                        {t(pane === 'A' ? 'compare.paneA' : 'compare.paneB')}
                        {paneSource ? ` - ${paneSource.name}` : ''}
                      </button>
                    )}
                    <video
                      ref={pane === 'A' ? videoRef : videoRefB}
                      className={paneSource ? 'video' : 'video hidden'}
                    />
                    {paneSource && (pane === 'A' ? frameOverlay : frameOverlayB) && (
                      <img
                        className="frame-overlay"
                        src={(pane === 'A' ? frameOverlay : frameOverlayB) as string}
                        alt=""
                        aria-hidden="true"
                      />
                    )}
                    {paneSource && (
                      <AnnotationOverlay
                        annotations={overlayAnnotations}
                        draft={
                          activePane === pane &&
                          draftPoints.length > 0 &&
                          tool !== 'select' &&
                          tool !== 'eraser' &&
                          tool !== 'calibrate' &&
                          tool !== 'track'
                            ? { type: tool, points: draftPoints, color }
                            : null
                        }
                        selectedId={bundle.selectedId}
                        calibration={bundle.calibration}
                        calibrating={calibrating && activePane === pane}
                        showGrid={showGrid}
                        plane={panePlane}
                        preset={planePreset(bundle.presetId)}
                        planeToImage={
                          paneHomography ? invertHomography(paneHomography) : null
                        }
                        cursor={activePane === pane ? cursor : null}
                        tracks={overlayTracks}
                        selectedTrackId={bundle.selectedTrackId}
                        time={paneTime}
                        trailSeconds={trailSeconds}
                        speedColor={speedColor}
                        smoothingWindow={smoothingWindow}
                        homography={paneHomography}
                        onPointerDown={(point) => onOverlayDown(pane, point)}
                        onPointerMove={(point, buttons) =>
                          onOverlayMove(pane, point, buttons)
                        }
                        onPointerUp={onOverlayUp}
                        onPointerLeave={() => setCursor(null)}
                      />
                    )}
                    {paneSource && activePane === pane && cursorPlane && (
                      <div className="cursor-readout">
                        {t(
                          isInsidePlane(plane, cursorPlane)
                            ? 'calibration.cursor'
                            : 'calibration.cursorOutside',
                          { x: cursorPlane.x.toFixed(2), y: cursorPlane.y.toFixed(2) },
                        )}
                      </div>
                    )}
                    {!paneSource && pane === 'A' && (
                      <div className="empty">
                        <h2>{t('empty.title')}</h2>
                        <p>{t('empty.body', { button: t('openVideo') })}</p>
                        <p className="hint">{t('empty.hint')}</p>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
          {dragging && <div className="drop-overlay">{t('drop.release')}</div>}
        </main>

        <aside className="sidepanel">
          <section aria-label={t('compare.title')}>
            <h2>{t('compare.title')}</h2>
            <div className="group">
              <button type="button" disabled={!source} onClick={() => void openPickerB()}>
                {t('compare.openSecond')}
              </button>
              <input
                ref={fileInputRefB}
                type="file"
                accept="video/*,.mkv,.ts"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) loadSourceB(sourceFromFile(file));
                  e.target.value = '';
                }}
              />
              {sourceB && (
                <>
                  <button type="button" onClick={() => void swapPanes()}>
                    {t('compare.swap')}
                  </button>
                  <button type="button" onClick={closeB}>
                    {t('compare.closeSecond')}
                  </button>
                </>
              )}
            </div>
            {sourceB && (
              <div className="tool-options">
                <div className="group" role="group" aria-label={t('compare.activePane', { pane: activePane })}>
                  {(['A', 'B'] as PaneId[]).map((pane) => (
                    <button
                      key={pane}
                      type="button"
                      className={activePane === pane ? 'active' : ''}
                      onClick={() => setActivePane(pane)}
                    >
                      {t(pane === 'A' ? 'compare.paneA' : 'compare.paneB')}
                    </button>
                  ))}
                </div>
                <label className="field">
                  {t('compare.layout')}
                  <select
                    value={layout}
                    onChange={(e) => setLayout(e.target.value as CompareLayout)}
                  >
                    <option value="side">{t('compare.layoutSide')}</option>
                    <option value="stacked">{t('compare.layoutStacked')}</option>
                    <option value="overlay">{t('compare.layoutOverlay')}</option>
                  </select>
                </label>
                {layout === 'overlay' && (
                  <>
                    <label className="field">
                      {t('compare.opacity')}
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={overlayOpacity}
                        onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                      />
                    </label>
                    <label className="field">
                      <input
                        type="checkbox"
                        checked={blend}
                        onChange={(e) => setBlend(e.target.checked)}
                      />
                      {t('compare.blend')}
                    </label>
                    <label className="field">
                      <input
                        type="checkbox"
                        checked={tint}
                        onChange={(e) => setTint(e.target.checked)}
                      />
                      {t('compare.tint')}
                    </label>
                  </>
                )}
                <label className="field">
                  <input
                    type="checkbox"
                    checked={linked}
                    onChange={(e) => {
                      setLinked(e.target.checked);
                      linkedRef.current = e.target.checked;
                      if (e.target.checked) {
                        syncBToA(playerRef.current?.getState().time ?? time);
                      } else {
                        playerRefB.current?.pause();
                      }
                    }}
                  />
                  {t('compare.linked')}
                </label>
                <div className="group">
                  <button
                    type="button"
                    title={t('compare.syncHereTitle')}
                    onClick={() => {
                      const next = {
                        ...sync,
                        anchorA: playerRef.current?.getState().time ?? time,
                        anchorB: playerRefB.current?.getState().time ?? timeB,
                      };
                      setSync(next);
                      syncRef.current = next;
                    }}
                  >
                    {t('compare.syncHere')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = shiftAnchorBFrames(sync, -1, fpsB);
                      setSync(next);
                      syncRef.current = next;
                      syncBToA(playerRef.current?.getState().time ?? time);
                    }}
                  >
                    {t('compare.offsetBack')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = shiftAnchorBFrames(sync, 1, fpsB);
                      setSync(next);
                      syncRef.current = next;
                      syncBToA(playerRef.current?.getState().time ?? time);
                    }}
                  >
                    {t('compare.offsetForward')}
                  </button>
                </div>
                <label className="field">
                  {t('compare.rateRatio')}
                  <input
                    type="number"
                    min="0.01"
                    step="0.1"
                    key={`ratio-${sync.rateRatio}`}
                    defaultValue={sync.rateRatio}
                    onBlur={(e) => {
                      const value = Number(e.target.value);
                      if (!(value > 0)) return;
                      const next = { ...sync, rateRatio: value };
                      setSync(next);
                      syncRef.current = next;
                      playerRefB.current?.setRate(playbackRateB(next, rate));
                      syncBToA(playerRef.current?.getState().time ?? time);
                    }}
                  />
                </label>
                {!linked && (
                  <label className="field">
                    {t('compare.scrubB')}
                    <input
                      type="range"
                      min={0}
                      max={durationB || 0}
                      step={durationB > 0 ? 1 / fpsB : 0.01}
                      value={Math.min(timeB, durationB || 0)}
                      onChange={(e) => seekB(Number(e.target.value))}
                    />
                  </label>
                )}
                <p className="hint-text">
                  {t('compare.anchor', {
                    a: formatTimecode(sync.anchorA).slice(3),
                    b: formatTimecode(sync.anchorB).slice(3),
                  })}
                  {' - '}
                  {common
                    ? t('compare.commonRange', {
                        start: formatTimecode(common.start).slice(3),
                        end: formatTimecode(common.end).slice(3),
                      })
                    : t('compare.noOverlap')}
                </p>
                {sourceB.path && !proxyPathB && (
                  <button
                    type="button"
                    disabled={proxyBusyB}
                    onClick={() => void createProxyFor('B')}
                    title={t('proxy.createTitle')}
                  >
                    {proxyBusyB
                      ? t('proxy.progress', { percent: Math.round(proxyPercentB) })
                      : `${t('compare.paneB')}: ${t('proxy.create')}`}
                  </button>
                )}
              </div>
            )}
          </section>

          <section aria-label={t('tools.label')}>
            <h2>{t('tools.label')}</h2>
            <div className="tool-grid">
              {TOOLS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={tool === item.id ? 'active' : ''}
                  disabled={!activeSource}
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
              <select value={activeBundle.presetId} onChange={(e) => changePreset(e.target.value)}>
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
                  key={`w-${activePane}-${activeBundle.planeWidth}`}
                  defaultValue={activeBundle.planeWidth}
                  onBlur={(e) => applyPlaneSize(Number(e.target.value), activeBundle.planeHeight)}
                />
              </label>
              <label className="field">
                {t('calibration.height')}
                <input
                  type="number"
                  min="0.1"
                  step="0.01"
                  key={`h-${activePane}-${activeBundle.planeHeight}`}
                  defaultValue={activeBundle.planeHeight}
                  onBlur={(e) => applyPlaneSize(activeBundle.planeWidth, Number(e.target.value))}
                />
              </label>
            </div>
            <div className="group">
              <button
                type="button"
                className={calibrating ? 'active' : ''}
                disabled={!activeSource}
                onClick={() => setTool(calibrating ? 'select' : 'calibrate')}
              >
                {calibrating ? t('calibration.stop') : t('calibration.start')}
              </button>
              <button
                type="button"
                disabled={activeBundle.calibration.length === 0}
                onClick={() => {
                  pushHistory(activePane);
                  updateBundle(activePane, (bundle) => ({ ...bundle, calibration: [] }));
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
                : activeBundle.calibration.length >= 4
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
              <button type="button" disabled={!activeSource} onClick={createTrack}>
                {t('tracks.new')}
              </button>
              <button
                type="button"
                disabled={!selectedTrack || selectedTrack.samples.length === 0}
                onClick={() => {
                  if (!selectedTrack) return;
                  pushHistory(activePane);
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
                  if (last) seekActive(last.time);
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
                disabled={!activeSource || !selectedTrack}
                onClick={() => {
                  if (autoTracking) autoCancelRef.current = true;
                  else void runAutoTrack();
                }}
              >
                {autoTracking ? t('tracks.autoStop') : t('tracks.auto')}
              </button>
              <p className="hint-text">{t('tracks.keysHint')}</p>
            </div>
            {activeBundle.tracks.length === 0 ? (
              <p className="hint-text">{t('tracks.empty')}</p>
            ) : (
              <ul className="annotation-list track-list">
                {activeBundle.tracks.map((track) => {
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
                      className={track.id === activeBundle.selectedTrackId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        onClick={() => {
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            selectedTrackId: track.id,
                          }));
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
                          pushHistory(activePane);
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            tracks: bundle.tracks.filter((item) => item.id !== track.id),
                            selectedTrackId:
                              bundle.selectedTrackId === track.id
                                ? null
                                : bundle.selectedTrackId,
                          }));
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
                    time={activePane === 'A' ? time : timeB}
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
            {activeBundle.annotations.length === 0 ? (
              <p className="hint-text">{t('annotations.empty')}</p>
            ) : (
              <ul className="annotation-list">
                {[...activeBundle.annotations]
                  .sort((a, b) => a.time - b.time)
                  .map((annotation) => (
                    <li
                      key={annotation.id}
                      className={annotation.id === activeBundle.selectedId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        title={t('annotations.jumpTitle')}
                        onClick={() => {
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            selectedId: annotation.id,
                          }));
                          seekActive(annotation.time);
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
              <button type="button" disabled={activeBundle.annotations.length === 0} onClick={exportCsv}>
                {t('project.exportCsv')}
              </button>
              <button
                type="button"
                disabled={activeBundle.tracks.every((track) => track.samples.length === 0)}
                onClick={() => {
                  const base = (activeSource?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
                  downloadText(
                    `${base}-tracks.csv`,
                    tracksToCsv(activeBundle.tracks, homography, activeFps, smoothingWindow),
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
            {sourceB && duration > 0 && (
              <>
                <div
                  className="timeline-marker anchor-marker"
                  style={{ left: `${(Math.min(sync.anchorA, duration) / duration) * 100}%` }}
                  title={t('compare.anchor', {
                    a: formatTimecode(sync.anchorA).slice(3),
                    b: formatTimecode(sync.anchorB).slice(3),
                  })}
                />
                <div
                  className="timeline-marker b-marker"
                  style={{
                    left: `${(clampedTimeAForB(sync, timeB, duration) / duration) * 100}%`,
                  }}
                  title={t('compare.paneB')}
                />
              </>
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
