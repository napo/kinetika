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
import {
  PROXY_LONG_FILE_SEC,
  PROXY_QUICK_RANGE_SEC,
  detectPlatform,
  formatApproxDuration,
  formatFileSize,
  formatFps,
  proxyDecision,
} from './core/engine';
import {
  mergePresets,
  newPresetId,
  parsePresets,
  parsePresetsFile,
  removePreset,
  renamePreset,
  resolveLabelPattern,
  serializePresets,
  upsertPreset,
  type StylePreset,
} from './core/presets';
import {
  builtinCustomTools,
  isCustomToolVisibleAt,
  customToolsToCsv,
  measureCustomTool,
  newCustomToolId,
  parseCustomToolDefs,
  placedPoint,
  translatePlacedCustomTool,
  upsertCustomToolDef,
  type CustomToolDef,
  type PlacedCustomTool,
} from './core/customTools';
import { parseKva, type KvaImport } from './core/kva';
import { parseCsvTrack, parseSrt } from './core/importers';
import { dominantFrequency } from './core/signal';
import { CaptureView } from './ui/capture';
import {
  DEFAULT_LINE_WIDTH,
  DEFAULT_OPACITY,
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
  type Point,
} from './core/homography';
import {
  assessLineCalibration,
  assessPlaneCalibration,
  lineCalibrationScale,
  type CalibrationMode,
  type LineCalibration,
} from './core/calibration';
import {
  buildHumanSideViewSegments,
  centerOfMassAtTime,
  emptyTrackedSegment,
  segmentAtTime,
  segmentsToCsv,
  type TrackedSegment,
} from './core/segments';
import {
  PLANE_PRESETS,
  calibrationTargets,
  isInsidePlane,
  nextOrientation,
  orientedPlaneSpec,
  planePreset,
  remapPlanePoint,
  type PlaneOrientation,
} from './core/plane';
import {
  courtAnchors,
  hasCourtMarkings,
  type CourtAnchor,
} from './core/courts';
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
  exportVideoBegin,
  exportVideoCancel,
  exportVideoFinish,
  exportVideoWriteFrame,
  extractFrame,
  cancelProxy,
  makeProxy,
  onProxyProgress,
  probeVideo,
  scanFolder,
  type VideoProbe,
} from './platform/ffmpegEngine';
import {
  MAX_VIDEO_EXPORT_FRAMES,
  exportFrameAt,
  exportVideoSize,
  isInterlaced,
  planVideoExport,
} from './core/videoExport';
import {
  askExportDestination,
  askWebExportDestination,
  bytesToBase64,
  recordWebVideo,
  webVideoMimeType,
} from './platform/exportVideo';
import {
  assetUrlForPath,
  isTauri,
  looksLikeVideo,
  pickFolderNative,
  downloadVideoUrlToCache,
  pickVideoNative,
  sourceFromFile,
  sourceFromPath,
  sourceFromUrl,
} from './platform/openVideo';
import {
  formatUrlSize,
  probeVideoUrl,
  validateVideoUrl,
} from './core/openUrl';
import {
  filterFolderEntries,
  recentVideoKey,
  removeFavoriteFolder,
  removeRecent,
  upsertFavoriteFolder,
  upsertRecentProject,
  upsertRecentVideo,
  workspaceHasSession,
  type FavoriteFolder,
  type FolderVideoEntry,
  type RecentProject,
  type RecentVideo,
  type WorkspaceState,
} from './core/library';
import {
  dropAnalysisSnapshot,
  loadAnalysisSnapshot,
  loadFavoriteFolders,
  loadRecentProjects,
  loadRecentVideos,
  loadWorkspace,
  saveAnalysisSnapshot,
  saveFavoriteFolders,
  saveRecentProjects,
  saveRecentVideos,
  saveWorkspace,
} from './platform/libraryStore';
import { LibraryView } from './ui/library';
import { MeasureSection, PanelSubsection } from './ui/measureSection';
import { ResultsTable } from './ui/resultsTable';
import { TimeField } from './ui/timeField';
import { resultsRow } from './core/resultsTable';
import {
  SIDE_PANEL_DEFAULT_WIDTH,
  SIDE_PANEL_MAX_WIDTH,
  SIDE_PANEL_MIN_WIDTH,
  clampSidePanelWidth,
  parseSidePanelWidth,
  sidePanelOverlays,
} from './core/sidePanel';
import {
  calibrationSummary,
  chartsSummary,
  detectSummary,
  defaultMeasureSections,
  measureSummary,
  parseMeasureSections,
  revealResultsSection,
  toggleMeasureSection,
  trackSummary,
  type MeasureSectionId,
  type MeasureSectionState,
} from './core/measureSections';
import { UpdateBanner } from './ui/updateBanner';
import { checkForUpdate, type AvailableUpdate } from './platform/updater';
import { applyPwaUpdate, registerPwa } from './platform/pwa';
import { storageGet, storageSet } from './platform/storage';
import {
  fileAccessSupported,
  handleState,
  pickVideoFileAccess,
  rememberDroppedHandle,
  rememberHandle,
  reopenHandle,
  saveTextFileAccess,
} from './platform/fileAccess';
import {
  completeReopen,
  parentDirectory,
  reopenReason,
  startReopen,
  type ReopenReason,
  type ReopenSession,
} from './core/reopen';
import { formatBytes, type CachedVideoMeta } from './core/videoCache';
import {
  cachedVideoFor,
  deleteCachedVideo,
  listCachedVideos,
  openCachedVideo,
  storeCachedVideo,
} from './platform/videoCache';
import { Html5Player } from './player/html5Player';
import type { VideoMetadata, VideoPlayer, VideoSource } from './player/types';
import { useI18n, type TranslationKey } from './i18n';
import { AccessibilityMenu, LanguageMenu } from './ui/a11y';
import {
  A11Y_STORAGE_KEY,
  LEGACY_THEME_KEY,
  a11yAttributes,
  paletteFor,
  parseA11y,
  type A11ySettings,
} from './core/a11y';
import { AnnotationOverlay, MiniPlane } from './ui/overlay';
import { TOOL_DEFS, TOOL_SHORTCUTS, Toolbar } from './ui/toolbar';
import { AboutView } from './ui/about';
import { AngleAngleChart, MultiSeriesChart } from './ui/charts';
import {
  angleAnglePoints,
  angleAtTime,
  angleSeries,
  anglesToCsv,
  emptyTrackedAngle,
  type TrackedAngle,
} from './core/angles';
import {
  buildChartSeries,
  chartSeriesToCsv,
  seriesValueAt,
  type ChartMetric,
} from './core/charts';
import {
  classifyPlanePoint,
  effectiveVisibilityMode,
  emptyTrack,
  parseTrackVisibilityMode,
  visibleSamplesForMode,
  interpolateAt,
  isBallTrack,
  pinBallTracksFirst,
  nudgeLastSample,
  removeLastSample,
  trackKinematics,
  trackPathLength,
  tracksToCsv,
  upsertSample,
  type Track,
  type TrackVisibilityMode,
} from './core/tracks';
import {
  adaptiveAttempts,
  createTracker,
  DEFAULT_SEARCH_RADIUS,
  DEFAULT_TEMPLATE_SIZE,
  initialVelocity,
  interpolateGap,
  planSeedPasses,
  seedSelfSimilarity,
  stepTracker,
  type AutoTrackStopReason,
} from './core/tracker';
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
import { captureFrameColor, captureFrameRgba, captureThumbnail } from './platform/frameCapture';
import {
  CURATED_MODELS,
  DETECTION_INPUT_SIZES,
  PERSON_CLASS,
  SPORTS_BALL_CLASS,
  associateDetections,
  classifyDownloadError,
  detectionTracksToTracks,
  downloadFallbackAction,
  heuristicEvents,
  inferencePlan,
  shouldInfer,
  nonMaxSuppression,
  offsetTileDetections,
  sampleTimes,
  summarizeDetections,
  tileRects,
  type ClassDiagnostics,
  type FrameDetections,
} from './core/detection';
import {
  detectBallMotion,
  motionSegmentsToTracks,
  type MotionFrame,
} from './core/ballMotion';
import {
  cacheModel,
  clearCachedModel,
  createDetectionSession,
  downloadModel,
  loadCachedModel,
  type DetectionSession,
} from './platform/detectionRuntime';
import {
  adjacentKeyframeTime,
  boundKeyframes,
  newKeyframeId,
  sortKeyframes,
  upsertKeyframe,
  type Keyframe,
} from './core/keyframes';
import {
  CALIBRATION_MARGIN,
  DEFAULT_VIEW,
  calibrationView,
  clampView,
  contentSize,
  effectiveAspect,
  panBy,
  paneToVideo,
  paneToVideoClamped,
  rotateView,
  viewCssFilter,
  viewCssTransform,
  zoomAt,
  type ViewState,
} from './core/viewTransform';
import {
  CommandPalette,
  MODES,
  ObservationPanel,
  Rail,
  type Mode,
  type PaletteCommand,
} from './ui/shell';
import {
  MAX_SEQUENCE_FRAMES,
  buildSpreadsheetSheets,
  exportFilename,
  filenameTimecode,
  planSequence,
  summarizeTracks,
} from './core/exportPlan';
import { buildPdf } from './core/pdf';
import { layoutReport, type ReportKeyframe } from './core/report';
import { buildXlsx } from './core/xlsx';
import { buildZip } from './core/zip';
import {
  canvasToBytes,
  compositeSideBySide,
  downloadBytes,
  loadImage,
  renderAnnotatedFrame,
  renderContactSheet,
  undistortCanvas,
  type ImageFormat,
} from './platform/exportImage';
import {
  DEFAULT_LENS_DISTORTION,
  DEFAULT_SHORTCUTS,
  beatPhase,
  bpmFromHz,
  compositeSize,
  detectCircle,
  encodeGif,
  findOnsets,
  isBeatOnset,
  OPENPOSE_SEGMENTS,
  parseOpenPose,
  parseShortcuts,
  parseTrc,
  parseWorkspaces,
  remapShortcut,
  removeWorkspace,
  undistortPoint,
  upsertWorkspace,
  waveformPeaks,
  type ImageOverlay,
  type LensDistortion,
  type NamedWorkspace,
  type ShortcutAction,
  type ShortcutMap,
} from './core/parityFeatures';
import { captureFrameGray } from './platform/frameCapture';
import type { OverlayCustomTool, OverlayScene } from './ui/overlayDraw';
import {
  CustomToolEditor,
  CustomToolsPanel,
  KvaReport,
  PresetsPanel,
  ProxyBanner,
} from './ui/phase9b';


type Tool = 'select' | 'pan' | AnnotationType | 'eraser' | 'calibrate' | 'track' | 'custom';

const TOOLS = TOOL_DEFS;

/** Which tools each work mode offers (phase 6a shell). */
const MODE_TOOLS: Record<Mode, readonly Tool[]> = {
  observe: ['pan', 'select'],
  annotate: [
    'select', 'marker', 'line', 'arrow', 'cross', 'angle', 'ellipse',
    'rectangle', 'polygon', 'freehand', 'text', 'stopwatch', 'counter',
    'spotlight', 'grid', 'custom', 'eraser',
  ],
  measure: ['select', 'calibrate', 'track'],
  compare: ['select', 'pan'],
  export: ['select'],
  capture: ['select'],
};

/** Home mode of a tool, used when a tool is picked from the palette. */
const TOOL_MODE: Partial<Record<Tool, Mode>> = {
  pan: 'observe',
  marker: 'annotate',
  line: 'annotate',
  arrow: 'annotate',
  cross: 'annotate',
  angle: 'annotate',
  ellipse: 'annotate',
  rectangle: 'annotate',
  polygon: 'annotate',
  freehand: 'annotate',
  text: 'annotate',
  stopwatch: 'annotate',
  counter: 'annotate',
  spotlight: 'annotate',
  grid: 'annotate',
  custom: 'annotate',
  eraser: 'annotate',
  calibrate: 'measure',
  track: 'measure',
};

const AUTOSAVE_KEY = 'kinetika-project-autosave-v1';
const PRESETS_KEY = 'kinetika-style-presets-v1';
const CUSTOM_TOOLS_KEY = 'kinetika-custom-tools-v1';

/** Bounded local persistence for presets / custom tool definitions. */
function loadLocalList<T>(key: string, parse: (value: unknown) => T[]): T[] {
  try {
    const raw = storageGet(key);
    return raw ? parse(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function saveLocalList(key: string, value: unknown) {
  try {
    storageSet(key, JSON.stringify(value));
  } catch {
    // Storage unavailable/full: presets simply do not persist.
  }
}
const DURATION_OPTIONS = ['1', '3', '5', '10', 'always'] as const;

type PaneId = 'A' | 'B';

/** Per-pane analysis data: annotations, tracks, calibration (phase 5). */
interface PaneBundle {
  annotations: Annotation[];
  tracks: Track[];
  /** Tracked joint angles over this pane's tracks (phase 8a). */
  angles: TrackedAngle[];
  /** Stick-figure segments over this pane's tracks (phase 8b). */
  segments: TrackedSegment[];
  /** Placed custom tools (phase 9b). */
  customTools: PlacedCustomTool[];
  calibration: CalibrationPoint[];
  /** Which calibration drives measurements (phase 8b). */
  calibrationMode: CalibrationMode;
  /** Line (1D) calibration data, kept across mode switches. */
  lineCalibration: LineCalibration | null;
  presetId: string;
  /** Canonical plane size; orientation rotates it in the image. */
  planeWidth: number;
  planeHeight: number;
  planeOrientation: PlaneOrientation;
  selectedId: string | null;
  selectedTrackId: string | null;
  selectedAngleId: string | null;
  selectedSegmentId: string | null;
  selectedCustomToolId: string | null;
  lens: LensDistortion | null;
  imageOverlays: ImageOverlay[];
  cameraMotion: { enabled: boolean; trackId: string | null } | null;
}

const EMPTY_BUNDLE: PaneBundle = {
  annotations: [],
  tracks: [],
  angles: [],
  segments: [],
  customTools: [],
  calibration: [],
  calibrationMode: 'none',
  lineCalibration: null,
  presetId: 'volleyball',
  planeWidth: 18,
  planeHeight: 9,
  planeOrientation: 0,
  selectedId: null,
  selectedTrackId: null,
  selectedAngleId: null,
  selectedSegmentId: null,
  selectedCustomToolId: null,
  lens: null,
  imageOverlays: [],
  cameraMotion: null,
};

interface Snapshot extends PaneBundle {
  pane: PaneId;
  /** Keyframes ride along in pane A snapshots (phase 6b). */
  keyframes?: Keyframe[];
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
  // Interval restored from project/session must survive the video
  // (re)load that follows it: loadSource would otherwise reset it
  // (maintainer 2026-12-21: chosen A-B lost on restart/rerun).
  const pendingIntervalRef = useRef<{ loop: LoopSegment; loopOn: boolean } | null>(null);
  const [perfMode, setPerfMode] = useState<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Completion feedback (maintainer 2026-12-21): autotracking must
  // visibly finish — banner with summary, progress 100%, optional
  // sound (off by default), aria-live announcement.
  const [trackingDone, setTrackingDone] = useState<string | null>(null);
  // Per-frame match scores of the last manual run, shown in Results
  // when nothing was measured so the failure is diagnosable.
  const [trackRunLog, setTrackRunLog] = useState<{
    time: number; score: number; secondScore: number;
    confidence: number; status: string;
  }[]>([]);
  const [trackingSound, setTrackingSound] = useState<boolean>(() => {
    try { return localStorage.getItem('kinetika-tracking-sound') === '1'; } catch { return false; }
  });
  const finishTracking = useCallback((summary: string) => {
    setTrackingDone(summary);
    setNotice(summary);
    if (trackingSound) {
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        osc.connect(gain).connect(ctx.destination);
        osc.start(); osc.stop(ctx.currentTime + 0.4);
      } catch { /* sound is optional */ }
    }
  }, [trackingSound]);
  // Packaging step: signed desktop update + web PWA update prompt.
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdate | null>(null);
  const [pwaUpdateReady, setPwaUpdateReady] = useState(false);
  // Accessibility preferences (volleyreportxls pattern): persisted
  // choices applied as data attributes; system media queries are the
  // defaults, the legacy theme key migrates into the same settings.
  const [a11y, setA11y] = useState<A11ySettings>(() => {
    const media = {
      prefersContrast:
        typeof matchMedia !== 'undefined' &&
        matchMedia('(prefers-contrast: more)').matches,
      prefersReducedMotion:
        typeof matchMedia !== 'undefined' &&
        matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
    try {
      return parseA11y(
        localStorage.getItem(A11Y_STORAGE_KEY),
        media,
        localStorage.getItem(LEGACY_THEME_KEY),
      );
    } catch {
      return parseA11y(null, media);
    }
  });
  const [a11yOpenSignal, setA11yOpenSignal] = useState(0);
  useEffect(() => {
    for (const [name, value] of Object.entries(a11yAttributes(a11y))) {
      document.documentElement.setAttribute(name, value);
    }
    try {
      localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(a11y));
    } catch {
      // Best-effort.
    }
  }, [a11y]);
  const patchA11y = useCallback((patch: Partial<A11ySettings>) => {
    setA11y((current) => ({ ...current, ...patch }));
  }, []);
  // Colorblind-safe defaults for new annotations/tracks/angles.
  const activePalette = paletteFor(a11y.colorblind);
  const [guidanceDismissed, setGuidanceDismissed] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('kinetika-guidance-dismissed');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string')
        : [];
    } catch {
      return [];
    }
  });
  const dismissGuidance = useCallback((id: string) => {
    setGuidanceDismissed((prev) => {
      const next = [...new Set([...prev, id])];
      try {
        localStorage.setItem('kinetika-guidance-dismissed', JSON.stringify(next));
      } catch {
        // Best-effort.
      }
      return next;
    });
  }, []);
  const [probe, setProbe] = useState<VideoProbe | null>(null);
  const [proxyPath, setProxyPath] = useState<string | null>(null);
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyPercent, setProxyPercent] = useState(0);
  // Phase 9b proxy transparency: playback failure, quick range, timing.
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [proxyRange, setProxyRange] = useState<number | null>(null);
  const [proxyStartedAt, setProxyStartedAt] = useState<number | null>(null);
  const [proxyEncodeSec, setProxyEncodeSec] = useState(0);
  const [proxyNow, setProxyNow] = useState(0);
  const [frameOverlay, setFrameOverlay] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  // Phase 7b: deinterlace per pane (desktop engine; saved in project).
  const [deinterlaceA, setDeinterlaceA] = useState(false);
  const [proxyDeinterlaceA, setProxyDeinterlaceA] = useState(false);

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
  const [playbackFailedB, setPlaybackFailedB] = useState(false);
  const [proxyRangeB, setProxyRangeB] = useState<number | null>(null);
  const [proxyStartedAtB, setProxyStartedAtB] = useState<number | null>(null);
  const [proxyEncodeSecB, setProxyEncodeSecB] = useState(0);
  const [frameOverlayB, setFrameOverlayB] = useState<string | null>(null);
  const [deinterlaceB, setDeinterlaceB] = useState(false);
  const [proxyDeinterlaceB, setProxyDeinterlaceB] = useState(false);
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
  const proxyRangeRef = useRef<number | null>(null);
  // Paths already retried through asset: after a streaming failure.
  const assetFallbackRef = useRef<Set<string>>(new Set());
  const proxyRangeBRef = useRef<number | null>(null);
  const probeBRef = useRef<VideoProbe | null>(null);
  const loadTokenBRef = useRef(0);
  const pendingSeekBRef = useRef<number | null>(null);
  syncRef.current = sync;
  linkedRef.current = linked;
  sourceBRef.current = sourceB;
  proxyPathBRef.current = proxyPathB;
  proxyRangeRef.current = proxyRange;
  proxyRangeBRef.current = proxyRangeB;

  // Phase 3 state.
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState<string>('#f5a623');
  // Phase 6b: style defaults for new annotations, key images (pane A).
  const [lineWidth, setLineWidth] = useState<number>(DEFAULT_LINE_WIDTH);
  const [opacity, setOpacity] = useState<number>(DEFAULT_OPACITY);
  const [keyframes, setKeyframes] = useState<Keyframe[]>([]);
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(null);
  const styleHistoryRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const [durationOption, setDurationOption] = useState<string>('3');
  const [textInput, setTextInput] = useState('');
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [calibration, setCalibration] = useState<CalibrationPoint[]>([]);
  const [presetId, setPresetId] = useState('volleyball');
  const [planeWidth, setPlaneWidth] = useState(18);
  const [planeHeight, setPlaneHeight] = useState(9);
  const [planeOrientation, setPlaneOrientation] =
    useState<PlaneOrientation>(0);
  const [showGrid, setShowGrid] = useState(true);
  // Regulation court/field internal markings (courts.ts).
  const [showMarkings, setShowMarkings] = useState(true);
  const [markingOpacity, setMarkingOpacity] = useState(0.9);
  /** Anchor waiting for its image click in calibrate mode. */
  const [selectedCalibration, setSelectedCalibration] = useState<{
    pane: PaneId;
    index: number;
  } | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<{
    pane: PaneId;
    anchor: CourtAnchor;
  } | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  // Phase 4 state.
  const [tracks, setTracks] = useState<Track[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  // Phase 8a: tracked angles (pane A state; B rides in paneB) + charts.
  const [angles, setAngles] = useState<TrackedAngle[]>([]);
  const [selectedAngleId, setSelectedAngleId] = useState<string | null>(null);
  // Phase 8b: segments + calibration mode/line (pane A; B in paneB).
  const [segments, setSegments] = useState<TrackedSegment[]>([]);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  // Phase 9b: placed custom tools (pane A; B in paneB), presets, KVA.
  const [customTools, setCustomTools] = useState<PlacedCustomTool[]>([]);
  const [lensA, setLensA] = useState<LensDistortion | null>(null);
  const [imageOverlaysA, setImageOverlaysA] = useState<ImageOverlay[]>([]);
  const [cameraMotionA, setCameraMotionA] = useState<{ enabled: boolean; trackId: string | null } | null>(null);
  const [selectedCustomToolId, setSelectedCustomToolId] = useState<string | null>(null);
  const [presets, setPresets] = useState<StylePreset[]>(() =>
    loadLocalList(PRESETS_KEY, parsePresets),
  );
  const [labelPattern, setLabelPattern] = useState('');
  const labelCounterRef = useRef(1);
  const [customDefs, setCustomDefs] = useState<CustomToolDef[]>(() => [
    ...builtinCustomTools({
      goniometer: t('customTools.builtinGoniometer'),
      sideView: t('customTools.builtinSideView'),
      archery: t('customTools.builtinArchery'),
      points: Object.fromEntries(
        ['a', 'v', 'b', 'shoulder', 'hip', 'knee', 'ankle', 'toe', 'bow',
         'bowShoulder', 'chin', 'elbow'].map((id) => [
          id,
          t(`customTools.point.${id}` as TranslationKey),
        ]),
      ),
    }),
    ...loadLocalList(CUSTOM_TOOLS_KEY, parseCustomToolDefs),
  ]);
  const [activeCustomDefId, setActiveCustomDefId] = useState<string | null>(
    () => builtinCustomTools()[0]?.id ?? null,
  );
  const [customDraftPoints, setCustomDraftPoints] = useState<Point[]>([]);
  const [customEditor, setCustomEditor] = useState<{
    initial: CustomToolDef | null;
  } | null>(null);
  const [kvaReport, setKvaReport] = useState<{
    result: KvaImport;
    fileName: string;
  } | null>(null);
  const kvaInputRef = useRef<HTMLInputElement>(null);
  const [calibrationMode, setCalibrationMode] = useState<CalibrationMode>('none');
  const [lineCalibration, setLineCalibration] = useState<LineCalibration | null>(null);
  const [chartSelection, setChartSelection] = useState<string[] | null>(null);
  const [chartHoverTime, setChartHoverTime] = useState<number | null>(null);
  const [chartZoomLoop, setChartZoomLoop] = useState(false);
  const [angleAngleX, setAngleAngleX] = useState<string | null>(null);
  const [angleAngleY, setAngleAngleY] = useState<string | null>(null);
  const [trackStep, setTrackStep] = useState(1);
  const [smoothingWindow, setSmoothingWindow] = useState(5);
  const [trailSeconds, setTrailSeconds] = useState(0);
  const [speedColor, setSpeedColor] = useState(false);
  // Live data overlay toggles, persisted across relaunches.
  const [dataOverlay, setDataOverlay] = useState<{ arrows: boolean; labels: boolean; boxes: boolean; hud: boolean }>(() => {
    try {
      const raw = localStorage.getItem('kinetika-data-overlay-v1');
      if (raw) return { arrows: true, labels: true, boxes: true, hud: true, ...JSON.parse(raw) };
    } catch { /* defaults */ }
    return { arrows: true, labels: true, boxes: true, hud: true };
  });
  useEffect(() => {
    try { localStorage.setItem('kinetika-data-overlay-v1', JSON.stringify(dataOverlay)); } catch { /* best effort */ }
  }, [dataOverlay]);
  const [templateSize, setTemplateSize] = useState(DEFAULT_TEMPLATE_SIZE);
  const [matchThreshold, setMatchThreshold] = useState(0.5);
  const [searchRadius, setSearchRadius] = useState(DEFAULT_SEARCH_RADIUS);
  const [gravityFlight, setGravityFlight] = useState(false);
  const [autoTracking, setAutoTracking] = useState(false);
  const autoCancelRef = useRef(false);
  // Synchronous run guard: seed capture can take a while on desktop,
  // and a second click during that wait must not start a competing
  // loop (which the user then cancels, seeing an instant "cancelled").
  const autoRunRef = useRef(false);
  const [trackDiagnostics, setTrackDiagnostics] = useState<{
    frame: number;
    similarity: number;
    confidence: number;
    radius: number;
    searchX: number;
    searchY: number;
    status: string;
  } | null>(null);
  const [showTrackDiagnostics, setShowTrackDiagnostics] = useState(true);
  // Automatic detection (YOLO/ONNX): model session is lazy; the model
  // is downloaded only on explicit click and cached locally.
  const [detectModelName, setDetectModelName] = useState<string | null>(null);
  const [detectModelChecking, setDetectModelChecking] = useState(true);
  const [detectProvider, setDetectProvider] = useState<string | null>(null);
  const [detectBusy, setDetectBusy] = useState(false);
  const [detectDownloadPct, setDetectDownloadPct] = useState<number | null>(null);
  const [detectDownloadFallback, setDetectDownloadFallback] = useState(false);
  const [detectProgress, setDetectProgress] = useState<{ done: number; total: number; ms: number } | null>(null);
  const [detectThreshold, setDetectThreshold] = useState(0.25);
  const [detectSampleFps, setDetectSampleFps] = useState(15);
  const [detectInputSize, setDetectInputSize] = useState(960); // small ball default; 640 faster
  // Player tracks are opt-in (maintainer 2026-12-21: why forced
  // player tracking?): person boxes still exclude bodies from
  // the ball search internally, but create no tracks by default.
  const [detectPeople, setDetectPeople] = useState(false);
  const [detectBall, setDetectBall] = useState(true);
  const [detectLoopOnly, setDetectLoopOnly] = useState(true);
  const [detectTiling, setDetectTiling] = useState(false);
  const [detectMinSamples, setDetectMinSamples] = useState(3);
  const [detectDiagnostics, setDetectDiagnostics] = useState<{
    classes: ClassDiagnostics[]; frames: number;
  } | null>(null);
  // Dedicated motion ball detector: classic CV + parabolic flight,
  // for balls the COCO model cannot see at all. No model needed.
  const [detectMethod, setDetectMethod] = useState<'yolo' | 'motion' | 'both'>('both');
  // Pipeline step 3 has exactly two modes (maintainer 2026-12-21):
  // select an object by clicking it, or automatic ball/players.
  const [trackMode, setTrackMode] = useState<'select' | 'auto'>('auto');
  const [detectSensitivity, setDetectSensitivity] = useState(0.5);
  const [detectMinBallPx, setDetectMinBallPx] = useState(6);
  const [detectMaxBallPx, setDetectMaxBallPx] = useState(42);
  const [motionDiagnostics, setMotionDiagnostics] = useState<{
    candidates: number; frames: number; segments: number; inliers: number;
    nearMiss: import('./core/ballMotion').BallNearMiss | null;
    rejectedSegments: import('./core/ballMotion').BallRejectedSegment[];
  } | null>(null);
  // Ball flights must never get lost among person trajectories
  // (maintainer, 2026-12-21: 22 tracks, ball not identifiable):
  // ball-only view hides every non-ball track on stage and in the
  // list; flash highlights one flight on demand from diagnostics.
  const [ballOnlyView, setBallOnlyView] = useState(false);
  // Global track visibility (maintainer, 2026-12-23): previous tracks
  // in full, only inside the A-B interval, only near the playhead, or
  // hidden; per-track overrides live on the track itself.
  const [globalTrackVisibility, setGlobalTrackVisibility] =
    useState<TrackVisibilityMode>(() => {
      try {
        return parseTrackVisibilityMode(
          localStorage.getItem('kinetika-track-visibility'),
        ) ?? 'always';
      } catch {
        return 'always';
      }
    });
  const changeGlobalTrackVisibility = (mode: TrackVisibilityMode) => {
    setGlobalTrackVisibility(mode);
    try {
      localStorage.setItem('kinetika-track-visibility', mode);
    } catch { /* best effort */ }
  };
  const [flashTrackId, setFlashTrackId] = useState<string | null>(null);
  useEffect(() => {
    if (!flashTrackId) return;
    const timer = window.setTimeout(() => setFlashTrackId(null), 2400);
    return () => window.clearTimeout(timer);
  }, [flashTrackId]);
  const detectSessionRef = useRef<DetectionSession | null>(null);
  const frameCacheRef = useRef(new Map<string, { width: number; height: number; data: Uint8ClampedArray }>());
  const [detectTiming, setDetectTiming] = useState<{ captureMs: number; inferenceMs: number; motionMs: number; totalMs: number; inferences: number; frames: number } | null>(null);
  const detectCancelRef = useRef(false);
  const detectModelInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    // Startup model status: a cached model must be visible without
    // any download/reload at every relaunch.
    void loadCachedModel()
      .then((cached) => {
        if (cached) setDetectModelName(cached.name);
      })
      .finally(() => setDetectModelChecking(false));
  }, []);
  const [undoStack, setUndoStack] = useState<Snapshot[]>([]);
  const [redoStack, setRedoStack] = useState<Snapshot[]>([]);

  // Phase 6a shell + observation state. View state is per pane and
  // deliberately not part of the project file (backward compatible).
  const [mode, setMode] = useState<Mode>('observe');
  const [focusMode, setFocusMode] = useState(false);
  // Resizable right column: wider than default overlays the video
  // (stage keeps its size); width persists, double-click resets.
  const [sidePanelWidth, setSidePanelWidth] = useState<number>(() => {
    try {
      return parseSidePanelWidth(
        localStorage.getItem('kinetika-sidepanel-width-v1'),
        window.innerWidth,
      );
    } catch {
      return SIDE_PANEL_DEFAULT_WIDTH;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('kinetika-sidepanel-width-v1', String(sidePanelWidth));
    } catch { /* best effort */ }
  }, [sidePanelWidth]);
  const sidePanelDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  // Phase 7a export state.
  const [exportFormat, setExportFormat] = useState<ImageFormat>('png');
  const [sequenceFpsCap, setSequenceFpsCap] = useState<string>('5');
  const [exportProgress, setExportProgress] = useState<{ done: number; total: number } | null>(null);
  const [exportDestination, setExportDestination] = useState<string | null>(null);
  const lastCaptureErrorRef = useRef<string>('');
  const exportCancelRef = useRef(false);
  // Phase 7b annotated video export options.
  const [videoRange, setVideoRange] = useState<'loop' | 'full' | 'slideshow'>('loop');
  const [videoSpeed, setVideoSpeed] = useState<string>('1');
  const [videoPauseKeyframes, setVideoPauseKeyframes] = useState(true);
  const [videoMaxHeight, setVideoMaxHeight] = useState<string>('1080');
  const [videoAudio, setVideoAudio] = useState(true);
  // Parity completion state.
  const [metronome, setMetronome] = useState({ enabled: false, bpm: 120, sound: false });
  const [aspectOverride, setAspectOverride] = useState<string>('native');
  const [workspaces, setWorkspaces] = useState<NamedWorkspace[]>(() => {
    try {
      const raw = storageGet('kinetika-workspaces-v1');
      return raw ? parseWorkspaces(JSON.parse(raw)) : [];
    } catch { return []; }
  });
  const [workspaceName, setWorkspaceName] = useState('');
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => {
    try {
      const raw = storageGet('kinetika-shortcuts-v1');
      return raw ? parseShortcuts(JSON.parse(raw)) : { ...DEFAULT_SHORTCUTS };
    } catch { return { ...DEFAULT_SHORTCUTS }; }
  });
  const [waveform, setWaveform] = useState<{ peaks: number[]; onsets: number[]; name: string } | null>(null);
  const overlayImageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [, setOverlayTick] = useState(0);
  const [viewA, setViewA] = useState<ViewState>(DEFAULT_VIEW);
  const [viewB, setViewB] = useState<ViewState>(DEFAULT_VIEW);
  const viewRef = useRef<Record<PaneId, ViewState>>({ A: DEFAULT_VIEW, B: DEFAULT_VIEW });
  viewRef.current = { A: viewA, B: viewB };
  const panDragRef = useRef<{ pane: PaneId; lastX: number; lastY: number } | null>(null);

  // Phase 9a library/workspace state. The library is the home view:
  // shown on launch and reachable anytime from rail/topbar/palette.
  const [libraryOpen, setLibraryOpen] = useState(true);
  // Open-by-URL dialog (remote http(s) videos).
  const [openUrlOpen, setOpenUrlOpen] = useState(false);
  const [openUrlValue, setOpenUrlValue] = useState('');
  const [openUrlBusy, setOpenUrlBusy] = useState(false);
  const [openUrlError, setOpenUrlError] = useState<string | null>(null);
  const [openUrlStreamAnyway, setOpenUrlStreamAnyway] = useState(false);
  const [openUrlDownload, setOpenUrlDownload] = useState(false);
  const [openUrlProgress, setOpenUrlProgress] = useState<number | null>(null);
  /** Recent videos whose file was not found on the last open attempt. */
  const [missingVideoKeys, setMissingVideoKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );
  /**
   * Guided reopen: analysis already loaded, video file still needed
   * (web without a handle). The banner asks for the file by name
   * instead of a bare dialog surprising the user.
   */
  const [pendingReopen, setPendingReopen] = useState<ReopenSession | null>(null);
  const [pendingReopenReason, setPendingReopenReason] =
    useState<ReopenReason>('no-location');
  const [pendingFolderHint, setPendingFolderHint] = useState<string | null>(null);
  const [cachedVideos, setCachedVideos] = useState<CachedVideoMeta[]>(() =>
    listCachedVideos(),
  );
  /** Opt-in browser-private copy offer after a web file pick. */
  const [cacheOffer, setCacheOffer] = useState<{ key: string; file: File } | null>(null);
  const pendingVerifyRef = useRef<{ session: ReopenSession; pickedName: string } | null>(null);
  const applyProjectRef = useRef<((project: ProjectFile) => void) | null>(null);
  /**
   * Measure workflow sections: the user's explicit open/closed choice
   * persists; until they choose, contextual defaults apply.
   */
  const [measureSectionChoice, setMeasureSectionChoice] =
    useState<MeasureSectionState | null>(() => {
      try {
        const raw = storageGet('kinetika-measure-sections-v1');
        return raw ? parseMeasureSections(JSON.parse(raw)) : null;
      } catch {
        return null;
      }
    });
  /** Detection control subsections (Method/Parameters), persisted.
   * Results live in their own workflow section after Detect. */
  const [detectGroups, setDetectGroups] = useState<{ method: boolean; params: boolean }>(() => {
    try {
      const raw = storageGet('kinetika-detect-groups-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return {
          method: parsed.method !== false,
          params: parsed.params === true,
        };
      }
    } catch { /* fall through to defaults */ }
    return { method: true, params: false };
  });
  const toggleDetectGroup = (id: 'method' | 'params') => {
    const next = { ...detectGroups, [id]: !detectGroups[id] };
    setDetectGroups(next);
    try { storageSet('kinetika-detect-groups-v1', JSON.stringify(next)); } catch { /* not persisted */ }
  };
  /**
   * Measure subsections that used to float as loose boxes above the
   * workflow (maintainer 2026-12-21: incoherent, not button-like):
   * data import now lives inside Track, lens/camera corrections
   * inside Calibrate. Persisted, closed by default.
   */
  const [measureSubGroups, setMeasureSubGroups] = useState<{ importData: boolean; corrections: boolean; trackAdvanced: boolean; trackConfig: boolean }>(() => {
    try {
      const raw = storageGet('kinetika-measure-subgroups-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return { importData: parsed.importData === true, corrections: parsed.corrections === true, trackAdvanced: parsed.trackAdvanced === true, trackConfig: parsed.trackConfig === true };
      }
    } catch { /* fall through to defaults */ }
    return { importData: false, corrections: false, trackAdvanced: false, trackConfig: false };
  });
  const toggleMeasureSubGroup = (id: 'importData' | 'corrections' | 'trackAdvanced' | 'trackConfig') => {
    const next = { ...measureSubGroups, [id]: !measureSubGroups[id] };
    setMeasureSubGroups(next);
    try { storageSet('kinetika-measure-subgroups-v1', JSON.stringify(next)); } catch { /* not persisted */ }
  };
  const [recentVideos, setRecentVideos] = useState<RecentVideo[]>(() => loadRecentVideos());
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() =>
    loadRecentProjects(),
  );
  const [favoriteFolders, setFavoriteFolders] = useState<FavoriteFolder[]>(() =>
    loadFavoriteFolders(),
  );
  const [folderEntries, setFolderEntries] = useState<
    Record<string, FolderVideoEntry[]>
  >({});
  const [folderTruncated, setFolderTruncated] = useState<Record<string, boolean>>({});
  const [folderErrors, setFolderErrors] = useState<Record<string, boolean>>({});
  const [folderThumbnails, setFolderThumbnails] = useState<Record<string, string>>({});
  const folderThumbQueueRef = useRef<Set<string>>(new Set());
  const [webFolder, setWebFolder] = useState<{
    name: string;
    entries: FolderVideoEntry[];
  } | null>(null);
  const webFolderFilesRef = useRef<Map<string, File>>(new Map());
  const folderInputRef = useRef<HTMLInputElement>(null);
  // Saved session offered in the library until reopened or dismissed.
  const [savedSession, setSavedSession] = useState<WorkspaceState | null>(() => {
    const workspace = loadWorkspace();
    return workspaceHasSession(workspace) ? workspace : null;
  });
  const sessionDismissedRef = useRef(false);
  const recentVideosRef = useRef(recentVideos);
  recentVideosRef.current = recentVideos;

  const updateView = useCallback(
    (pane: PaneId, update: (view: ViewState) => ViewState) => {
      if (pane === 'A') setViewA((prev) => clampView(update(prev)));
      else setViewB((prev) => clampView(update(prev)));
    },
    [],
  );

  /** Switch work mode, keeping the tool when the mode offers it. */
  const switchMode = useCallback(
    (next: Mode) => {
      setMode(next);
      setDraftPoints([]);
      setTool((current) =>
        MODE_TOOLS[next].includes(current) ? current : (MODE_TOOLS[next][0] as Tool),
      );
    },
    [],
  );

  /** Pick a tool, jumping to its home mode when it has one. */
  const selectTool = useCallback((next: Tool) => {
    setTool(next);
    setDraftPoints([]);
    const home = TOOL_MODE[next];
    if (home) setMode(home);
  }, []);

  const loadTokenRef = useRef(0);
  const overlayTokenRef = useRef(0);
  const overlayTimerRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const probeRef = useRef<VideoProbe | null>(null);
  const sourceRef = useRef<VideoSource | null>(null);
  const proxyPathRef = useRef<string | null>(null);
  const perfModeRef = useRef<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
  const deinterlaceRef = useRef<Record<PaneId, boolean>>({ A: false, B: false });
  deinterlaceRef.current = { A: deinterlaceA, B: deinterlaceB };
  const dragRef = useRef<
    | { kind: 'annotation'; id: string; last: Point; pane: PaneId }
    | { kind: 'point'; id: string; index: number; pane: PaneId }
    | { kind: 'calibration'; index: number; pane: PaneId }
    | { kind: 'lineCalibration'; endpoint: 'a' | 'b'; pane: PaneId }
    | { kind: 'freehand'; pane: PaneId }
    | { kind: 'shape'; tool: 'ellipse' | 'rectangle' | 'spotlight' | 'grid'; start: Point; pane: PaneId }
    | { kind: 'customTool'; id: string; last: Point; pane: PaneId }
    | { kind: 'customPoint'; id: string; index: number; pane: PaneId }
    | null
  >(null);
  const bundleARef = useRef<PaneBundle>(EMPTY_BUNDLE);
  sourceRef.current = source;
  proxyPathRef.current = proxyPath;
  perfModeRef.current = perfMode;

  bundleARef.current = {
    annotations, tracks, angles, segments, customTools, calibration,
    calibrationMode, lineCalibration, presetId, planeWidth, planeHeight, planeOrientation,
    selectedId, selectedTrackId, selectedAngleId, selectedSegmentId,
    selectedCustomToolId, lens: lensA, imageOverlays: imageOverlaysA,
    cameraMotion: cameraMotionA,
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
    annotations, tracks, angles, segments, customTools, calibration,
    calibrationMode, lineCalibration, presetId, planeWidth, planeHeight, planeOrientation,
    selectedId, selectedTrackId, selectedAngleId, selectedSegmentId,
    selectedCustomToolId, lens: lensA, imageOverlays: imageOverlaysA,
    cameraMotion: cameraMotionA,
  };
  const bundleOf = useCallback(
    (pane: PaneId): PaneBundle => (pane === 'A' ? bundleA : paneB),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [annotations, tracks, angles, segments, customTools, calibration, calibrationMode, lineCalibration, presetId, planeWidth, planeHeight, planeOrientation, selectedId, selectedTrackId, selectedAngleId, selectedSegmentId, selectedCustomToolId, lensA, imageOverlaysA, cameraMotionA, paneB],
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
      setAngles(next.angles ?? []);
      setSegments(next.segments ?? []);
      setCustomTools(next.customTools ?? []);
      setCalibration(next.calibration);
      setCalibrationMode(next.calibrationMode ?? 'none');
      setLineCalibration(next.lineCalibration ?? null);
      setPresetId(next.presetId);
      setPlaneWidth(next.planeWidth);
      setPlaneHeight(next.planeHeight);
      setPlaneOrientation(next.planeOrientation ?? 0);
      setSelectedId(next.selectedId);
      setSelectedTrackId(next.selectedTrackId);
      setSelectedAngleId(next.selectedAngleId ?? null);
      setSelectedSegmentId(next.selectedSegmentId ?? null);
      setSelectedCustomToolId(next.selectedCustomToolId ?? null);
      setLensA(next.lens ?? null);
      setImageOverlaysA(next.imageOverlays ?? []);
      setCameraMotionA(next.cameraMotion ?? null);
    },
    [],
  );
  const activeBundle = activePane === 'A' ? bundleA : paneB;

  /**
   * Camera-motion compensation offset at a time: displacement of the
   * chosen background reference track from its first sample. Overlay
   * annotations/trajectories shift by the negative offset so they
   * stay glued to the scene; video pixels are not warped.
   */
  const motionOffsetFor = useCallback(
    (bundle: PaneBundle, atTime: number): Point => {
      const motion = bundle.cameraMotion;
      if (!motion?.enabled || !motion.trackId) return { x: 0, y: 0 };
      const track = bundle.tracks.find((item) => item.id === motion.trackId);
      if (!track || track.samples.length === 0) return { x: 0, y: 0 };
      const first = track.samples[0] as { point: Point };
      const current = interpolateAt(track.samples, atTime) ?? first.point;
      return { x: current.x - first.point.x, y: current.y - first.point.y };
    },
    [],
  );
  const shiftPoint = (point: Point, offset: Point): Point => ({
    x: point.x - offset.x,
    y: point.y - offset.y,
  });
  /** Image overlays resolved to drawable images for a scene. */
  const resolvedOverlaysFor = useCallback(
    (bundle: PaneBundle, atTime: number, frameWidth = 1280) =>
      (bundle.imageOverlays ?? [])
        .filter(
          (overlay) =>
            atTime >= overlay.time &&
            (!Number.isFinite(overlay.endTime) || atTime <= overlay.endTime),
        )
        .map((overlay) => {
          let image = overlayImageCacheRef.current.get(overlay.id) ?? null;
          if (!image) {
            const element = new Image();
            element.onload = () => setOverlayTick((tick) => tick + 1);
            element.src = overlay.dataUrl;
            overlayImageCacheRef.current.set(overlay.id, element);
            image = element;
          }
          const width = (overlay.width * overlay.scale) / Math.max(2, frameWidth);
          const aspect =
            overlay.width > 0 && overlay.height > 0
              ? overlay.height / overlay.width
              : 1;
          return {
            image: image.complete && image.naturalWidth > 0 ? image : null,
            x: overlay.x,
            y: overlay.y,
            width,
            height: width * aspect,
            opacity: overlay.opacity,
          };
        }),
    [],
  );
  const metronomeScene = useCallback(
    (atTime: number) =>
      metronome.enabled
        ? {
            bpm: metronome.bpm,
            phase: beatPhase(atTime, metronome.bpm, range?.start ?? 0),
            label: `${metronome.bpm} BPM`,
          }
        : null,
    [metronome, range],
  );
  const measureSections =
    measureSectionChoice ??
    defaultMeasureSections({
      hasVideo: Boolean(activePane === 'A' ? source : sourceB),
      calibrated:
        activeBundle.calibrationMode === 'plane'
          ? activeBundle.calibration.length >= 4
          : activeBundle.calibrationMode === 'line' &&
            Boolean(activeBundle.lineCalibration),
      trackCount: activeBundle.tracks.length,
      angleCount: activeBundle.angles.length,
      segmentCount: activeBundle.segments.length,
      customToolCount: activeBundle.customTools.length,
    });
  const toggleMeasureStep = (id: MeasureSectionId) => {
    const next = toggleMeasureSection(measureSections, id);
    setMeasureSectionChoice(next);
    try {
      storageSet('kinetika-measure-sections-v1', JSON.stringify(next));
    } catch {
      // Storage unavailable: the choice simply does not persist.
    }
  };
  /** After any tracking run, Results is the next step: open it. */
  const openResultsSection = useCallback(() => {
    setMeasureSectionChoice((prev) => {
      const next = revealResultsSection(prev ?? measureSections);
      try {
        storageSet('kinetika-measure-sections-v1', JSON.stringify(next));
      } catch { /* choice simply does not persist */ }
      return next;
    });
  }, [measureSections]);

  const durationB = Number.isFinite(metaB.duration) ? metaB.duration : 0;
  const aspectOverrideRatio =
    aspectOverride === '4:3' ? 4 / 3
    : aspectOverride === '16:9' ? 16 / 9
    : aspectOverride === '1:1' ? 1
    : aspectOverride === '9:16' ? 9 / 16
    : null;
  const aspectA = aspectOverrideRatio ?? (meta.width > 0 && meta.height > 0 ? meta.width / meta.height : 16 / 9);
  const aspectB = aspectOverrideRatio ?? (metaB.width > 0 && metaB.height > 0 ? metaB.width / metaB.height : 16 / 9);

  /** Oriented plane size: width/height roles swap at 90/270. */
  const planeOf = (bundle: PaneBundle) =>
    orientedPlaneSpec(
      { width: bundle.planeWidth, height: bundle.planeHeight },
      bundle.planeOrientation ?? 0,
    );
  const planeA = planeOf(bundleA);
  const planeB = planeOf(paneB);
  const plane = planeOf(activeBundle);
  const preset = planePreset(activeBundle.presetId);
  const targets = useMemo(
    () => calibrationTargets(plane),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plane.width, plane.height],
  );
  // Raw plane fits (for quality feedback even in another mode) vs the
  // effective homography that drives measurements in plane mode.
  // Lens correction: calibration points are undistorted before the
  // plane fit, so measurements use ideal image coordinates.
  const undistortedCalibration = (
    points: CalibrationPoint[],
    lens: LensDistortion | null,
  ): CalibrationPoint[] =>
    lens?.enabled
      ? points.map((point) => ({ ...point, image: undistortPoint(point.image, lens) }))
      : points;
  const planeHomographyA = useMemo(
    () => calibrationHomography(undistortedCalibration(calibration, lensA)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [calibration, lensA],
  );
  const planeHomographyB = useMemo(
    () =>
      calibrationHomography(
        undistortedCalibration(paneB.calibration, paneB.lens ?? null),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paneB.calibration, paneB.lens],
  );
  const homographyA = calibrationMode === 'plane' ? planeHomographyA : null;
  const homographyB =
    paneB.calibrationMode === 'plane' ? planeHomographyB : null;
  const homography = activePane === 'A' ? homographyA : homographyB;
  const planeHomography =
    activePane === 'A' ? planeHomographyA : planeHomographyB;
  /** Line-calibration scale of a bundle at its pane's image size. */
  const lineScaleOf = useCallback(
    (bundle: PaneBundle, paneMeta: VideoMetadata) =>
      bundle.calibrationMode === 'line'
        ? lineCalibrationScale(
            bundle.lineCalibration,
            paneMeta.width || 1920,
            paneMeta.height || 1080,
          )
        : null,
    [],
  );
  const lineScaleA = lineScaleOf(bundleA, meta);
  const lineScaleB = lineScaleOf(paneB, metaB);
  const activeLineScale = activePane === 'A' ? lineScaleA : lineScaleB;
  const activeLineScaleOptions = activeLineScale
    ? {
        metersPerPixel: activeLineScale.metersPerPixel,
        imageWidth: (activePane === 'A' ? meta : metaB).width || 1920,
        imageHeight: (activePane === 'A' ? meta : metaB).height || 1080,
      }
    : null;
  const planeQuality = useMemo(
    () =>
      assessPlaneCalibration(
        activeBundle.calibration,
        planeHomography,
        (activePane === 'A' ? meta : metaB).width || 1920,
        (activePane === 'A' ? meta : metaB).height || 1080,
        Math.hypot(plane.width, plane.height),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeBundle.calibration, planeHomography, activePane, meta, metaB, plane.width, plane.height],
  );
  const lineQuality = useMemo(
    () =>
      assessLineCalibration(
        activeBundle.lineCalibration,
        (activePane === 'A' ? meta : metaB).width || 1920,
        (activePane === 'A' ? meta : metaB).height || 1080,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeBundle.lineCalibration, activePane, meta, metaB],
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
    // Rotation swaps the displayed aspect (phase 6a observation).
    const effA = effectiveAspect(aspectA, viewA.rotation);
    const effB = effectiveAspect(aspectB, viewB.rotation);
    if (!sourceB || layout === 'overlay') {
      const box = fit(innerW, innerH, effA);
      return { A: box, B: box };
    }
    if (layout === 'side') {
      const maxW = (innerW - 12) / 2;
      return { A: fit(maxW, innerH, effA), B: fit(maxW, innerH, effB) };
    }
    const maxH = (innerH - 12) / 2;
    return { A: fit(innerW, maxH, effA), B: fit(innerW, maxH, effB) };
  }, [stageSize, sourceB, layout, aspectA, aspectB, viewA.rotation, viewB.rotation]);

  const snapshot = useCallback(
    (pane: PaneId): Snapshot => ({
      pane,
      ...(pane === 'A' ? bundleARef.current : paneB),
      ...(pane === 'A' ? { keyframes } : {}),
    }),
    [paneB, keyframes],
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
      const { pane, keyframes: snapKeyframes, ...bundle } = snap;
      updateBundle(pane, () => ({ ...bundle, tracks: bundle.tracks ?? [], angles: bundle.angles ?? [], segments: bundle.segments ?? [], customTools: bundle.customTools ?? [], selectedCustomToolId: bundle.selectedCustomToolId ?? null, calibrationMode: bundle.calibrationMode ?? 'none', lineCalibration: bundle.lineCalibration ?? null, selectedSegmentId: bundle.selectedSegmentId ?? null, lens: bundle.lens ?? null, imageOverlays: bundle.imageOverlays ?? [], cameraMotion: bundle.cameraMotion ?? null }));
      if (pane === 'A' && snapKeyframes) setKeyframes(snapKeyframes);
      setDraftPoints([]);
      setCustomDraftPoints([]);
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
      const deinterlace = deinterlaceRef.current[pane];
      // A quick range proxy only covers its first seconds: stills
      // beyond the range come from the original (phase 9b).
      const range = pane === 'A' ? proxyRangeRef.current : proxyRangeBRef.current;
      const beyondRange = range !== null && tSec > range;
      const path =
        deinterlace || beyondRange
          ? (pane === 'A' ? sourceRef.current?.path : sourceBRef.current?.path)
          : pane === 'A'
            ? (proxyPathRef.current ?? sourceRef.current?.path)
            : (proxyPathBRef.current ?? sourceBRef.current?.path);
      if (!path || !isTauri()) return;
      const token = ++overlayTokenRef.current;
      extractFrame(path, tSec * 1000, 1280, perfModeRef.current, deinterlace)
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
      setLibraryOpen(false);
      setError(null);
      setNotice(null);
      setProbe(null);
      probeRef.current = null;
      setProxyPath(null);
      setProxyBusy(false);
      setPlaybackFailed(false);
      setProxyRange(null);
      setProxyStartedAt(null);
      setFrameOverlay(null);
      setDeinterlaceA(false);
      setProxyDeinterlaceA(false);
      if (pendingIntervalRef.current) {
        setLoop(pendingIntervalRef.current.loop);
        setLoopOn(pendingIntervalRef.current.loopOn);
        pendingIntervalRef.current = null;
      } else {
        setLoop(EMPTY_LOOP);
        setLoopOn(false);
      }
      setViewA(DEFAULT_VIEW);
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
      setLibraryOpen(false);
      setError(null);
      setProbeB(null);
      probeBRef.current = null;
      setProxyPathB(null);
      setProxyBusyB(false);
      setPlaybackFailedB(false);
      setProxyRangeB(null);
      setProxyStartedAtB(null);
      setFrameOverlayB(null);
      setDeinterlaceB(false);
      setProxyDeinterlaceB(false);
      setViewB(DEFAULT_VIEW);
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
    setPlaybackFailedB(false);
    setProxyRangeB(null);
    setFrameOverlayB(null);
    setDeinterlaceB(false);
    setProxyDeinterlaceB(false);
    setMetaB({ duration: Number.NaN, width: 0, height: 0 });
    setViewB(DEFAULT_VIEW);
    setTimeB(0);
    setActivePane('A');
  }, []);


  // --- Phase 9a: library (recents, favorites, workspace) -------------------

  /** Downscale a still data URL into a bounded library thumbnail. */
  const libraryThumbnail = useCallback(
    async (stillDataUrl: string | null, video: HTMLVideoElement | null) =>
      (await captureThumbnail(video, stillDataUrl, 240, 30_000)) ?? null,
    [],
  );

  /** Record/refresh a recent video, capturing a thumbnail once. */
  const recordRecentVideo = useCallback(
    (
      videoSource: VideoSource,
      videoMeta: VideoMetadata,
      hasProject: boolean,
      pane: PaneId,
    ) => {
      const key = recentVideoKey(videoSource.name, videoSource.path ?? null, videoSource.remoteUrl ?? null);
      setRecentVideos((prev) =>
        upsertRecentVideo(prev, {
          name: videoSource.name,
          path: videoSource.path ?? null,
          url: videoSource.remoteUrl ?? null,
          durationSec: Number.isFinite(videoMeta.duration) ? videoMeta.duration : null,
          width: videoMeta.width || null,
          height: videoMeta.height || null,
          thumbnail: null,
          lastOpenedAt: Date.now(),
          hasProject,
        }),
      );
      const existing = recentVideosRef.current.find((v) => v.key === key);
      if (existing?.thumbnail) return;
      void (async () => {
        let thumbnail: string | null = null;
        if (videoSource.path && isTauri()) {
          try {
            const atMs = Math.min(
              1000,
              Math.max(0, (videoMeta.duration || 2) * 500),
            );
            const frame = await extractFrame(
              videoSource.path, atMs, 240, perfModeRef.current,
            );
            if (frame) {
              thumbnail = await libraryThumbnail(
                `data:${frame.mimeType};base64,${frame.jpegBase64}`, null,
              );
            }
          } catch {
            thumbnail = null;
          }
        } else {
          // Web: capture the element once it shows a frame.
          await new Promise((resolve) => window.setTimeout(resolve, 700));
          thumbnail = await libraryThumbnail(
            null, pane === 'A' ? videoRef.current : videoRefB.current,
          );
        }
        if (thumbnail) {
          setRecentVideos((prev) =>
            upsertRecentVideo(prev, {
              name: videoSource.name,
              path: videoSource.path ?? null,
              url: videoSource.remoteUrl ?? null,
              durationSec: null, width: null, height: null,
              thumbnail,
              lastOpenedAt:
                prev.find((v) => v.key === key)?.lastOpenedAt ?? Date.now(),
              hasProject,
            }),
          );
        }
      })();
    },
    [libraryThumbnail],
  );

  // Persist library lists whenever they change.
  useEffect(() => saveRecentVideos(recentVideos), [recentVideos]);
  useEffect(() => saveRecentProjects(recentProjects), [recentProjects]);
  useEffect(() => saveFavoriteFolders(favoriteFolders), [favoriteFolders]);

  // A video lands in recents once its metadata is known (either pane).
  const hasAnalysisA =
    annotations.length > 0 || tracks.length > 0 || keyframes.length > 0;
  useEffect(() => {
    if (source && meta.width > 0) {
      recordRecentVideo(source, meta, hasAnalysisA, 'A');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, meta.width, meta.height, meta.duration]);
  useEffect(() => {
    if (sourceB && metaB.width > 0) {
      recordRecentVideo(
        sourceB, metaB,
        paneB.annotations.length > 0 || paneB.tracks.length > 0, 'B',
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceB, metaB.width, metaB.height, metaB.duration]);

  /** Lazily fill folder thumbnails (bounded, sequential, desktop). */
  const queueFolderThumbnails = useCallback(
    (entries: FolderVideoEntry[]) => {
      if (!isTauri()) return;
      const wanted = entries
        .filter((entry) => entry.path && !folderThumbQueueRef.current.has(entry.path))
        .slice(0, 24);
      for (const entry of wanted) {
        folderThumbQueueRef.current.add(entry.path as string);
      }
      void (async () => {
        for (const entry of wanted) {
          try {
            const frame = await extractFrame(
              entry.path as string, 1000, 240, perfModeRef.current,
            );
            if (!frame) continue;
            const thumbnail = await libraryThumbnail(
              `data:${frame.mimeType};base64,${frame.jpegBase64}`, null,
            );
            if (thumbnail) {
              setFolderThumbnails((prev) => {
                const next = { ...prev, [entry.path as string]: thumbnail };
                const keys = Object.keys(next);
                // Bounded in-memory cache: drop oldest beyond 60.
                for (const stale of keys.slice(0, Math.max(0, keys.length - 60))) {
                  delete next[stale];
                }
                return next;
              });
            }
          } catch {
            // A missing thumbnail is not an error worth surfacing.
          }
        }
      })();
    },
    [libraryThumbnail],
  );

  const refreshFolder = useCallback(
    async (folderPath: string) => {
      try {
        const result = await scanFolder(folderPath);
        if (!result) return;
        const entries: FolderVideoEntry[] = result.entries.map((entry) => ({
          name: entry.name,
          path: entry.path,
          relativePath: entry.relativePath,
          sizeBytes: entry.sizeBytes,
          modifiedAt: entry.modifiedAtMs,
        }));
        setFolderEntries((prev) => ({ ...prev, [folderPath]: entries }));
        setFolderTruncated((prev) => ({ ...prev, [folderPath]: result.truncated }));
        setFolderErrors((prev) => ({ ...prev, [folderPath]: false }));
        queueFolderThumbnails(entries);
      } catch {
        setFolderErrors((prev) => ({ ...prev, [folderPath]: true }));
      }
    },
    [queueFolderThumbnails],
  );

  // Scan favorite folders when the library opens (desktop only).
  useEffect(() => {
    if (!libraryOpen || !isTauri()) return;
    for (const folder of favoriteFolders) {
      if (!folderEntries[folder.path] && !folderErrors[folder.path]) {
        void refreshFolder(folder.path);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryOpen, favoriteFolders]);

  const addFavoriteFolder = useCallback(async () => {
    if (!isTauri()) {
      folderInputRef.current?.click();
      return;
    }
    const picked = await pickFolderNative().catch(() => null);
    if (!picked) return;
    const name = picked.split(/[\/]/).filter(Boolean).pop() ?? picked;
    setFavoriteFolders((prev) =>
      upsertFavoriteFolder(prev, { path: picked, name, addedAt: Date.now() }),
    );
    void refreshFolder(picked);
  }, [refreshFolder]);

  /** Open a desktop path, reporting a moved/deleted file honestly. */
  const openPathChecked = useCallback(
    async (videoPath: string, name: string, pane: PaneId = 'A') => {
      try {
        await probeVideo(videoPath);
      } catch {
        setNotice(t('library.fileMissing', { name }));
        return false;
      }
      const src = await sourceFromPath(videoPath, name);
      if (pane === 'A') loadSource(src);
      else loadSourceB(src);
      return true;
    },
    [loadSource, loadSourceB, t],
  );

  /**
   * Load the saved analysis for a video/project card, if one is
   * stored locally (per-video snapshot, or the legacy global
   * autosave when it belongs to this video). Returns the project.
   */
  const loadStoredAnalysis = useCallback(
    (kind: 'video' | 'project', key: string, videoName: string) => {
      const raw =
        loadAnalysisSnapshot(kind, key) ??
        (kind === 'video' ? storageGet(AUTOSAVE_KEY) : null);
      if (!raw) return null;
      const project = parseProject(raw);
      if (!project) return null;
      if (
        kind === 'video' &&
        project.video.name &&
        project.video.name.toLowerCase() !== videoName.toLowerCase() &&
        !loadAnalysisSnapshot(kind, key)
      ) {
        return null; // Legacy autosave of a different video.
      }
      applyProjectRef.current?.(project);
      return project;
    },
    [],
  );

  /** Analysis first; the video file only when truly needed. */
  /**
   * Open a remote http(s) video by URL. Probe first (CORS/range/
   * content type) so failures are diagnosed precisely instead of a
   * black player: CORS-open streams with capture; non-CORS can
   * stream playback-only on web, or download to the desktop cache
   * where the FFmpeg engine treats it like a local file.
   */
  const openFromUrl = useCallback(
    async (rawUrl: string, options: { download?: boolean; streamAnyway?: boolean } = {}) => {
      const validation = validateVideoUrl(rawUrl);
      if (!validation.ok) {
        setOpenUrlError(t(
          validation.reason === 'empty'
            ? 'openUrl.errorEmpty'
            : validation.reason === 'scheme'
              ? 'openUrl.errorScheme'
              : 'openUrl.errorInvalid',
        ));
        setOpenUrlStreamAnyway(false);
        return false;
      }
      const { url, name } = validation;
      setOpenUrlBusy(true);
      setOpenUrlError(null);
      setOpenUrlStreamAnyway(false);
      setOpenUrlProgress(null);
      try {
        if (options.download && isTauri()) {
          const downloaded = await downloadVideoUrlToCache(
            url,
            name,
            (fraction) => setOpenUrlProgress(
              fraction === null ? null : Math.round(fraction * 100),
            ),
          );
          const local = await sourceFromPath(downloaded.path, name);
          loadSource({ ...local, remoteUrl: url });
          setOpenUrlOpen(false);
          setNotice(t('openUrl.downloaded', {
            name,
            size: formatUrlSize(downloaded.sizeBytes) ?? '',
          }));
          return true;
        }
        const probe = await probeVideoUrl(url);
        if (!probe.ok) {
          if (probe.code === 'cors_or_network' && options.streamAnyway) {
            // Playback-only stream: no crossOrigin, capture limited.
            loadSource(sourceFromUrl(url, name, false));
            setOpenUrlOpen(false);
            setNotice(t('openUrl.streamingLimited', { name }));
            return true;
          }
          setOpenUrlError(t(
            probe.code === 'http'
              ? 'openUrl.errorHttp'
              : probe.code === 'not_video'
                ? 'openUrl.errorNotVideo'
                : 'openUrl.errorCors',
            { status: probe.httpStatus ?? '—', host: validation.host },
          ));
          setOpenUrlStreamAnyway(probe.code === 'cors_or_network');
          return false;
        }
        loadSource(sourceFromUrl(url, name, probe.cors));
        setOpenUrlOpen(false);
        setNotice(t('openUrl.opened', {
          name,
          size: formatUrlSize(probe.contentLength) ?? '—',
        }));
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        setOpenUrlError(t(
          message.startsWith('download_http')
            ? 'openUrl.errorHttp'
            : message === 'url_not_video'
              ? 'openUrl.errorNotVideo'
              : message === 'url_too_large'
                ? 'openUrl.errorTooLarge'
                : message === 'url_scheme'
                  ? 'openUrl.errorScheme'
                  : 'openUrl.errorCors',
          { status: message.split(':')[1] ?? '—', host: validation.host },
        ));
        return false;
      } finally {
        setOpenUrlBusy(false);
        setOpenUrlProgress(null);
      }
    },
    [loadSource, t],
  );


  /**
   * Open a video from wherever it is remembered — desktop path,
   * URL, browser-private copy, File System Access handle — and only
   * fall back to the guided picker (with the reason and last folder)
   * when none of those can. Never asks when a location is valid.
   */
  const openRememberedVideo = useCallback(
    async (
      video: { name: string; path?: string | null; url?: string | null },
      analysisLoaded: boolean,
      key?: string,
    ): Promise<boolean> => {
      const cacheKey = key ?? recentVideoKey(video.name, video.path ?? null, video.url ?? null);
      if (video.path && isTauri()) {
        if (await openPathChecked(video.path, video.name)) {
          if (analysisLoaded) setNotice(t('library.reopenMatched', { name: video.name }));
          return true;
        }
        setPendingFolderHint(parentDirectory(video.path));
        setPendingReopenReason('no-location');
        setLibraryOpen(false);
        setPendingReopen(startReopen({ name: video.name, durationSec: null }, analysisLoaded));
        return false;
      }
      if (video.url) {
        const ok = await openFromUrl(video.url);
        if (ok && analysisLoaded) setNotice(t('library.reopenMatched', { name: video.name }));
        return ok;
      }
      const cached = await openCachedVideo(cacheKey);
      if (cached) {
        loadSource(sourceFromFile(cached));
        if (analysisLoaded) setNotice(t('library.reopenMatched', { name: video.name }));
        return true;
      }
      if (!isTauri()) {
        const file = await reopenHandle(video.name);
        if (file) {
          loadSource(sourceFromFile(file));
          if (analysisLoaded) setNotice(t('library.reopenMatched', { name: video.name }));
          return true;
        }
      }
      const state = isTauri() ? 'unsupported' : await handleState(video.name);
      setPendingReopenReason(reopenReason({
        desktop: isTauri(), hasPath: Boolean(video.path), hasAnalysis: analysisLoaded,
        fileAccess: fileAccessSupported(),
        hasHandle: state === 'granted' || state === 'prompt',
        hasUrl: Boolean(video.url), hasCache: Boolean(cachedVideoFor(cacheKey)),
      }));
      setPendingFolderHint(parentDirectory(video.path));
      setLibraryOpen(false);
      setPendingReopen(startReopen({ name: video.name, durationSec: null }, analysisLoaded));
      if (analysisLoaded) setNotice(t('library.analysisLoadedPick', { name: video.name }));
      return false;
    },
    [openPathChecked, openFromUrl, loadSource, t],
  );

  const openRecentVideo = useCallback(
    (video: RecentVideo) => {
      const project = video.hasProject
        ? loadStoredAnalysis('video', video.key, video.name)
        : null;
      // Location may live on the card or only in the analysis
      // snapshot (e.g. created on desktop, card from the web).
      void openRememberedVideo(
        {
          name: video.name,
          path: video.path ?? project?.video.path ?? null,
          url: video.url ?? project?.video.url ?? null,
        },
        Boolean(project),
        video.key,
      ).then((ok) => {
        setMissingVideoKeys((prev) => {
          const next = new Set(prev);
          if (ok) next.delete(video.key);
          else if (video.path && isTauri()) next.add(video.key);
          return next;
        });
      });
    },
    [loadStoredAnalysis, openRememberedVideo],
  );

  /** Recent project: stored snapshot first, video guided after. */
  const openRecentProject = useCallback(
    (project: RecentProject) => {
      const loaded = loadStoredAnalysis('project', project.key, project.videoName);
      if (!loaded) {
        setNotice(t('library.projectNotStored'));
        projectInputRef.current?.click();
        return;
      }
      const videoName = loaded.video.name || project.videoName;
      if (source && source.name.toLowerCase() === videoName.toLowerCase()) {
        setLibraryOpen(false);
        setNotice(t('library.reopenMatched', { name: videoName }));
        return;
      }
      void openRememberedVideo(
        { name: videoName, path: loaded.video.path, url: loaded.video.url ?? null },
        true,
        recentVideoKey(videoName, loaded.video.path, loaded.video.url ?? null),
      );
    },
    [loadStoredAnalysis, openRememberedVideo, source, t],
  );

  const openFolderEntry = useCallback(
    (entry: FolderVideoEntry) => {
      if (entry.path && isTauri()) {
        void openPathChecked(entry.path, entry.name);
        return;
      }
      const file = webFolderFilesRef.current.get(entry.relativePath);
      if (file) loadSource(sourceFromFile(file));
    },
    [openPathChecked, loadSource],
  );

  /** Web folder pick: session-only listing, files kept in memory. */
  const onWebFolderPicked = useCallback((files: FileList) => {
    const all = Array.from(files);
    const entries: FolderVideoEntry[] = all.map((file) => {
      const relative =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      return {
        name: file.name,
        path: null,
        relativePath: relative,
        sizeBytes: file.size,
        modifiedAt: file.lastModified,
      };
    });
    const filtered = filterFolderEntries(entries);
    const kept = new Set(filtered.map((entry) => entry.relativePath));
    webFolderFilesRef.current = new Map(
      all
        .map((file) => [
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
            file.name,
          file,
        ] as const)
        .filter(([relative]) => kept.has(relative)),
    );
    const rootName =
      filtered[0]?.relativePath.split(/[\/]/)[0] ??
      all[0]?.name ??
      '';
    setWebFolder({ name: rootName, entries: filtered });
    // Lazily capture thumbnails for the first entries (bounded).
    void (async () => {
      for (const entry of filtered.slice(0, 12)) {
        const file = webFolderFilesRef.current.get(entry.relativePath);
        if (!file) continue;
        const url = URL.createObjectURL(file);
        try {
          const video = document.createElement('video');
          video.muted = true;
          video.preload = 'auto';
          video.src = url;
          await new Promise<void>((resolve) => {
            video.onloadeddata = () => resolve();
            video.onerror = () => resolve();
            window.setTimeout(resolve, 3000);
          });
          if (video.readyState >= 2 && video.duration > 0) {
            video.currentTime = Math.min(1, video.duration / 2);
            await new Promise<void>((resolve) => {
              video.onseeked = () => resolve();
              window.setTimeout(resolve, 1500);
            });
          }
          const thumbnail = await captureThumbnail(video, null, 240, 30_000);
          if (thumbnail) {
            setFolderThumbnails((prev) => ({
              ...prev,
              [entry.relativePath]: thumbnail,
            }));
          }
        } catch {
          // Thumbnail is best-effort.
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    })();
  }, []);

  const clearRecents = useCallback(() => {
    setRecentVideos([]);
    setRecentProjects([]);
  }, []);

  /** Restore the saved workspace session (desktop paths, web settings). */
  const reopenSession = useCallback(async () => {
    const session = savedSession;
    if (!session) return;
    setSavedSession(null);
    sessionDismissedRef.current = true;
    setLayout(session.layout);
    setActivePane(session.activePane);
    setLinked(session.linked);
    setSync(session.sync);
    syncRef.current = session.sync;
    setOverlayOpacity(session.overlayOpacity);
    setBlend(session.blend);
    setRate(session.rate);
    playerRef.current?.setRate(session.rate);
    switchMode(session.mode as Mode);
    pendingSeekRef.current = session.timeA;
    if (isTauri() && session.videoA?.path) {
      const ok = await openPathChecked(
        session.videoA.path, session.videoA.name, 'A',
      );
      if (ok && session.videoB?.path) {
        await openPathChecked(session.videoB.path, session.videoB.name, 'B');
        pendingSeekBRef.current = session.timeB;
      }
      // loadSource resets loop/views; re-apply the session's after it.
      pendingIntervalRef.current = { loop: session.loop, loopOn: session.loopOn };
      setLoop(session.loop);
      setLoopOn(session.loopOn);
      setViewA(session.viewA);
      setViewB(session.viewB);
      if (ok) setNotice(t('library.sessionRestored'));
    } else {
      // Web: settings now, video re-picked by the user (seek pending).
      pendingIntervalRef.current = { loop: session.loop, loopOn: session.loopOn };
      setLoop(session.loop);
      setLoopOn(session.loopOn);
      setViewA(session.viewA);
      setViewB(session.viewB);
      setLibraryOpen(false);
      setNotice(t('library.sessionWeb'));
    }
  }, [savedSession, openPathChecked, switchMode, t]);

  /** Start fresh: drop saved session + project autosave, keep recents. */
  const startFresh = useCallback(() => {
    setSavedSession(null);
    sessionDismissedRef.current = true;
    saveWorkspace(null);
    storageSet(AUTOSAVE_KEY, null);
    updateBundle('A', () => EMPTY_BUNDLE);
    setPaneB(EMPTY_BUNDLE);
    setKeyframes([]);
    setLoop(EMPTY_LOOP);
    setLoopOn(false);
    setNotice(t('library.freshStarted'));
  }, [updateBundle, t]);

  // Persist the workspace session while a video is open (debounced).
  // The project autosave stays the analysis record; this is only the
  // shell/session state, so the two never conflict.
  useEffect(() => {
    if (!source) return;
    const timer = window.setTimeout(() => {
      saveWorkspace({
        version: 1,
        savedAt: Date.now(),
        videoA: { name: source.name, path: source.path ?? null },
        videoB: sourceB
          ? { name: sourceB.name, path: sourceB.path ?? null }
          : null,
        mode,
        layout,
        activePane,
        timeA: playerRef.current?.getState().time ?? time,
        timeB: playerRefB.current?.getState().time ?? timeB,
        rate,
        loop,
        loopOn,
        linked,
        sync,
        overlayOpacity,
        blend,
        viewA,
        viewB,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    source, sourceB, mode, layout, activePane, time, timeB, rate, loop,
    loopOn, linked, sync, overlayOpacity, blend, viewA, viewB,
  ]);

  useEffect(() => {
    if (!videoRef.current || playerRef.current) return;
    const player = new Html5Player(videoRef.current);
    playerRef.current = player;
    const offs = [
      player.on('metadata', () => {
        setPlaybackFailed(false);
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
      player.on('error', () => {
        // Streaming URL failed once: retry through asset: before
        // declaring playback broken (phase 9b fallback chain).
        const current = sourceRef.current;
        if (
          current?.path &&
          current.url.startsWith('http://127.0.0.1') &&
          !proxyPathRef.current &&
          !assetFallbackRef.current.has(current.path)
        ) {
          assetFallbackRef.current.add(current.path);
          pendingSeekRef.current = player.getState().time;
          void assetUrlForPath(current.path).then((url) => {
            player.load({ ...current, url });
          });
          return;
        }
        setPlaybackFailed(true);
      }),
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
        setPlaybackFailedB(false);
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
      player.on('error', () => {
        const current = sourceBRef.current;
        if (
          current?.path &&
          current.url.startsWith('http://127.0.0.1') &&
          !proxyPathBRef.current &&
          !assetFallbackRef.current.has(current.path)
        ) {
          assetFallbackRef.current.add(current.path);
          pendingSeekBRef.current = player.getState().time;
          void assetUrlForPath(current.path).then((url) => {
            player.load({ ...current, url });
          });
          return;
        }
        setPlaybackFailedB(true);
      }),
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
      if (project.interval) {
        const restored = {
          loop: { a: project.interval.a, b: project.interval.b },
          loopOn: project.interval.loopOn,
        };
        pendingIntervalRef.current = restored;
        setLoop(restored.loop);
        setLoopOn(restored.loopOn);
        setDetectLoopOnly(project.interval.useForTracking);
      }
      setDeinterlaceA(project.deinterlace);
      setKeyframes(project.keyframes);
      setSelectedKeyframeId(null);
      setAnnotations(project.annotations);
      setTracks(project.tracks);
      setAngles(project.angles);
      setSegments(project.segments);
      setCustomTools(project.customTools ?? []);
      setLensA(project.lens ?? null);
      setImageOverlaysA(project.imageOverlays ?? []);
      setCameraMotionA(project.cameraMotion ?? null);
      setSelectedCustomToolId(null);
      setSelectedAngleId(project.angles[0]?.id ?? null);
      setSelectedSegmentId(project.segments[0]?.id ?? null);
      setSelectedTrackId(project.tracks[0]?.id ?? null);
      setCalibration(project.calibration);
      setCalibrationMode(project.calibrationMode);
      setLineCalibration(project.lineCalibration);
      setPresetId(project.plane.presetId);
      setPlaneWidth(project.plane.width);
      setPlaneHeight(project.plane.height);
      setPlaneOrientation(project.plane.orientation ?? 0);
      if (project.compare) {
        setLayout(project.compare.layout);
        setSync(project.compare.sync);
        setOverlayOpacity(project.compare.overlayOpacity);
        setBlend(project.compare.blend);
        const second = project.compare.second;
        if (second) {
          setDeinterlaceB(second.deinterlace);
          setPaneB({
            annotations: second.annotations,
            tracks: second.tracks,
            angles: second.angles,
            segments: second.segments,
            customTools: second.customTools ?? [],
            calibration: second.calibration,
            calibrationMode: second.calibrationMode,
            lineCalibration: second.lineCalibration,
            presetId: second.plane.presetId,
            planeWidth: second.plane.width,
            planeHeight: second.plane.height,
            planeOrientation: second.plane.orientation ?? 0,
            selectedId: null,
            selectedTrackId: second.tracks[0]?.id ?? null,
            selectedAngleId: second.angles[0]?.id ?? null,
            selectedSegmentId: second.segments[0]?.id ?? null,
            selectedCustomToolId: null,
            lens: second.lens ?? null,
            imageOverlays: second.imageOverlays ?? [],
            cameraMotion: second.cameraMotion ?? null,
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
  applyProjectRef.current = applyProject;

  // Restore autosaved project once, then autosave on every change.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    try {
      const saved = storageGet(AUTOSAVE_KEY);
      if (!saved) return;
      const project = parseProject(saved);
      if (!project) return;
      applyProject(project);
      // Recovering the analysis must also recover its video from
      // wherever it is remembered — no picker when path/URL/cache/
      // handle is valid.
      if (project.video.name) {
        void openRememberedVideo(
          { name: project.video.name, path: project.video.path, url: project.video.url ?? null },
          true,
        );
      }
    } catch {
      // Autosave is best-effort.
    }
  }, []);

  const currentProject = useCallback((): ProjectFile => {
    const project = emptyProject(source?.name ?? '', source?.path ?? null);
    project.video.url = source?.remoteUrl ?? null;
    project.annotations = annotations;
    project.deinterlace = deinterlaceA;
    project.keyframes = keyframes;
    project.tracks = tracks;
    project.angles = angles;
    project.segments = segments;
    project.customTools = customTools;
    project.lens = lensA;
    project.imageOverlays = imageOverlaysA;
    project.cameraMotion = cameraMotionA;
    project.interval = { a: loop.a, b: loop.b, loopOn, useForTracking: detectLoopOnly };
    project.calibration = calibration;
    project.calibrationMode = calibrationMode;
    project.lineCalibration = lineCalibration;
    project.plane = { presetId, width: planeWidth, height: planeHeight, orientation: planeOrientation };
    if (sourceB || paneB.annotations.length > 0 || paneB.tracks.length > 0 || paneB.angles.length > 0 || paneB.segments.length > 0 || (paneB.customTools?.length ?? 0) > 0) {
      project.compare = {
        layout,
        sync,
        overlayOpacity,
        blend,
        second: {
          video: { name: sourceB?.name ?? '', path: sourceB?.path ?? null },
          annotations: paneB.annotations,
          calibration: paneB.calibration,
          calibrationMode: paneB.calibrationMode,
          lineCalibration: paneB.lineCalibration,
          plane: {
            presetId: paneB.presetId,
            width: paneB.planeWidth,
            height: paneB.planeHeight,
            orientation: paneB.planeOrientation ?? 0,
          },
          tracks: paneB.tracks,
          angles: paneB.angles,
          segments: paneB.segments,
          customTools: paneB.customTools ?? [],
          deinterlace: deinterlaceB,
          lens: paneB.lens ?? null,
          imageOverlays: paneB.imageOverlays ?? [],
          cameraMotion: paneB.cameraMotion ?? null,
        },
      };
    }
    return project;
  }, [source, annotations, deinterlaceA, deinterlaceB, keyframes, tracks, angles, segments, customTools, calibration, calibrationMode, lineCalibration, presetId, planeWidth, planeHeight, planeOrientation, sourceB, paneB, layout, sync, overlayOpacity, blend, lensA, imageOverlaysA, cameraMotionA, loop, loopOn, detectLoopOnly]);

  useEffect(() => {
    if (!restoredRef.current) return;
    const text = serializeProject(currentProject());
    storageSet(AUTOSAVE_KEY, text);
    // Per-video snapshot: the library card must land in this
    // analysis even when the video file needs re-picking.
    if (source) {
      saveAnalysisSnapshot(
        'video',
        recentVideoKey(source.name, source.path ?? null, source.remoteUrl ?? null),
        text,
      );
    }
  }, [currentProject, source]);

  // Verify a re-picked video once its duration is known: warn on
  // mismatch, never discard the loaded analysis.
  useEffect(() => {
    const pending = pendingVerifyRef.current;
    if (!pending || !Number.isFinite(meta.duration) || meta.duration <= 0) return;
    pendingVerifyRef.current = null;
    const { match } = completeReopen(pending.session, {
      name: pending.pickedName,
      durationSec: meta.duration,
    });
    setNotice(
      match.matched
        ? t('library.reopenMatched', { name: pending.session.expected.name })
        : t('library.reopenMismatch', { name: pending.session.expected.name }),
    );
  }, [meta.duration, t]);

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

  // Tick once a second while a proxy builds, for elapsed/ETA display.
  useEffect(() => {
    if (!proxyBusy && !proxyBusyB) return;
    setProxyNow(Date.now());
    const timer = window.setInterval(() => setProxyNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [proxyBusy, proxyBusyB]);

  const createProxyFor = useCallback(
    async (pane: PaneId, rangeSec: number | null = null) => {
      const original = pane === 'A' ? sourceRef.current : sourceBRef.current;
      const busy = pane === 'A' ? proxyBusy : proxyBusyB;
      if (!original?.path || busy) return;
      const setBusy = pane === 'A' ? setProxyBusy : setProxyBusyB;
      const setPercent = pane === 'A' ? setProxyPercent : setProxyPercentB;
      const paneDuration =
        (pane === 'A' ? probeRef.current : probeBRef.current)?.durationSec ?? 0;
      const encodeSec =
        rangeSec !== null && paneDuration > 0
          ? Math.min(rangeSec, paneDuration)
          : paneDuration;
      setBusy(true);
      setPercent(0);
      setNotice(null);
      if (pane === 'A') {
        setProxyStartedAt(Date.now());
        setProxyEncodeSec(encodeSec);
      } else {
        setProxyStartedAtB(Date.now());
        setProxyEncodeSecB(encodeSec);
      }
      const off = await onProxyProgress((progress) => {
        if (progress.path === original.path) setPercent(Math.max(0, progress.percent));
      });
      try {
        const deinterlace = deinterlaceRef.current[pane];
        const result = await makeProxy(original.path, 720, perfModeRef.current, deinterlace, rangeSec);
        if (pane === 'A') setProxyDeinterlaceA(deinterlace);
        else setProxyDeinterlaceB(deinterlace);
        if (!result) return;
        const proxySource = await sourceFromPath(result.proxyPath, original.name);
        const player = pane === 'A' ? playerRef.current : playerRefB.current;
        if (pane === 'A') {
          pendingSeekRef.current = Math.min(
            player?.getState().time ?? 0,
            rangeSec ?? Number.POSITIVE_INFINITY,
          );
          setProxyPath(result.proxyPath);
          setProxyRange(rangeSec);
          setPlaybackFailed(false);
          setFrameOverlay(null);
        } else {
          pendingSeekBRef.current = Math.min(
            player?.getState().time ?? 0,
            rangeSec ?? Number.POSITIVE_INFINITY,
          );
          setProxyPathB(result.proxyPath);
          proxyPathBRef.current = result.proxyPath;
          setProxyRangeB(rangeSec);
          setPlaybackFailedB(false);
          setFrameOverlayB(null);
        }
        player?.load(proxySource);
        player?.setRate(
          pane === 'A' ? rate : playbackRateB(syncRef.current, rate),
        );
        setNotice(result.cached ? t('proxy.reused') : t('proxy.ready'));
      } catch (e) {
        if (String(e).includes('cancelled')) setNotice(t('proxy.cancelled'));
        else engineNotice(e);
      } finally {
        off();
        setBusy(false);
        if (pane === 'A') setProxyStartedAt(null);
        else setProxyStartedAtB(null);
      }
    },
    [proxyBusy, proxyBusyB, rate, t, engineNotice],
  );

  const createProxy = useCallback(() => createProxyFor('A'), [createProxyFor]);
  const createQuickProxy = useCallback(
    () => createProxyFor('A', PROXY_QUICK_RANGE_SEC),
    [createProxyFor],
  );
  const cancelProxyCreation = useCallback(() => {
    void cancelProxy();
  }, []);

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
    } else if (fileAccessSupported()) {
      // Keep the handle so the recent file can be reopened later.
      const picked = await pickVideoFileAccess();
      if (picked) {
        void rememberHandle(picked.file.name, picked.handle);
        loadSource(sourceFromFile(picked.file));
      }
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
    setViewA(viewB);
    setViewB(viewA);
    setDeinterlaceA(deinterlaceB);
    setDeinterlaceB(deinterlaceA);
    setProxyDeinterlaceA(proxyDeinterlaceB);
    setProxyDeinterlaceB(proxyDeinterlaceA);
    setProxyRange(proxyRangeB);
    setProxyRangeB(proxyRange);
    setPlaybackFailed(playbackFailedB);
    setPlaybackFailedB(playbackFailed);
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
  }, [paneB, updateBundle, metaB, meta, fpsB, fps, probeB, probe, proxyPathB, proxyPath, timeB, time, frameOverlayB, frameOverlay, viewA, viewB, deinterlaceA, deinterlaceB, proxyDeinterlaceA, proxyDeinterlaceB, proxyRange, proxyRangeB, playbackFailed, playbackFailedB]);

  // --- Phase 3 interactions -------------------------------------------------

  const timeOf = useCallback(
    (pane: PaneId) => (pane === 'A' ? time : timeB),
    [time, timeB],
  );

  const finishAnnotation = useCallback(
    (type: AnnotationType, points: Point[], pane: PaneId = activePane) => {
      pushHistory(pane);
      const paneTime = timeOf(pane);
      const persistent = type === 'stopwatch' || type === 'counter';
      const annotation: Annotation = {
        id: newAnnotationId(),
        type,
        points,
        time: paneTime,
        endTime:
          persistent || durationOption === 'always'
            ? null
            : paneTime + Number(durationOption),
        color,
        lineWidth,
        opacity,
        ...(textInput.trim()
          ? { text: textInput.trim() }
          : labelPattern.trim()
            ? {
                text: resolveLabelPattern(
                  labelPattern.trim(),
                  labelCounterRef.current++,
                ),
              }
            : {}),
        ...(type === 'stopwatch'
          ? { stopwatchStart: paneTime, stopwatchEnd: null }
          : {}),
        ...(type === 'counter' ? { counterValue: 0 } : {}),
      };
      updateBundle(pane, (bundle) => ({
        ...bundle,
        annotations: [...bundle.annotations, annotation],
        selectedId: annotation.id,
      }));
      setDraftPoints([]);
    },
    [pushHistory, timeOf, durationOption, color, lineWidth, opacity, textInput, labelPattern, activePane, updateBundle],
  );

  /** Close the polygon being drafted (double-click / Enter / button). */
  const closePolygon = useCallback(() => {
    if (tool !== 'polygon' || draftPoints.length < 3) return;
    // Drop a trailing duplicate vertex from the double-click.
    const points = [...draftPoints];
    const last = points[points.length - 1] as Point;
    const prev = points[points.length - 2] as Point;
    if (Math.hypot(last.x - prev.x, last.y - prev.y) < 0.01) points.pop();
    if (points.length >= 3) finishAnnotation('polygon', points, activePane);
    else setDraftPoints([]);
  }, [tool, draftPoints, finishAnnotation, activePane]);

  /** Patch one annotation in a pane (style, stopwatch, counter). */
  const updateAnnotation = useCallback(
    (id: string, patch: Partial<Annotation>, pane: PaneId = activePane) => {
      updateBundle(pane, (bundle) => ({
        ...bundle,
        annotations: bundle.annotations.map((a) =>
          a.id === id ? { ...a, ...patch } : a,
        ),
      }));
    },
    [activePane, updateBundle],
  );

  /** Push undo history at most once per burst of slider/input changes. */
  const pushHistoryCoalesced = useCallback(
    (key: string) => {
      const now = Date.now();
      if (styleHistoryRef.current.key === key && now - styleHistoryRef.current.at < 1000) {
        styleHistoryRef.current.at = now;
        return;
      }
      styleHistoryRef.current = { key, at: now };
      pushHistory(activePane);
    },
    [pushHistory, activePane],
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

  const deleteAllAnnotations = useCallback(() => {
    if (activeBundle.annotations.length === 0) return;
    if (!window.confirm(t('annotations.deleteAllConfirm', { count: activeBundle.annotations.length }))) return;
    pushHistory(activePane);
    updateBundle(activePane, (bundle) => ({ ...bundle, annotations: [], selectedId: null }));
  }, [activeBundle.annotations.length, activePane, pushHistory, t, updateBundle]);

  // --- Phase 6b: keyframes (key images on the pane A timeline) -------------

  const addKeyframe = useCallback(async () => {
    if (!sourceRef.current) return;
    const at = playerRef.current?.getState().time ?? time;
    const thumbnail = await captureThumbnail(videoRef.current, frameOverlay);
    pushHistory('A');
    const keyframe: Keyframe = {
      id: newKeyframeId(),
      time: at,
      comment: '',
      ...(thumbnail ? { thumbnail } : {}),
    };
    setKeyframes((prev) => boundKeyframes(upsertKeyframe(prev, keyframe)));
    const existing = keyframes.find((k) => Math.abs(k.time - at) <= 0.01);
    setSelectedKeyframeId(existing?.id ?? keyframe.id);
    setMode('annotate');
  }, [time, frameOverlay, pushHistory, keyframes]);

  const jumpKeyframe = useCallback(
    (direction: 1 | -1) => {
      const at = playerRef.current?.getState().time ?? time;
      const target = adjacentKeyframeTime(keyframes, at, direction);
      if (target === null) return;
      seekTo(target);
      const hit = keyframes.find((k) => Math.abs(k.time - target) <= 0.001);
      setSelectedKeyframeId(hit?.id ?? null);
    },
    [keyframes, time, seekTo],
  );

  const deleteKeyframe = useCallback(
    (id: string) => {
      pushHistory('A');
      setKeyframes((prev) => prev.filter((k) => k.id !== id));
      setSelectedKeyframeId((current) => (current === id ? null : current));
    },
    [pushHistory],
  );

  // --- Phase 4: tracking ----------------------------------------------------

  const selectedTrack =
    activeBundle.tracks.find((track) => track.id === activeBundle.selectedTrackId) ?? null;

  const createTrack = useCallback(() => {
    pushHistory(activePane);
    const count = activeBundle.tracks.length;
    const track = emptyTrack(
      t('tracks.defaultName', { index: count + 1 }),
      activePalette[count % activePalette.length] as string,
    );
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      tracks: [...bundle.tracks, track],
      selectedTrackId: track.id,
    }));
    selectTool('track');
    return track;
  }, [pushHistory, t, activeBundle.tracks.length, activePane, updateBundle, selectTool]);

  const updateTrack = useCallback(
    (id: string, update: (track: Track) => Track, pane: PaneId = activePane) => {
      updateBundle(pane, (bundle) => ({
        ...bundle,
        tracks: bundle.tracks.map((track) => (track.id === id ? update(track) : track)),
      }));
    },
    [activePane, updateBundle],
  );

  // --- Phase 8a: tracked angles ---------------------------------------------
  // An angle references three existing tracks (vertex + two arms), so
  // tracking/smoothing/editing of the points is reused as-is.

  const selectedAngle =
    activeBundle.angles.find((angle) => angle.id === activeBundle.selectedAngleId) ??
    null;

  const createAngle = useCallback(() => {
    const usable = activeBundle.tracks.filter((track) => track.samples.length > 0);
    if (usable.length < 3) {
      setNotice(t('angles.needTracks'));
      return;
    }
    pushHistory(activePane);
    const count = activeBundle.angles.length;
    const angle = emptyTrackedAngle(
      t('angles.defaultName', { index: count + 1 }),
      activePalette[(count + 3) % activePalette.length] as string,
      (usable[0] as Track).id,
      (usable[1] as Track).id,
      (usable[2] as Track).id,
    );
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      angles: [...bundle.angles, angle],
      selectedAngleId: angle.id,
    }));
    setMode('measure');
  }, [activeBundle.tracks, activeBundle.angles.length, pushHistory, activePane, updateBundle, t]);

  const updateAngle = useCallback(
    (id: string, update: (angle: TrackedAngle) => TrackedAngle) => {
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        angles: bundle.angles.map((angle) => (angle.id === id ? update(angle) : angle)),
      }));
    },
    [activePane, updateBundle],
  );

  const deleteAngle = useCallback(
    (id: string) => {
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        angles: bundle.angles.filter((angle) => angle.id !== id),
        selectedAngleId:
          bundle.selectedAngleId === id ? null : bundle.selectedAngleId,
      }));
    },
    [pushHistory, activePane, updateBundle],
  );

  /** Tracked angles of a pane resolved at an instant, for the overlay. */
  const overlayAnglesFor = useCallback(
    (pane: PaneId, atTime: number) => {
      const bundle = bundleOf(pane);
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      return bundle.angles.flatMap((angle) => {
        if (!angle.visible) return [];
        const sample = angleAtTime(angle, bundle.tracks, paneHomography, atTime, {
          smoothingWindow,
          imageWidth: paneMeta.width || 1920,
          imageHeight: paneMeta.height || 1080,
          planeSize: planeOf(bundle),
        });
        if (!sample) return [];
        return [{
          id: angle.id,
          name: angle.name,
          color: angle.color,
          selected: angle.id === bundle.selectedAngleId,
          vertex: sample.vertex,
          armA: sample.armA,
          armB: sample.armB,
          degrees: sample.degrees,
          reflex: angle.reflex,
        }];
      });
    },
    [bundleOf, meta, metaB, homographyA, homographyB, smoothingWindow],
  );

  // --- Phase 8b: stick-figure segments + calibration modes ----------------
  // Segments reference two existing tracks, like tracked angles.

  const selectedSegment =
    activeBundle.segments.find(
      (segment) => segment.id === activeBundle.selectedSegmentId,
    ) ?? null;

  const createSegment = useCallback(() => {
    const usable = activeBundle.tracks.filter((track) => track.samples.length > 0);
    if (usable.length < 2) {
      setNotice(t('segments.needTracks'));
      return;
    }
    pushHistory(activePane);
    const count = activeBundle.segments.length;
    const segment = emptyTrackedSegment(
      t('segments.defaultName', { index: count + 1 }),
      activePalette[(count + 5) % activePalette.length] as string,
      (usable[0] as Track).id,
      (usable[1] as Track).id,
    );
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      segments: [...bundle.segments, segment],
      selectedSegmentId: segment.id,
    }));
    setMode('measure');
  }, [activeBundle.tracks, activeBundle.segments.length, pushHistory, activePane, updateBundle, t]);

  const createHumanPreset = useCallback(() => {
    const created = buildHumanSideViewSegments(
      activeBundle.tracks,
      activeBundle.segments,
      (index) => activePalette[(index + 5) % activePalette.length] as string,
    );
    if (created.length === 0) {
      setNotice(t('segments.presetNone'));
      return;
    }
    pushHistory(activePane);
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      segments: [...bundle.segments, ...created],
      selectedSegmentId: (created[0] as TrackedSegment).id,
    }));
    setNotice(t('segments.presetCreated', { count: created.length }));
    setMode('measure');
  }, [activeBundle.tracks, activeBundle.segments, pushHistory, activePane, updateBundle, t]);

  const updateSegment = useCallback(
    (id: string, update: (segment: TrackedSegment) => TrackedSegment) => {
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        segments: bundle.segments.map((segment) =>
          segment.id === id ? update(segment) : segment,
        ),
      }));
    },
    [activePane, updateBundle],
  );

  const deleteSegment = useCallback(
    (id: string) => {
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        segments: bundle.segments.filter((segment) => segment.id !== id),
        selectedSegmentId:
          bundle.selectedSegmentId === id ? null : bundle.selectedSegmentId,
      }));
    },
    [pushHistory, activePane, updateBundle],
  );

  /** Switch calibration mode; the other mode's data is kept. */
  const switchCalibrationMode = useCallback(
    (nextMode: CalibrationMode) => {
      if (nextMode === activeBundle.calibrationMode) return;
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => ({ ...bundle, calibrationMode: nextMode }));
      if (nextMode !== 'none') selectTool('calibrate');
    },
    [activeBundle.calibrationMode, pushHistory, activePane, updateBundle, selectTool],
  );

  /** Segments of a pane resolved at an instant, for the overlay. */
  const overlaySegmentsFor = useCallback(
    (pane: PaneId, atTime: number) => {
      const bundle = bundleOf(pane);
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      const paneLineScale = pane === 'A' ? lineScaleA : lineScaleB;
      return bundle.segments.flatMap((segment) => {
        if (!segment.visible) return [];
        const sample = segmentAtTime(segment, bundle.tracks, paneHomography, atTime, {
          smoothingWindow,
          imageWidth: paneMeta.width || 1920,
          imageHeight: paneMeta.height || 1080,
          lineMetersPerPixel: paneLineScale?.metersPerPixel ?? null,
          planeSize: planeOf(bundle),
        });
        if (!sample) return [];
        return [{
          id: segment.id,
          name: segment.name,
          color: segment.color,
          selected: segment.id === bundle.selectedSegmentId,
          from: sample.from,
          to: sample.to,
          label: `${sample.length.toFixed(sample.unit === 'px' ? 0 : 2)} ${sample.unit}`,
        }];
      });
    },
    [bundleOf, meta, metaB, homographyA, homographyB, lineScaleA, lineScaleB, smoothingWindow],
  );

  /** Estimated center of mass of a pane at an instant (overlay). */
  const overlayComFor = useCallback(
    (pane: PaneId, atTime: number) => {
      const bundle = bundleOf(pane);
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      const estimate = centerOfMassAtTime(
        bundle.segments, bundle.tracks, paneHomography, atTime, {
          smoothingWindow,
          imageWidth: paneMeta.width || 1920,
          imageHeight: paneMeta.height || 1080,
        },
      );
      return estimate
        ? { point: estimate.image, label: t('segments.comLabel') }
        : null;
    },
    [bundleOf, meta, metaB, homographyA, homographyB, smoothingWindow, t],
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
          activePalette[bundle.tracks.length % activePalette.length] as string,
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
   * Semi-automatic tracking (Kinovea-grade template matching on CPU):
   * color NCC with elliptical mask at native resolution, velocity +
   * optional gravity prediction, multi-scale search, fair-match
   * template replacement, loss/re-acquisition with widening window
   * and honest gap interpolation. Direction: forward from the last
   * sample, backward from the first. Correcting a point manually and
   * re-running re-seeds from there.
   */
  const runAutoTrack = useCallback(async (direction: 1 | -1 = 1) => {
    const track = selectedTrack;
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!track || !paneSource || autoRunRef.current) return;
    const paneVideoRef = pane === 'A' ? videoRef : videoRefB;
    const paneFps = pane === 'A' ? fps : fpsB;
    const paneDuration = pane === 'A' ? duration : durationB;
    const seed = direction === 1
      ? track.samples[track.samples.length - 1]
      : track.samples[0];
    if (!seed) {
      setNotice(t('tracks.needSeed'));
      return;
    }
    autoRunRef.current = true;
    autoCancelRef.current = false;
    setTrackingDone(null);
    const runStartedAt = performance.now();
    let samplesAdded = 0;
    setAutoTracking(true);
    setNotice(t('tracks.autoStarting'));
    const path =
      (pane === 'A' ? proxyPathRef.current : proxyPathBRef.current) ??
      paneSource.path ??
      null;
    const seedFrame = await captureFrameColor(
      paneVideoRef.current, path, seed.time, perfModeRef.current,
    ).catch(() => null);
    if (!seedFrame) {
      autoRunRef.current = false;
      setAutoTracking(false);
      setNotice(t('tracks.captureFailed'));
      return;
    }
    const frameStep = Math.max(1, trackStep);
    pushHistory(pane);
    (pane === 'A' ? playerRef : playerRefB).current?.pause();
    let reason: AutoTrackStopReason = 'end';
    let lastScore = 0;
    let lastEffectiveThreshold = matchThreshold;
    let lastRejectedBy: 'score' | 'gate' | null = null;
    let currentTime = seed.time;
    const runLog: { time: number; score: number; secondScore: number; confidence: number; status: string }[] = [];
    setTrackRunLog([]);
    const intervalForPlan = detectLoopOnly && pane === 'A' ? range : null;
    try {
      // Adaptive ladder: if a pass measures nothing, retry with a
      // smaller template and lower threshold (small ball case).
      for (const attempt of adaptiveAttempts(templateSize, matchThreshold)) {
        const samplesBeforeAttempt = samplesAdded;
        // Seed alignment: cover the whole chosen interval from the
        // seed frame, forward and backward as needed — a seed near
        // B must not report 0 samples.
        for (const passDirection of planSeedPasses(seed.time, intervalForPlan, direction)) {
          if (autoCancelRef.current) { reason = 'cancelled'; break; }
          const neighbour = passDirection === 1
            ? track.samples[track.samples.length - 2]
            : track.samples[1];
          const velocity = initialVelocity(
            { time: seed.time, x: seed.point.x, y: seed.point.y },
            neighbour
              ? { time: neighbour.time, x: neighbour.point.x, y: neighbour.point.y }
              : null,
            paneFps, seedFrame.width, seedFrame.height, frameStep, passDirection,
          );
          let tracker = createTracker(
            seedFrame,
            seed.point.x * seedFrame.width,
            seed.point.y * seedFrame.height,
            Math.round((attempt.templateSize / 854) * seedFrame.width),
            velocity,
          );
          if (!tracker) continue;
          lastScore = seedSelfSimilarity(tracker, seedFrame);
          if (lastScore < 0.6) {
            setNotice(t('tracks.seedWeak', { similarity: lastScore.toFixed(2) }));
          }
          currentTime = seed.time;
          let lastMeasured = { time: seed.time, x: seed.point.x, y: seed.point.y };
          const lostTimes: number[] = [];
          const gravity = gravityFlight
            ? passDirection * 0.45 * (seedFrame.height / 480) * frameStep * frameStep
            : 0;
      for (;;) {
        if (autoCancelRef.current) {
          reason = 'cancelled';
          break;
        }
        const nextTime = currentTime + (passDirection * frameStep) / paneFps;
        // Pipeline: tracking runs inside the chosen A-B interval.
        const interval = detectLoopOnly && pane === 'A' ? range : null;
        if (
          interval &&
          ((passDirection === 1 && nextTime > interval.end) ||
            (passDirection === -1 && nextTime < interval.start))
        ) {
          reason = 'interval-end';
          currentTime = passDirection === 1 ? interval.end : interval.start;
          break;
        }
        if (nextTime < 0 || (paneDuration > 0 && nextTime > paneDuration)) {
          reason = 'end';
          break;
        }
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
        const frame = await captureFrameColor(
          paneVideoRef.current, path, nextTime, perfModeRef.current,
        ).catch(() => null);
        if (!frame) {
          reason = 'capture-failed';
          break;
        }
        const step = stepTracker(tracker, frame, {
          searchRadius: Math.round((searchRadius / 854) * frame.width),
          threshold: attempt.threshold,
          gravity,
          dt: frameStep,
        });
        tracker = step.state;
        currentTime = nextTime;
        lastScore = step.score;
        lastEffectiveThreshold = step.effectiveThreshold;
        lastRejectedBy = step.rejectedBy;
        if (runLog.length < 240) runLog.push({ time: nextTime, score: step.score, secondScore: step.secondScore, confidence: step.confidence, status: step.status });
        setTrackDiagnostics({
          frame: Math.round(nextTime * paneFps),
          similarity: step.score,
          confidence: step.confidence,
          radius: step.radiusUsed,
          searchX: step.predictedX / frame.width,
          searchY: step.predictedY / frame.height,
          status: step.status,
        });
        if (step.status === 'gave-up') {
          reason = 'lost';
          break;
        }
        if (step.status === 'lost') {
          lostTimes.push(nextTime);
          setNotice(t('tracks.autoSearching', {
            frame: Math.round(nextTime * paneFps),
          }));
        } else if (step.x !== null && step.y !== null) {
          const point = { x: step.x / frame.width, y: step.y / frame.height };
          // Fill the occlusion gap honestly: interpolated, low confidence.
          if (lostTimes.length > 0) {
            const gap = interpolateGap(
              lastMeasured,
              { time: nextTime, x: point.x, y: point.y },
              lostTimes,
            );
            for (const g of gap) {
              const gapSample = {
                time: g.time,
                point: { x: g.x, y: g.y },
                source: 'interpolated' as const,
                confidence: 0.3,
              };
              updateTrack(track.id, (ct) => upsertSample(ct, gapSample), pane);
            }
            lostTimes.length = 0;
            setNotice(t('tracks.autoReacquired', {
              frame: Math.round(nextTime * paneFps),
              confidence: step.confidence.toFixed(2),
            }));
          } else {
            setNotice(t('tracks.autoProgress', {
              frame: Math.round(nextTime * paneFps),
              confidence: step.confidence.toFixed(2),
            }));
          }
          const sample = {
            time: nextTime,
            point,
            source: 'auto' as const,
            confidence: Math.max(0, Math.min(1, step.confidence)),
          };
          samplesAdded += 1;
          updateTrack(track.id, (ct) => upsertSample(ct, sample), pane);
          lastMeasured = { time: nextTime, x: point.x, y: point.y };
        }
        if (pane === 'A') seekTo(nextTime);
        else seekB(nextTime);
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
        }
        if (samplesAdded > samplesBeforeAttempt || autoCancelRef.current) break;
      }
    } finally {
      autoRunRef.current = false;
      setAutoTracking(false);
      setTrackRunLog(runLog);
      openResultsSection();
      finishTracking(t('measure.trackingDoneSummary', {
        tracks: 1, flights: 0,
        samples: samplesAdded,
        seconds: ((performance.now() - runStartedAt) / 1000).toFixed(1),
      }) + ' ' + t('tracks.autoDone', {
          time: formatTimecode(currentTime).slice(3),
          reason:
            reason === 'interval-end'
              ? t('tracks.reasonIntervalEnd')
              : reason === 'end'
                ? t('tracks.reasonEnd')
              : reason === 'lost'
                ? lastRejectedBy === 'gate'
                  ? t('tracks.reasonLostGate', {
                      similarity: lastScore.toFixed(2),
                    })
                  : t('tracks.reasonLostScore', {
                      similarity: lastScore.toFixed(2),
                      threshold: lastEffectiveThreshold.toFixed(2),
                    })
                : reason === 'capture-failed'
                  ? t('tracks.reasonCaptureFailed')
                  : t('tracks.reasonCancelled'),
        }),
      );
    }
  }, [
    selectedTrack, source, sourceB, autoTracking, templateSize, trackStep, fps,
    fpsB, duration, durationB, matchThreshold, searchRadius, gravityFlight, detectLoopOnly, range,
    pushHistory, updateTrack, seekTo, seekB, t, activePane, openResultsSection, finishTracking,
  ]);


  // --- Automatic detection (YOLO/ONNX, CPU-first) -------------------------
  // One-click curated model download (license shown in UI, checksum
  // verified, cached in IndexedDB) or a local .onnx file. Detection
  // samples frames, associates detections into editable tracks with
  // per-sample confidence, and marks heuristic events as keyframes.

  const ensureDetectSession = useCallback(async (inputSize = detectInputSize): Promise<DetectionSession | null> => {
    if (detectSessionRef.current && detectSessionRef.current.inputSize === inputSize) {
      return detectSessionRef.current;
    }
    if (detectSessionRef.current) {
      await detectSessionRef.current.dispose().catch(() => undefined);
      detectSessionRef.current = null;
    }
    const cached = await loadCachedModel();
    if (!cached) return null;
    const session = await createDetectionSession(
      cached.bytes,
      { name: cached.name, sizeBytes: cached.bytes.length, source: 'cache' },
      perfModeRef.current,
      inputSize,
    );
    detectSessionRef.current = session;
    setDetectModelName(cached.name);
    setDetectProvider(session.provider);
    return session;
  }, [detectInputSize]);

  const detectErrorReason = useCallback((error: unknown): string => {
    const classified = classifyDownloadError(error);
    return classified.code === 'download_cors_or_network'
      ? t('detect.errorCors')
      : classified.code === 'download_http'
        ? t('detect.errorHttp', { status: classified.httpStatus ?? '—' })
        : classified.code === 'model_checksum'
          ? t('detect.errorChecksum')
          : classified.code === 'module_load'
            ? t('detect.errorModuleLoad')
            : classified.code.startsWith('model_')
              ? t('detect.errorInvalidModel')
              : t('detect.errorUnknown');
  }, [t]);

  const downloadRecommendedModel = useCallback(async () => {
    const model = CURATED_MODELS[0];
    if (!model || detectBusy) return;
    setDetectBusy(true);
    setDetectDownloadPct(0);
    try {
      const bytes = await downloadModel(
        model.url,
        model.name,
        (fraction) => setDetectDownloadPct(fraction === null ? null : Math.round(fraction * 100)),
        model.sha256,
      );
      const cachedOk = await cacheModel(model.name, bytes);
      if (!cachedOk) setNotice(t('detect.cacheFailed'));
      await detectSessionRef.current?.dispose().catch(() => undefined);
      detectSessionRef.current = null;
      const session = await createDetectionSession(
        bytes,
        { name: model.name, sizeBytes: bytes.length, source: 'download' },
        perfModeRef.current,
        detectInputSize,
      );
      detectSessionRef.current = session;
      setDetectDownloadFallback(false);
      setDetectModelName(model.name);
      setDetectProvider(session.provider);
      setNotice(t('detect.modelReady', {
        name: model.name,
        size: (bytes.length / 1_000_000).toFixed(1),
        provider: session.provider === 'webgpu' ? t('detect.providerGpu') : t('detect.providerCpu'),
      }));
    } catch (error) {
      const classified = classifyDownloadError(error);
      setDetectDownloadFallback(
        downloadFallbackAction(classified.code, isTauri()) === 'guided-manual',
      );
      setNotice(t('detect.failed', { reason: detectErrorReason(error) }));
    } finally {
      setDetectBusy(false);
      setDetectDownloadPct(null);
    }
  }, [detectBusy, detectInputSize, detectErrorReason, t]);

  const loadLocalModel = useCallback(async (file: File) => {
    setDetectBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const cachedOk = await cacheModel(file.name, bytes);
      if (!cachedOk) setNotice(t('detect.cacheFailed'));
      await detectSessionRef.current?.dispose().catch(() => undefined);
      detectSessionRef.current = null;
      const session = await createDetectionSession(
        bytes,
        { name: file.name, sizeBytes: bytes.length, source: 'file' },
        perfModeRef.current,
        detectInputSize,
      );
      detectSessionRef.current = session;
      setDetectDownloadFallback(false);
      setDetectModelName(file.name);
      setDetectProvider(session.provider);
      setNotice(t('detect.modelReady', {
        name: file.name,
        size: (bytes.length / 1_000_000).toFixed(1),
        provider: session.provider === 'webgpu' ? t('detect.providerGpu') : t('detect.providerCpu'),
      }));
    } catch (error) {
      setNotice(t('detect.failed', { reason: detectErrorReason(error) }));
    } finally {
      setDetectBusy(false);
    }
  }, [detectInputSize, detectErrorReason, t]);

  const runDetection = useCallback(async (overrides?: {
    inputSize?: number; threshold?: number; tiling?: boolean;
    method?: 'yolo' | 'motion' | 'both';
  }) => {
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!paneSource) {
      setNotice(t('detect.needVideo'));
      return;
    }
    if (detectBusy) {
      detectCancelRef.current = true;
      return;
    }
    const method = overrides?.method ?? detectMethod;
    const useYolo = method !== 'motion';
    const useMotion = method !== 'yolo';
    let producedResults = false;
    const runStartedAt = performance.now();
    setTrackingDone(null);
    setDetectBusy(true);
    detectCancelRef.current = false;
    try {
      const plan = inferencePlan({
        method, playerTracks: detectPeople,
        inputSize: overrides?.inputSize ?? detectInputSize,
        tiling: overrides?.tiling ?? detectTiling,
      });
      const session = useYolo ? await ensureDetectSession(plan.inputSize) : null;
      if (useYolo && !session) {
        setNotice(t('detect.needModel'));
        return;
      }
      const paneDuration = pane === 'A' ? duration : durationB;
      const paneFps = pane === 'A' ? fps : fpsB;
      const useRange = detectLoopOnly && pane === 'A' && range !== null;
      const start = useRange ? (range as { start: number }).start : 0;
      const end = useRange ? (range as { end: number }).end : paneDuration;
      const times = sampleTimes(start, end, detectSampleFps);
      if (times.length === 0) {
        setNotice(t('detect.none'));
        return;
      }
      const classes: number[] = [
        ...(detectPeople || useMotion ? [PERSON_CLASS] : []),
        ...(detectBall ? [SPORTS_BALL_CLASS] : []),
      ];
      const path =
        (pane === 'A' ? proxyPathRef.current : proxyPathBRef.current) ??
        paneSource.path ??
        null;
      const videoEl = (pane === 'A' ? videoRef : videoRefB).current;
      (pane === 'A' ? playerRef : playerRefB).current?.pause();
      const frames: FrameDetections[] = [];
      // Motion frames are kept for the background model, bounded:
      // at most 300 evenly strided frames, whatever the range.
      const motionFrames: MotionFrame[] = [];
      const motionStride = Math.max(1, Math.ceil(times.length / 300));
      let totalMs = 0;
      let captureMs = 0;
      let inferences = 0;
      let lastDetections: FrameDetections['detections'] = [];
      for (let i = 0; i < times.length; i++) {
        if (detectCancelRef.current) break;
        const at = times[i] as number;
        const cacheKey = `${paneSource.name}:${at.toFixed(3)}`;
        let frame = frameCacheRef.current.get(cacheKey) ?? null;
        if (!frame) {
          const captureStarted = performance.now();
          if (!path || !isTauri()) {
            if (!videoEl) break;
            await new Promise<void>((resolve) => {
              const done = () => resolve();
              videoEl.addEventListener('seeked', done, { once: true });
              videoEl.currentTime = at;
              window.setTimeout(done, 500);
            });
          }
          frame = await captureFrameRgba(videoEl, path, at, perfModeRef.current)
            .catch(() => null);
          captureMs += performance.now() - captureStarted;
          if (frame) {
            if (frameCacheRef.current.size > 300) frameCacheRef.current.clear();
            frameCacheRef.current.set(cacheKey, frame);
          }
        }
        if (!frame) continue;
        const threshold = overrides?.threshold ?? detectThreshold;
        let detections: FrameDetections['detections'] = [];
        let ms = 0;
        const infer = session !== null && shouldInfer(plan, i, times.length);
        if (session && infer) {
          inferences += plan.tiling ? 4 : 1;
          if (plan.tiling) {
            const merged = [];
            for (const tile of tileRects(frame.width, frame.height)) {
              const crop = new Uint8ClampedArray(tile.width * tile.height * 4);
              for (let y = 0; y < tile.height; y++) {
                const src = ((tile.y + y) * frame.width + tile.x) * 4;
                crop.set(frame.data.subarray(src, src + tile.width * 4), y * tile.width * 4);
              }
              const part = await session.detect(crop, tile.width, tile.height, threshold, classes);
              ms += part.ms;
              merged.push(...offsetTileDetections(part.detections, tile, frame.width, frame.height));
            }
            detections = nonMaxSuppression(merged);
          } else {
            const part = await session.detect(
              frame.data, frame.width, frame.height, threshold, classes,
            );
            detections = part.detections;
            ms = part.ms;
          }
        }
        totalMs += ms;
        if (infer) { lastDetections = detections; frames.push({ time: at, detections }); }
        else detections = lastDetections;
        if (useMotion && i % motionStride === 0) {
          motionFrames.push({
            time: at,
            data: new Uint8ClampedArray(frame.data),
            width: frame.width,
            height: frame.height,
            personBoxes: detections.filter((d) => d.classId === PERSON_CLASS),
          });
        }
        setDetectProgress({ done: i + 1, total: times.length, ms: totalMs / (i + 1) });
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
      producedResults = true;
      if (useYolo) {
        setDetectDiagnostics({
          classes: summarizeDetections(frames, [PERSON_CLASS, SPORTS_BALL_CLASS]),
          frames: frames.length,
        });
      }
      const associated = (useYolo
        ? associateDetections(frames, paneFps, { minSamples: detectMinSamples })
        : []
      ).filter((entry) => detectPeople || entry.classId !== PERSON_CLASS);
      const className = (classId: number) =>
        classId === PERSON_CLASS
          ? t('detect.classNamePerson')
          : classId === SPORTS_BALL_CLASS
            ? t('detect.classNameBall')
            : `class ${classId}`;
      const yoloTracks = detectionTracksToTracks(
        associated,
        (classId, index) => t('detect.trackName', { className: className(classId), index }),
        activeBundle.tracks.length,
      );
      // Motion ball segments, deduplicated against a YOLO ball
      // track that already follows the same flight.
      let motionTracks: Track[] = [];
      let motionMeasured = 0;
      let motionFlights = 0;
      let motionMs = 0;
      if (useMotion) {
        const motionStarted = performance.now();
        const motion = detectBallMotion(motionFrames, paneFps, {
          sensitivity: detectSensitivity,
          minBallPx: detectMinBallPx,
          maxBallPx: detectMaxBallPx,
          minSamples: Math.max(6, detectMinSamples),
        });
        setMotionDiagnostics({
          candidates: motion.diagnostics.candidates,
          frames: motion.diagnostics.frames,
          segments: motion.segments.length,
          inliers: motion.diagnostics.inliers,
          nearMiss: motion.diagnostics.nearMiss,
          rejectedSegments: motion.diagnostics.rejectedSegments,
        });
        const yoloBall = associated.filter((entry) => entry.classId === SPORTS_BALL_CLASS);
        const freshSegments = motion.segments.filter((segment) => {
          const measured = segment.samples.filter((sample) => sample.source === 'auto');
          return !yoloBall.some((entry) => {
            const theirs = entry.samples.filter((sample) => sample.source === 'auto');
            let compared = 0;
            let distance = 0;
            for (const sample of measured) {
              const nearest = theirs.reduce((best, other) =>
                Math.abs(other.time - sample.time) < Math.abs(best.time - sample.time) ? other : best,
              theirs[0] as typeof theirs[number]);
              if (nearest && Math.abs(nearest.time - sample.time) < 0.2) {
                compared += 1;
                distance += Math.hypot(
                  nearest.point.x - sample.point.x,
                  nearest.point.y - sample.point.y,
                );
              }
            }
            return compared >= 3 && distance / compared < 0.03;
          });
        });
        motionFlights = freshSegments.length;
        motionTracks = motionSegmentsToTracks(
          freshSegments,
          (index) => t('detect.motionTrackName', { index }),
        );
        motionMs = performance.now() - motionStarted;
        motionMeasured = freshSegments.reduce(
          (sum, segment) => sum + segment.samples.filter((sample) => sample.source === 'auto').length,
          0,
        );
      }
      // Ball flights first: pinned, selected, ball-only view on,
      // so the maintainer sees the flight before the person crowd.
      setDetectTiming({
        captureMs, inferenceMs: totalMs, motionMs,
        totalMs: performance.now() - runStartedAt, inferences, frames: times.length,
      });
      const newTracks = [...motionTracks, ...yoloTracks];
      if (motionTracks.length > 0) {
        setBallOnlyView(true);
        setFlashTrackId(motionTracks[0]?.id ?? null);
      }
      if (newTracks.length === 0) {
        finishTracking(t('measure.trackingDoneSummary', {
          tracks: 0, flights: 0, samples: 0,
          seconds: ((performance.now() - runStartedAt) / 1000).toFixed(1),
        }) + ' ' + t(useMotion && !useYolo ? 'detect.motionNone' : 'detect.none'));
        return;
      }
      pushHistory(pane);
      updateBundle(pane, (bundle) => ({
        ...bundle,
        tracks: [...bundle.tracks, ...newTracks],
        selectedTrackId: newTracks[0]?.id ?? bundle.selectedTrackId,
      }));
      const events = heuristicEvents([
        ...associated.map((entry, i) => ({
          classId: entry.classId,
          name: yoloTracks[i]?.name ?? '',
          samples: entry.samples,
        })),
        ...motionTracks.map((track) => ({
          classId: SPORTS_BALL_CLASS,
          name: track.name,
          samples: track.samples,
        })),
      ]);
      if (pane === 'A' && events.length > 0) {
        setKeyframes((prev) => {
          let next = prev;
          for (const event of events.slice(0, 50)) {
            next = boundKeyframes(upsertKeyframe(next, {
              id: newKeyframeId(),
              time: event.time,
              comment: t(
                event.kind === 'jump' ? 'detect.eventJump' : 'detect.eventDirection',
                { track: event.trackName },
              ),
            }));
          }
          return next;
        });
      }
      const measured = associated.reduce(
        (sum, entry) => sum + entry.samples.filter((s) => s.source === 'auto').length,
        0,
      ) + motionMeasured;
      finishTracking(t('measure.trackingDoneSummary', {
        tracks: newTracks.length, flights: motionFlights, samples: measured,
        seconds: ((performance.now() - runStartedAt) / 1000).toFixed(1),
      }));
    } catch (error) {
      setNotice(t('detect.failed', { reason: detectErrorReason(error) }));
    } finally {
      setDetectBusy(false);
      setDetectProgress(null);
      if (producedResults) openResultsSection();
    }
  }, [
    activePane, source, sourceB, detectBusy, detectMethod, ensureDetectSession, duration,
    durationB, fps, fpsB, detectLoopOnly, range, detectSampleFps,
    detectPeople, detectBall, detectThreshold, detectTiling, detectMinSamples, detectInputSize,
    detectSensitivity, detectMinBallPx, detectMaxBallPx, activeBundle.tracks.length,
    pushHistory, updateBundle, detectErrorReason, t, openResultsSection, finishTracking,
  ]);

  // --- Phase 9b: style presets, custom tools, KVA import ------------------

  const builtinCustomIds = useMemo(
    () => new Set(builtinCustomTools().map((def) => def.id)),
    [],
  );
  const activeCustomDef =
    customDefs.find((def) => def.id === activeCustomDefId) ?? customDefs[0] ?? null;
  const selectedPlacedCustom =
    activeBundle.customTools.find(
      (placed) => placed.id === activeBundle.selectedCustomToolId,
    ) ?? null;

  const persistPresets = useCallback((next: StylePreset[]) => {
    setPresets(next);
    saveLocalList(PRESETS_KEY, next);
  }, []);

  const applyPreset = useCallback(
    (preset: StylePreset) => {
      setColor(preset.color);
      setLineWidth(preset.lineWidth);
      setOpacity(preset.opacity);
      setDurationOption(preset.durationOption);
      setLabelPattern(preset.labelPattern);
      labelCounterRef.current = 1;
      if (preset.tool) selectTool(preset.tool);
    },
    [selectTool],
  );

  const savePreset = useCallback(
    (name: string, pattern: string) => {
      const preset: StylePreset = {
        id: newPresetId(),
        name,
        tool:
          tool !== 'select' && tool !== 'pan' && tool !== 'eraser' &&
          tool !== 'calibrate' && tool !== 'track' && tool !== 'custom'
            ? tool
            : null,
        color,
        lineWidth,
        opacity,
        labelPattern: pattern,
        durationOption,
      };
      persistPresets(upsertPreset(presets, preset));
      setNotice(t('presets.saved', { name }));
    },
    [tool, color, lineWidth, opacity, durationOption, presets, persistPresets, t],
  );

  const exportPresets = useCallback(() => {
    downloadText('kinetika-presets.json', serializePresets(presets), 'application/json');
  }, [presets]);

  const importPresetsFile = useCallback(
    async (file: File) => {
      const parsed = parsePresetsFile(await file.text());
      if (!parsed) {
        setNotice(t('presets.importFailed'));
        return;
      }
      persistPresets(mergePresets(presets, parsed).presets);
      setNotice(t('presets.imported', { count: parsed.length }));
    },
    [presets, persistPresets, t],
  );

  const persistCustomDefs = useCallback(
    (next: CustomToolDef[]) => {
      setCustomDefs(next);
      saveLocalList(
        CUSTOM_TOOLS_KEY,
        next.filter((def) => !builtinCustomIds.has(def.id)),
      );
    },
    [builtinCustomIds],
  );

  const placeCustomTool = useCallback(
    (definition: CustomToolDef) => {
      setActiveCustomDefId(definition.id);
      setCustomDraftPoints([]);
      selectTool('custom');
    },
    [selectTool],
  );

  const saveCustomDef = useCallback(
    (definition: CustomToolDef) => {
      persistCustomDefs(upsertCustomToolDef(customDefs, definition));
      setCustomEditor(null);
      setNotice(t('customTools.saved', { name: definition.name }));
      placeCustomTool(definition);
    },
    [customDefs, persistCustomDefs, placeCustomTool, t],
  );

  const deletePlacedCustom = useCallback(() => {
    if (!selectedPlacedCustom) return;
    pushHistory(activePane);
    updateBundle(activePane, (bundle) => ({
      ...bundle,
      customTools: bundle.customTools.filter(
        (placed) => placed.id !== selectedPlacedCustom.id,
      ),
      selectedCustomToolId: null,
    }));
  }, [selectedPlacedCustom, pushHistory, activePane, updateBundle]);

  const exportCustomToolsCsv = useCallback(() => {
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    const activeMeta = activePane === 'A' ? meta : metaB;
    downloadText(
      `${base}-custom-tools.csv`,
      customToolsToCsv(
        activeBundle.customTools,
        homography,
        activeMeta.width || 1920,
        activeMeta.height || 1080,
        activeLineScale?.metersPerPixel ?? null,
      ),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.customTools, homography, meta, metaB, activePane, activeLineScale]);

  /** Placed custom tools of a pane resolved with labels, for overlay. */
  const overlayCustomToolsFor = useCallback(
    (pane: PaneId, atTime: number): OverlayCustomTool[] => {
      const bundle = bundleOf(pane);
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      const paneLineScale = pane === 'A' ? lineScaleA : lineScaleB;
      return (bundle.customTools ?? [])
        .filter((placed) => isCustomToolVisibleAt(placed, atTime))
        .map((placed) => {
          const measurements = measureCustomTool(
            placed,
            paneHomography,
            paneMeta.width || 1920,
            paneMeta.height || 1080,
            paneLineScale?.metersPerPixel ?? null,
          );
          const segmentLabels = measurements.filter((m) => m.kind === 'segment');
          const angleLabels = measurements.filter((m) => m.kind === 'angle');
          return {
            id: placed.id,
            name: placed.definition.name,
            color: placed.definition.color,
            lineWidth: placed.definition.lineWidth,
            opacity: placed.definition.opacity,
            selected: placed.id === bundle.selectedCustomToolId,
            points: placed.definition.points.map((point, index) => ({
              name: point.name,
              point: placed.points[index] as Point,
            })),
            segments: placed.definition.segments.flatMap((segment, index) => {
              const from = placedPoint(placed, segment.fromId);
              const to = placedPoint(placed, segment.toId);
              if (!from || !to) return [];
              const m = segmentLabels[index];
              return [{
                from,
                to,
                label: m
                  ? `${m.label} ${m.value.toFixed(m.unit === 'px' ? 0 : 2)} ${m.unit}`
                  : '',
              }];
            }),
            angles: placed.definition.angles.flatMap((angle, index) => {
              const vertex = placedPoint(placed, angle.vertexId);
              const armA = placedPoint(placed, angle.armAId);
              const armB = placedPoint(placed, angle.armBId);
              if (!vertex || !armA || !armB) return [];
              const m = angleLabels[index];
              return [{
                vertex,
                armA,
                armB,
                label: m ? `${m.label} ${m.value.toFixed(1)}°` : '',
              }];
            }),
          };
        });
    },
    [bundleOf, meta, metaB, homographyA, homographyB, lineScaleA, lineScaleB],
  );

  const openKvaFile = useCallback(
    async (file: File) => {
      const result = parseKva(
        await file.text(),
        activePane === 'A' ? fps : fpsB,
      );
      if (!result) {
        setNotice(t('kva.failed'));
        return;
      }
      setKvaReport({ result, fileName: file.name });
    },
    [activePane, fps, fpsB, t],
  );

  const csvInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);

  const importCsvTrack = useCallback(
    async (file: File) => {
      const metaForPane = activePane === 'A' ? meta : metaB;
      const result = parseCsvTrack(
        await file.text(),
        metaForPane
          ? { width: metaForPane.width, height: metaForPane.height }
          : undefined,
      );
      if (result.samples.length === 0) {
        setNotice(t('import.csvFailed'));
        return;
      }
      pushHistory(activePane);
      const count = activeBundle.tracks.length;
      const track = {
        ...emptyTrack(
          file.name.replace(/\.csv$/i, ''),
          activePalette[count % activePalette.length] as string,
        ),
        samples: result.samples,
      };
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        tracks: [...bundle.tracks, track],
        selectedTrackId: track.id,
      }));
      setNotice(
        t('import.csvDone', {
          count: result.samples.length,
          note: result.normalizedFromPixels ? t('import.csvPixels') : '',
        }),
      );
    },
    [activePane, meta, metaB, pushHistory, activeBundle.tracks.length, activePalette, updateBundle, t],
  );

  const importSrt = useCallback(
    async (file: File) => {
      const cues = parseSrt(await file.text());
      if (cues.length === 0) {
        setNotice(t('import.srtFailed'));
        return;
      }
      pushHistory('A');
      setKeyframes((prev) =>
        boundKeyframes(
          cues.reduce(
            (acc, cue) =>
              upsertKeyframe(acc, {
                id: newKeyframeId(),
                time: cue.time,
                comment: cue.text,
              }),
            prev,
          ),
        ),
      );
      setNotice(t('import.srtDone', { count: cues.length }));
    },
    [pushHistory, t],
  );

  const applyKva = useCallback(
    (replace: boolean) => {
      if (!kvaReport) return;
      const { result } = kvaReport;
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => {
        const base = replace
          ? {
              ...bundle,
              annotations: [],
              tracks: [],
              angles: [],
              segments: [],
              customTools: [],
              calibration: [],
              calibrationMode: 'none' as CalibrationMode,
              lineCalibration: null,
              planeOrientation: 0 as PlaneOrientation,
              selectedId: null,
              selectedTrackId: null,
              selectedAngleId: null,
              selectedSegmentId: null,
              selectedCustomToolId: null,
              lens: null,
              imageOverlays: [],
              cameraMotion: null,
            }
          : bundle;
        return {
          ...base,
          annotations: [...base.annotations, ...result.annotations],
          tracks: [...base.tracks, ...result.tracks],
          customTools: [...(base.customTools ?? []), ...result.customTools],
          ...(result.plane
            ? {
                calibration: result.calibration,
                calibrationMode: 'plane' as CalibrationMode,
                presetId: result.plane.presetId,
                planeWidth: result.plane.width,
                planeHeight: result.plane.height,
                planeOrientation: result.plane.orientation ?? 0,
              }
            : result.lineCalibration
              ? {
                  lineCalibration: result.lineCalibration,
                  calibrationMode: 'line' as CalibrationMode,
                }
              : {}),
        };
      });
      if (activePane === 'A' && result.keyframes.length > 0) {
        setKeyframes((prev) =>
          boundKeyframes(
            replace ? result.keyframes : [...prev, ...result.keyframes],
          ),
        );
      }
      setKvaReport(null);
      setNotice(t('kva.done'));
    },
    [kvaReport, pushHistory, activePane, updateBundle, t],
  );

  const onOverlayDown = useCallback(
    (pane: PaneId, point: Point) => {
      const paneSource = pane === 'A' ? source : sourceB;
      if (!paneSource) return;
      if (pane !== activePane) setActivePane(pane);
      const bundle = bundleOf(pane);
      const paneAspect = pane === 'A' ? aspectA : aspectB;
      const paneVisible = pane === 'A' ? visibleA : visibleB;
      const paneTargets = calibrationTargets(planeOf(bundle));
      if (tool === 'pan') return;
      if (tool === 'track') {
        recordTrackSample(point, pane);
        return;
      }
      if (tool === 'calibrate') {
        if (bundle.calibrationMode === 'none') return;
        if (bundle.calibrationMode === 'line') {
          const line = bundle.lineCalibration;
          if (!line) {
            pushHistory(pane);
            updateBundle(pane, (current) => ({
              ...current,
              lineCalibration: { a: point, b: point, meters: 1 },
            }));
            return;
          }
          const distA = Math.hypot(line.a.x - point.x, (line.a.y - point.y) / paneAspect);
          const distB = Math.hypot(line.b.x - point.x, (line.b.y - point.y) / paneAspect);
          const coincident =
            Math.hypot(line.a.x - line.b.x, (line.a.y - line.b.y) / paneAspect) < 1e-6;
          pushHistory(pane);
          if (coincident) {
            updateBundle(pane, (current) => ({
              ...current,
              lineCalibration: current.lineCalibration
                ? { ...current.lineCalibration, b: point }
                : current.lineCalibration,
            }));
            dragRef.current = { kind: 'lineCalibration', endpoint: 'b', pane };
            return;
          }
          const endpoint = distA <= distB ? 'a' : 'b';
          if (Math.min(distA, distB) < 0.025) {
            dragRef.current = { kind: 'lineCalibration', endpoint, pane };
          } else {
            updateBundle(pane, (current) => ({
              ...current,
              lineCalibration: current.lineCalibration
                ? { ...current.lineCalibration, [endpoint]: point }
                : current.lineCalibration,
            }));
            dragRef.current = { kind: 'lineCalibration', endpoint, pane };
          }
          return;
        }
        const handleIndex = bundle.calibration.findIndex(
          (c) => Math.hypot(c.image.x - point.x, (c.image.y - point.y) / paneAspect) < 0.025,
        );
        if (handleIndex >= 0) {
          pushHistory(pane);
          setSelectedCalibration({ pane, index: handleIndex });
          dragRef.current = { kind: 'calibration', index: handleIndex, pane };
          return;
        }
        const pending = pendingAnchor?.pane === pane ? pendingAnchor.anchor : null;
        if (pending) {
          pushHistory(pane);
          updateBundle(pane, (current) => ({
            ...current,
            calibration: [
              ...current.calibration.filter((c) => c.targetId !== pending.id),
              { targetId: pending.id, image: point, plane: pending.plane },
            ],
          }));
          setPendingAnchor(null);
          return;
        }
        const placedIds = new Set(bundle.calibration.map((c) => c.targetId));
        const target = paneTargets.find((item) => !placedIds.has(item.id));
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
      // Placed custom tools: point hit first, then segment hit.
      const customHit = (() => {
        const placed = (bundle.customTools ?? []).filter((entry) =>
          isCustomToolVisibleAt(entry, timeOf(pane)),
        );
        for (const entry of placed) {
          const index = entry.points.findIndex(
            (pt) =>
              Math.hypot(pt.x - point.x, (pt.y - point.y) / paneAspect) < 0.025,
          );
          if (index >= 0) return { entry, pointIndex: index };
        }
        for (const entry of placed) {
          for (const segment of entry.definition.segments) {
            const from = placedPoint(entry, segment.fromId);
            const to = placedPoint(entry, segment.toId);
            if (!from || !to) continue;
            const dx = to.x - from.x;
            const dy = (to.y - from.y) / paneAspect;
            const lengthSq = dx * dx + dy * dy;
            const ratio =
              lengthSq === 0
                ? 0
                : Math.max(
                    0,
                    Math.min(
                      1,
                      ((point.x - from.x) * dx +
                        ((point.y - from.y) / paneAspect) * dy) /
                        lengthSq,
                    ),
                  );
            const closest = {
              x: from.x + ratio * dx,
              y: from.y + ratio * (to.y - from.y),
            };
            if (
              Math.hypot(
                closest.x - point.x,
                (closest.y - point.y) / paneAspect,
              ) < 0.02
            ) {
              return { entry, pointIndex: -1 };
            }
          }
        }
        return null;
      })();
      if (tool === 'select') {
        if (customHit) {
          updateBundle(pane, (current) => ({
            ...current,
            selectedId: null,
            selectedCustomToolId: customHit.entry.id,
          }));
          pushHistory(pane);
          dragRef.current =
            customHit.pointIndex >= 0
              ? {
                  kind: 'customPoint',
                  id: customHit.entry.id,
                  index: customHit.pointIndex,
                  pane,
                }
              : {
                  kind: 'customTool',
                  id: customHit.entry.id,
                  last: point,
                  pane,
                };
          return;
        }
        const hit = hitTestAnnotation(paneVisible, point, 0.025, paneAspect);
        updateBundle(pane, (current) => ({
          ...current,
          selectedId: hit?.id ?? null,
          selectedCustomToolId: null,
        }));
        if (hit) {
          pushHistory(pane);
          const pointIndex = nearestPointIndex(hit, point, 0.025, paneAspect);
          dragRef.current =
            pointIndex >= 0 && hit.type !== 'freehand' && hit.type !== 'polygon'
              ? { kind: 'point', id: hit.id, index: pointIndex, pane }
              : { kind: 'annotation', id: hit.id, last: point, pane };
        }
        return;
      }
      if (tool === 'eraser') {
        if (customHit) {
          pushHistory(pane);
          updateBundle(pane, (current) => ({
            ...current,
            customTools: current.customTools.filter(
              (entry) => entry.id !== customHit.entry.id,
            ),
            selectedCustomToolId:
              current.selectedCustomToolId === customHit.entry.id
                ? null
                : current.selectedCustomToolId,
          }));
          return;
        }
        const hit = hitTestAnnotation(paneVisible, point, 0.025, paneAspect);
        if (hit) deleteAnnotation(hit.id, pane);
        return;
      }
      if (tool === 'custom') {
        if (!activeCustomDef) return;
        const next = [...customDraftPoints, point];
        if (next.length >= activeCustomDef.points.length) {
          pushHistory(pane);
          const paneTime = timeOf(pane);
          const placed: PlacedCustomTool = {
            id: newCustomToolId('placed'),
            definition: activeCustomDef,
            points: next,
            time: paneTime,
            endTime:
              durationOption === 'always'
                ? null
                : paneTime + Number(durationOption),
          };
          updateBundle(pane, (current) => ({
            ...current,
            customTools: [...(current.customTools ?? []), placed],
            selectedCustomToolId: placed.id,
            selectedId: null,
          }));
          setCustomDraftPoints([]);
        } else {
          setCustomDraftPoints(next);
        }
        return;
      }
      if (tool === 'freehand') {
        dragRef.current = { kind: 'freehand', pane };
        setDraftPoints([point]);
        return;
      }
      if (tool === 'ellipse' || tool === 'rectangle' || tool === 'spotlight' || tool === 'grid') {
        dragRef.current = { kind: 'shape', tool, start: point, pane };
        setDraftPoints([point]);
        return;
      }
      if (tool === 'polygon') {
        const first = draftPoints[0];
        if (
          first && draftPoints.length >= 3 &&
          Math.hypot(point.x - first.x, (point.y - first.y) / paneAspect) < 0.02
        ) {
          finishAnnotation('polygon', draftPoints, pane);
          return;
        }
        setDraftPoints([...draftPoints, point]);
        return;
      }
      const next = [...draftPoints, point];
      if (next.length >= TOOL_POINT_COUNT[tool]) {
        finishAnnotation(tool, next, pane);
      } else {
        setDraftPoints(next);
      }
    },
    [source, sourceB, activePane, bundleOf, aspectA, aspectB, visibleA, visibleB, tool, draftPoints, finishAnnotation, deleteAnnotation, pushHistory, recordTrackSample, updateBundle, activeCustomDef, customDraftPoints, durationOption, timeOf, pendingAnchor],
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
      } else if (drag.kind === 'lineCalibration') {
        updateBundle(pane, (bundle) => ({
          ...bundle,
          lineCalibration: bundle.lineCalibration
            ? { ...bundle.lineCalibration, [drag.endpoint]: point }
            : bundle.lineCalibration,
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
      } else if (drag.kind === 'customPoint') {
        updateBundle(pane, (bundle) => ({
          ...bundle,
          customTools: bundle.customTools.map((entry) =>
            entry.id === drag.id
              ? {
                  ...entry,
                  points: entry.points.map((pt, i) =>
                    i === drag.index ? point : pt,
                  ),
                }
              : entry,
          ),
        }));
      } else if (drag.kind === 'customTool') {
        const dx = point.x - drag.last.x;
        const dy = point.y - drag.last.y;
        drag.last = point;
        updateBundle(pane, (bundle) => ({
          ...bundle,
          customTools: bundle.customTools.map((entry) =>
            entry.id === drag.id
              ? translatePlacedCustomTool(entry, dx, dy)
              : entry,
          ),
        }));
      } else if (drag.kind === 'shape') {
        setDraftPoints([drag.start, point]);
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
    if (dragRef.current?.kind === 'shape') {
      const { tool: shapeTool, start, pane } = dragRef.current;
      const end = draftPoints[1];
      if (
        end &&
        (Math.abs(end.x - start.x) > 0.005 || Math.abs(end.y - start.y) > 0.005)
      ) {
        finishAnnotation(shapeTool, [start, end], pane);
      } else {
        setDraftPoints([]);
      }
    }
    if (dragRef.current?.kind === 'freehand') {
      if (draftPoints.length >= 2) {
        finishAnnotation('freehand', draftPoints, dragRef.current.pane);
      } else setDraftPoints([]);
    }
    dragRef.current = null;
  }, [draftPoints, finishAnnotation]);

  // --- Phase 6a: pane pointer input through the view transform -----------
  // The pane element receives pointer events; screen positions map back
  // to normalized video coordinates with the inverse transform, so
  // drawing/tracking/calibration stay exact under zoom/pan/mirror/rotate.
  const paneVideoPoint = useCallback(
    (pane: PaneId, e: React.PointerEvent<HTMLElement>): Point => {
      const rect = e.currentTarget.getBoundingClientRect();
      const panePoint = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const box = { width: rect.width, height: rect.height };
      if (tool === 'calibrate' && pane === activePane) {
        // Calibration margin view: coordinates may leave the frame
        // (court corner outside the shot) and must not clamp.
        return paneToVideo(calibrationView(viewRef.current[pane]), box, panePoint);
      }
      return paneToVideoClamped(viewRef.current[pane], box, panePoint);
    },
    [tool, activePane],
  );

  const onPanePointerDown = (pane: PaneId) => (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.pane-label')) return;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!paneSource) return;
    if (pane !== activePane) setActivePane(pane);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'pan' || e.altKey || e.button === 1) {
      e.preventDefault();
      panDragRef.current = { pane, lastX: e.clientX, lastY: e.clientY };
      return;
    }
    if (e.button !== 0) return;
    onOverlayDown(pane, paneVideoPoint(pane, e));
  };

  const onPanePointerMove = (pane: PaneId) => (e: React.PointerEvent<HTMLDivElement>) => {
    const panDrag = panDragRef.current;
    if (panDrag && panDrag.pane === pane) {
      const rect = e.currentTarget.getBoundingClientRect();
      const dx = e.clientX - panDrag.lastX;
      const dy = e.clientY - panDrag.lastY;
      panDrag.lastX = e.clientX;
      panDrag.lastY = e.clientY;
      updateView(pane, (view) =>
        panBy(view, { width: rect.width, height: rect.height }, dx, dy),
      );
      return;
    }
    onOverlayMove(pane, paneVideoPoint(pane, e), e.buttons);
  };

  const onPanePointerUp = (pane: PaneId) => () => {
    if (panDragRef.current?.pane === pane) {
      panDragRef.current = null;
      return;
    }
    onOverlayUp();
  };

  // Mouse wheel zooms at the cursor (non-passive so the page never
  // scrolls); works in every mode without stealing drawing clicks.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      const paneEl = (e.target as HTMLElement).closest<HTMLElement>('[data-pane]');
      if (!paneEl) return;
      const pane = paneEl.dataset.pane as PaneId;
      if (pane === 'B' && !sourceBRef.current) return;
      if (pane === 'A' && !sourceRef.current) return;
      e.preventDefault();
      if (sourceBRef.current) setActivePane(pane);
      const rect = paneEl.getBoundingClientRect();
      const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const factor = Math.exp(-e.deltaY * 0.0016);
      updateView(pane, (view) =>
        zoomAt(view, { width: rect.width, height: rect.height }, anchor, factor),
      );
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [updateView]);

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
        calibrationMode: 'plane',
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
        // Keep the preset: court markings keep regulation offsets
        // anchored to centre/edges at the edited size (courts.ts).
        calibration: [],
        calibrationMode: 'plane',
      }));
    },
    [activeBundle.planeWidth, activeBundle.planeHeight, pushHistory, activePane, updateBundle],
  );

  /**
   * Rotate the court 90 degrees in the image (camera behind the
   * baseline: long axis vertical). Existing calibration points keep
   * their image positions; their plane coordinates are remapped so
   * the fit and all measured distances stay valid. Undoable.
   */
  const rotateCourt = useCallback(() => {
    pushHistory(activePane);
    setPendingAnchor(null);
    updateBundle(activePane, (bundle) => {
      const from = bundle.planeOrientation ?? 0;
      const to = nextOrientation(from);
      const spec = { width: bundle.planeWidth, height: bundle.planeHeight };
      return {
        ...bundle,
        planeOrientation: to,
        calibrationMode: 'plane',
        calibration: bundle.calibration.map((point) => ({
          ...point,
          plane: remapPlanePoint(point.plane, spec, from, to),
        })),
      };
    });
  }, [pushHistory, activePane, updateBundle]);

  const saveProject = useCallback(() => {
    const base = (source?.name ?? 'kinetika').replace(/\.[^.]+$/, '');
    const text = serializeProject(currentProject());
    if (!isTauri() && fileAccessSupported()) {
      void saveTextFileAccess(`${base}.kinetika.json`, text).then((saved) => {
        if (!saved) downloadText(`${base}.kinetika.json`, text, 'application/json');
      });
    } else {
      downloadText(`${base}.kinetika.json`, text, 'application/json');
    }
    saveAnalysisSnapshot(
      'project',
      `project:${`${base}.kinetika.json`.toLowerCase()}`,
      text,
    );
    void libraryThumbnail(frameOverlay, videoRef.current).then((thumbnail) => {
      setRecentProjects((prev) =>
        upsertRecentProject(prev, {
          name: `${base}.kinetika.json`,
          videoName: source?.name ?? '',
          thumbnail,
          lastOpenedAt: Date.now(),
        }),
      );
    });
  }, [source, currentProject, libraryThumbnail, frameOverlay]);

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
        activePane === 'A' ? keyframes : [],
        activeLineScale?.metersPerPixel ?? null,
      ),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.annotations, homography, meta, metaB, activePane, keyframes, activeLineScale]);

  const exportTracksCsv = useCallback(() => {
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    downloadText(
      `${base}-tracks.csv`,
      tracksToCsv(
        activeBundle.tracks,
        homography,
        activePane === 'A' ? fps : fpsB,
        smoothingWindow,
        activeLineScaleOptions,
        plane,
      ),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.tracks, homography, fps, fpsB, smoothingWindow, activePane, activeLineScaleOptions, plane]);


  const exportAnglesCsv = useCallback(() => {
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    const activeMeta = activePane === 'A' ? meta : metaB;
    downloadText(
      `${base}-angles.csv`,
      anglesToCsv(activeBundle.angles, activeBundle.tracks, homography,
        activePane === 'A' ? fps : fpsB, {
          smoothingWindow,
          imageWidth: activeMeta.width || 1920,
          imageHeight: activeMeta.height || 1080,
          planeSize: plane,
        }),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.angles, activeBundle.tracks, homography, meta, metaB, fps, fpsB, smoothingWindow, activePane, plane]);

  const exportSegmentsCsv = useCallback(() => {
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    const activeMeta = activePane === 'A' ? meta : metaB;
    downloadText(
      `${base}-segments.csv`,
      segmentsToCsv(activeBundle.segments, activeBundle.tracks, homography,
        activePane === 'A' ? fps : fpsB, {
          smoothingWindow,
          imageWidth: activeMeta.width || 1920,
          imageHeight: activeMeta.height || 1080,
          lineMetersPerPixel: activeLineScale?.metersPerPixel ?? null,
          planeSize: plane,
        }),
      'text/csv',
    );
  }, [source, sourceB, activeBundle.segments, activeBundle.tracks, homography, meta, metaB, fps, fpsB, smoothingWindow, activePane, activeLineScale, plane]);

  // --- Phase 7a: image / document / spreadsheet export ---------------------
  // Frame and sequence act on the active pane; keyframes, contact sheet
  // and report use video A (keyframes live on its timeline). The view
  // transform and brightness/contrast are not baked in (see
  // platform/exportImage.ts).

  /** Overlay scene for one pane at one instant, export-flavored. */
  const exportScene = useCallback(
    (pane: PaneId, atTime: number): OverlayScene => {
      const bundle = bundleOf(pane);
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      const paneLineScale = pane === 'A' ? lineScaleA : lineScaleB;
      const labelFor = (annotation: Annotation): string => {
        const measurement = measureAnnotation(
          annotation, paneHomography, paneMeta.width || 1920, paneMeta.height || 1080,
          paneLineScale?.metersPerPixel ?? null,
        );
        if (!measurement) return '';
        const digits = measurement.unit === 'px' ? 0 : 2;
        return measurement.secondaryValue !== undefined
          ? `${measurement.value.toFixed(digits)} x ${measurement.secondaryValue.toFixed(digits)} ${measurement.unit}`
          : `${measurement.value.toFixed(digits)} ${measurement.unit}`;
      };
      const motionOffset = motionOffsetFor(bundle, atTime);
      return {
        annotations: visibleAnnotations(bundle.annotations, atTime).map((a) => ({
          ...a,
          points: a.points.map((point) => shiftPoint(point, motionOffset)),
          displayLabel: labelFor(a) || undefined,
        })),
        imageOverlays: resolvedOverlaysFor(bundle, atTime, paneMeta.width || 1280),
        metronome: metronomeScene(atTime),
        lensGrid: bundle.lens?.enabled ? { k1: bundle.lens.k1, k2: bundle.lens.k2 } : null,
        draft: null,
        selectedId: null,
        calibration: [],
        calibrating: false,
        showGrid,
        showMarkings,
        markingOpacity,
        plane: planeOf(bundle),
        planeOrientation: bundle.planeOrientation ?? 0,
        preset: planePreset(bundle.presetId),
        planeToImage: paneHomography ? invertHomography(paneHomography) : null,
        cursor: null,
        tracks: bundle.tracks.map((track) => {
          const mode = effectiveVisibilityMode(track, globalTrackVisibility);
          return {
            ...track,
            visible: mode !== 'hidden',
            samples: visibleSamplesForMode(track.samples, mode, {
              time: atTime,
              interval: range,
            }).map((sample) => ({
              ...sample,
              point: shiftPoint(sample.point, motionOffsetFor(bundle, sample.time)),
            })),
          };
        }),
        trackedAngles: overlayAnglesFor(pane, atTime),
        segments: overlaySegmentsFor(pane, atTime),
        customTools: overlayCustomToolsFor(pane, atTime),
        centerOfMass: overlayComFor(pane, atTime),
        lineMetersPerPixel: paneLineScale?.metersPerPixel ?? null,
        selectedTrackId: null,
        time: atTime,
        trailSeconds,
        speedColor,
        smoothingWindow,
        homography: paneHomography,
        dataOverlay: {
          ...dataOverlay,
          hudText: t('overlay.hudText', {
            tracks: bundle.tracks.filter((track) => track.visible).length,
            samples: bundle.tracks.reduce((n, track) => n + track.samples.length, 0),
            ball: bundle.tracks.filter((track) => track.kind === 'ball').length,
          }),
          planeSpeedUnit: 'm/s',
          imageSpeedUnit: t('overlay.imageSpeedUnit'),
        },
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bundleOf, meta, metaB, homographyA, homographyB, lineScaleA, lineScaleB, showGrid, showMarkings, markingOpacity, trailSeconds, speedColor, smoothingWindow, dataOverlay, t, overlayAnglesFor, overlaySegmentsFor, overlayComFor, overlayCustomToolsFor, motionOffsetFor, resolvedOverlaysFor, metronomeScene],
  );

  /**
   * Capture one annotated frame canvas. Desktop: frame-accurate
   * FFmpeg still from the original file at native resolution. Web:
   * seek the video element (the caller restores the playhead).
   */
  const captureExportFrame = useCallback(
    async (
      pane: PaneId,
      atTime: number,
      options: {
        targetWidth?: number;
        targetHeight?: number;
        caption?: string;
        captionTimecode?: string;
      } = {},
    ): Promise<HTMLCanvasElement | null> => {
      const paneSource = pane === 'A' ? sourceRef.current : sourceBRef.current;
      if (!paneSource) return null;
      const scene = exportScene(pane, atTime);
      if (paneSource.path && isTauri()) {
        // Engine still on the original path, one retry: a single
        // transient FFmpeg/seek failure must not kill a long export.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const frame = await extractFrame(
              paneSource.path,
              atTime * 1000,
              options.targetWidth ?? 3840,
              perfModeRef.current,
              deinterlaceRef.current[pane],
            );
            if (frame) {
              const image = await loadImage(
                `data:${frame.mimeType};base64,${frame.jpegBase64}`,
              );
              if (image) {
                lastCaptureErrorRef.current = '';
                const rendered = renderAnnotatedFrame(
                  image, image.naturalWidth, image.naturalHeight, scene,
                  3840, options,
                );
                return rendered
                  ? undistortCanvas(rendered, bundleOf(pane).lens)
                  : null;
              }
              lastCaptureErrorRef.current = 'still image decode failed';
            } else {
              lastCaptureErrorRef.current = 'engine returned no frame';
            }
          } catch (e) {
            lastCaptureErrorRef.current = String(e);
          }
        }
        // Fall through to the video element capture.
      }
      const video = pane === 'A' ? videoRef.current : videoRefB.current;
      if (!video || video.videoWidth === 0) {
        if (!lastCaptureErrorRef.current) {
          lastCaptureErrorRef.current = 'video element has no frame';
        }
        return null;
      }
      if (Math.abs(video.currentTime - atTime) > 0.002 || video.readyState < 2) {
        const seeked = new Promise<boolean>((resolve) => {
          const timer = window.setTimeout(() => resolve(false), 4000);
          video.addEventListener(
            'seeked',
            () => {
              window.clearTimeout(timer);
              resolve(true);
            },
            { once: true },
          );
        });
        video.currentTime = atTime;
        if (!(await seeked)) {
          // Firefox may not fire 'seeked' for tiny seeks; if the
          // frame is actually present, use it instead of failing.
          if (
            video.readyState < 2 ||
            Math.abs(video.currentTime - atTime) > 0.25
          ) {
            lastCaptureErrorRef.current = 'seek timed out';
            return null;
          }
        }
        // Let the compositor present the seeked frame.
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      }
      try {
        const rendered = renderAnnotatedFrame(
          video, video.videoWidth, video.videoHeight, scene, 3840, options,
        );
        return rendered ? undistortCanvas(rendered, bundleOf(pane).lens) : null;
      } catch {
        return null; // tainted canvas / no frame
      }
    },
    [exportScene, bundleOf],
  );

  /**
   * Run a multi-frame export: pause playback, report progress, honor
   * cancellation between frames, restore the playhead afterwards.
   */
  const runExport = useCallback(
    async (
      total: number,
      job: (report: (done: number) => void) => Promise<boolean>,
    ): Promise<boolean> => {
      const wasPlaying = playerRef.current?.getState().playing ?? false;
      const restoreTime = playerRef.current?.getState().time ?? time;
      const restoreTimeB = playerRefB.current?.getState().time ?? timeB;
      playerRef.current?.pause();
      playerRefB.current?.pause();
      setPlaying(false);
      exportCancelRef.current = false;
      setExportProgress({ done: 0, total });
      setError(null);
      try {
        return await job((done) => setExportProgress({ done, total }));
      } finally {
        setExportProgress(null);
        seekTo(restoreTime);
        if (!linkedRef.current && sourceBRef.current) seekB(restoreTimeB);
        if (wasPlaying) void playerRef.current?.play().catch(() => undefined);
      }
    },
    [time, timeB, seekTo, seekB],
  );

  const exportFrame = useCallback(async () => {
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!paneSource || exportProgress) return;
    const atTime = pane === 'A' ? time : timeB;
    const ok = await runExport(1, async (report) => {
      const canvas = await captureExportFrame(pane, atTime);
      if (!canvas) return false;
      const bytes = await canvasToBytes(canvas, exportFormat);
      if (!bytes) return false;
      const name = exportFilename(
        paneSource.name, `frame-${filenameTimecode(atTime)}`,
        exportFormat === 'png' ? 'png' : 'jpg', new Date(),
      );
      downloadBytes(name, bytes, exportFormat === 'png' ? 'image/png' : 'image/jpeg');
      report(1);
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'frame image', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [activePane, source, sourceB, time, timeB, exportProgress, runExport, captureExportFrame, exportFormat, t]);

  /** Annotated canvases for every keyframe (pane A), in time order. */
  const captureKeyframeCanvases = useCallback(
    async (
      report: (done: number) => void,
    ): Promise<{ keyframe: Keyframe; canvas: HTMLCanvasElement | null }[]> => {
      const sorted = sortKeyframes(keyframes);
      const results: { keyframe: Keyframe; canvas: HTMLCanvasElement | null }[] = [];
      for (const [index, keyframe] of sorted.entries()) {
        if (exportCancelRef.current) break;
        let canvas = await captureExportFrame('A', keyframe.time);
        if (!canvas && keyframe.thumbnail) {
          const image = await loadImage(keyframe.thumbnail);
          if (image) {
            canvas = renderAnnotatedFrame(
              image, image.naturalWidth, image.naturalHeight,
              exportScene('A', keyframe.time),
            );
          }
        }
        results.push({ keyframe, canvas });
        report(index + 1);
      }
      return results;
    },
    [keyframes, captureExportFrame, exportScene],
  );

  const exportKeyframesZip = useCallback(async () => {
    if (!source || keyframes.length === 0 || exportProgress) return;
    const ok = await runExport(keyframes.length, async (report) => {
      const captured = await captureKeyframeCanvases(report);
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      const entries: { name: string; data: Uint8Array }[] = [];
      for (const [index, { keyframe, canvas }] of captured.entries()) {
        if (!canvas) continue;
        const bytes = await canvasToBytes(canvas, exportFormat);
        if (!bytes) continue;
        entries.push({
          name:
            `keyframe-${String(index + 1).padStart(3, '0')}` +
            `-${filenameTimecode(keyframe.time)}.${exportFormat === 'png' ? 'png' : 'jpg'}`,
          data: bytes,
        });
      }
      if (entries.length === 0) return false;
      const name = exportFilename(source.name, 'keyframes', 'zip', new Date());
      downloadBytes(name, buildZip(entries), 'application/zip');
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'keyframe ZIP', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [source, keyframes, exportProgress, runExport, captureKeyframeCanvases, exportFormat, t]);

  const exportContactSheet = useCallback(async () => {
    if (!source || keyframes.length === 0 || exportProgress) return;
    const ok = await runExport(keyframes.length, async (report) => {
      const captured = await captureKeyframeCanvases(report);
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      const sheet = renderContactSheet(
        `${t('export.reportTitle')} - ${source.name}`,
        captured.map(({ keyframe, canvas }) => ({
          frame: canvas,
          timecode: formatTimecode(keyframe.time),
          comment: keyframe.comment,
        })),
        aspectA,
      );
      if (!sheet) return false;
      const bytes = await canvasToBytes(sheet, 'png');
      if (!bytes) return false;
      const name = exportFilename(source.name, 'contact-sheet', 'png', new Date());
      downloadBytes(name, bytes, 'image/png');
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'contact sheet', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [source, keyframes, exportProgress, runExport, captureKeyframeCanvases, aspectA, t]);

  const exportReport = useCallback(async () => {
    if (!source || exportProgress) return;
    const ok = await runExport(Math.max(1, keyframes.length), async (report) => {
      const captured = await captureKeyframeCanvases(report);
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      const reportKeyframes: ReportKeyframe[] = [];
      for (const { keyframe, canvas } of captured) {
        // Report images are JPEG at most 1024 px wide (bounded PDF).
        let jpeg: Uint8Array | null = null;
        let pixelWidth = 0;
        let pixelHeight = 0;
        if (canvas) {
          const scale = Math.min(1, 1024 / canvas.width);
          const small = document.createElement('canvas');
          small.width = Math.max(2, Math.round(canvas.width * scale));
          small.height = Math.max(2, Math.round(canvas.height * scale));
          small.getContext('2d')?.drawImage(canvas, 0, 0, small.width, small.height);
          jpeg = await canvasToBytes(small, 'jpeg', 0.82);
          pixelWidth = small.width;
          pixelHeight = small.height;
        }
        reportKeyframes.push({
          timecode: formatTimecode(keyframe.time),
          comment: keyframe.comment,
          jpeg,
          pixelWidth,
          pixelHeight,
        });
      }
      const bundle = bundleOf('A');
      const annotationRows = [...bundle.annotations]
        .sort((a, b) => a.time - b.time)
        .map((annotation) => {
          const measurement = measureAnnotation(
            annotation, homographyA, meta.width || 1920, meta.height || 1080,
            lineScaleA?.metersPerPixel ?? null,
          );
          const digits = measurement?.unit === 'px' ? 0 : 2;
          return {
            timecode: formatTimecode(annotation.time),
            typeLabel: t(`annotations.type.${annotation.type}` as TranslationKey),
            label: annotation.text ?? '',
            measurement: measurement
              ? measurement.secondaryValue !== undefined
                ? `${measurement.value.toFixed(digits)} x ${measurement.secondaryValue.toFixed(digits)} ${measurement.unit}`
                : `${measurement.value.toFixed(digits)} ${measurement.unit}`
              : '',
          };
        });
      const now = new Date();
      const pages = layoutReport({
        videoName: source.name,
        dateText: now.toLocaleString(language === 'it' ? 'it-IT' : 'en-GB'),
        metaText:
          meta.width > 0
            ? `${meta.width}x${meta.height} - ${formatDuration(duration)} - ${formatFps(fps)} fps`
            : '',
        keyframes: reportKeyframes,
        annotations: annotationRows,
        tracks: summarizeTracks(bundle.tracks, homographyA, smoothingWindow,
          lineScaleA
            ? {
                metersPerPixel: lineScaleA.metersPerPixel,
                imageWidth: meta.width || 1920,
                imageHeight: meta.height || 1080,
              }
            : null, planeA),
        labels: {
          title: t('export.reportTitle'),
          video: t('export.reportVideo'),
          date: t('export.reportDate'),
          keyframesTitle: t('export.reportKeyframes'),
          noKeyframes: t('export.reportNoKeyframes'),
          imageUnavailable: t('export.reportImageUnavailable'),
          annotationsTitle: t('export.reportAnnotations'),
          noAnnotations: t('export.reportNoAnnotations'),
          tracksTitle: t('export.reportTracks'),
          noTracks: t('export.reportNoTracks'),
          trackLine: (summary) =>
            t('export.reportTrackLine', {
              name: summary.name,
              samples: summary.samples,
              duration: summary.durationSec.toFixed(2),
              path: summary.pathLength.toFixed(2),
              lengthUnit: summary.lengthUnit,
              maxSpeed: summary.maxSpeed.toFixed(2),
              meanSpeed: summary.meanSpeed.toFixed(2),
              speedUnit: summary.speedUnit,
            }),
          footer: t('export.reportTitle'),
        },
      });
      const name = exportFilename(source.name, 'report', 'pdf', now);
      downloadBytes(name, buildPdf(pages, `${t('export.reportTitle')} - ${source.name}`), 'application/pdf');
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'PDF report', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [source, exportProgress, runExport, captureKeyframeCanvases, bundleOf, homographyA, lineScaleA, meta, duration, fps, smoothingWindow, language, t]);

  /** Sequence sampling plan for the active pane (A-B loop on A). */
  const sequencePlan = useMemo(() => {
    const paneDuration = activePane === 'A' ? duration : durationB;
    const paneFps = activePane === 'A' ? fps : fpsB;
    const useLoop = activePane === 'A' && range !== null;
    const start = useLoop ? (range as { start: number }).start : 0;
    const end = useLoop ? (range as { end: number }).end : paneDuration;
    const cap = sequenceFpsCap === 'full' ? paneFps : Number(sequenceFpsCap);
    return {
      ...planSequence(start, end, paneFps, cap),
      useLoop,
      paneDuration,
    };
  }, [activePane, duration, durationB, fps, fpsB, range, sequenceFpsCap]);

  const exportSequence = useCallback(async () => {
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!paneSource || exportProgress || sequencePlan.paneDuration <= 0) return;
    const times = sequencePlan.times;
    const ok = await runExport(times.length, async (report) => {
      const entries: { name: string; data: Uint8Array }[] = [];
      for (const [index, atTime] of times.entries()) {
        if (exportCancelRef.current) break;
        const canvas = await captureExportFrame(pane, atTime);
        if (canvas) {
          const bytes = await canvasToBytes(canvas, exportFormat);
          if (bytes) {
            entries.push({
              name:
                `frame-${String(index + 1).padStart(4, '0')}` +
                `-${filenameTimecode(atTime)}.${exportFormat === 'png' ? 'png' : 'jpg'}`,
              data: bytes,
            });
          }
        }
        report(index + 1);
      }
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      if (entries.length === 0) return false;
      const name = exportFilename(paneSource.name, 'sequence', 'zip', new Date());
      downloadBytes(name, buildZip(entries), 'application/zip');
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'image sequence', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [activePane, source, sourceB, exportProgress, sequencePlan, runExport, captureExportFrame, exportFormat, t]);

  const exportXlsx = useCallback(() => {
    const paneSource = activePane === 'A' ? source : sourceB;
    if (!paneSource) return;
    const activeMeta = activePane === 'A' ? meta : metaB;
    const sheets = buildSpreadsheetSheets({
      annotations: activeBundle.annotations,
      keyframes: activePane === 'A' ? keyframes : [],
      tracks: activeBundle.tracks,
      angles: activeBundle.angles,
      segments: activeBundle.segments,
      customTools: activeBundle.customTools,
      homography,
      lineScale: activeLineScaleOptions,
      planeSize: plane,
      imageWidth: activeMeta.width || 1920,
      imageHeight: activeMeta.height || 1080,
      fps: activePane === 'A' ? fps : fpsB,
      smoothingWindow,
      sheetNames: {
        annotations: t('export.sheetAnnotations'),
        keyframes: t('export.sheetKeyframes'),
        tracks: t('export.sheetTracks'),
        angles: t('export.sheetAngles'),
        segments: t('export.sheetSegments'),
        customTools: t('export.sheetCustomTools'),
      },
    });
    const name = exportFilename(paneSource.name, 'data', 'xlsx', new Date());
    downloadBytes(
      name,
      buildXlsx(sheets),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    setNotice(t('export.done', { name }));
  }, [activePane, source, sourceB, meta, metaB, activeBundle, keyframes, homography, activeLineScaleOptions, fps, fpsB, smoothingWindow, t]);

  // --- Phase 7b: annotated video export ----------------------------------
  // Active pane; keyframe pauses/slideshow use pane A keyframes.
  // Desktop streams composited JPEG frames to the FFmpeg engine
  // (MP4 in Downloads); web records WebM in real time. Audio is kept
  // only for plain range exports on desktop (see UI hints).

  const videoPlan = useMemo(() => {
    const paneDuration = activePane === 'A' ? duration : durationB;
    const paneFps = activePane === 'A' ? fps : fpsB;
    const paneMeta = activePane === 'A' ? meta : metaB;
    const slideshow = videoRange === 'slideshow' && activePane === 'A';
    const useLoop = videoRange === 'loop' && activePane === 'A' && range !== null;
    const start = useLoop ? (range as { start: number }).start : 0;
    const end = useLoop ? (range as { end: number }).end : paneDuration;
    const plan = planVideoExport({
      mode: slideshow ? 'slideshow' : 'range',
      start,
      end,
      speed: Number(videoSpeed),
      pauseOnKeyframes:
        videoPauseKeyframes && activePane === 'A' && !slideshow,
      keyframes: activePane === 'A' ? keyframes : [],
      sourceFps: paneFps,
    });
    const size = exportVideoSize(
      paneMeta.width, paneMeta.height, Number(videoMaxHeight),
    );
    return { plan, size, start, end, slideshow, paneDuration };
  }, [activePane, duration, durationB, fps, fpsB, meta, metaB, videoRange, range, videoSpeed, videoPauseKeyframes, keyframes, videoMaxHeight]);

  const exportVideo = useCallback(async () => {
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    const { plan, size, start, end } = videoPlan;
    if (!paneSource || exportProgress || plan.totalFrames === 0 || plan.tooLong) return;
    const desktop = Boolean(paneSource.path) && isTauri();
    if (!desktop && !webVideoMimeType()) {
      setError(t('export.videoUnsupported'));
      return;
    }
    // Destination first: ask where to save before any encoding.
    let destination: string | null = null;
    if (desktop) {
      const defaultName = exportFilename(paneSource.name, 'annotated', 'mp4', new Date());
      destination = await askExportDestination(defaultName).catch(() => null);
      if (!destination) {
        setNotice(t('export.cancelled'));
        return;
      }
      setExportDestination(destination);
    } else {
      destination = exportFilename(paneSource.name, 'annotated', 'webm', new Date());
      setExportDestination(destination);
    }
    const webDestination = desktop
      ? null
      : await askWebExportDestination(destination as string);
    if (!desktop && !webDestination) {
      setNotice(t('export.cancelled'));
      return;
    }
    const frameOptions = (index: number) => {
      const ref = exportFrameAt(plan, index);
      if (!ref) return null;
      return {
        ref,
        options: {
          targetWidth: size.width,
          targetHeight: size.height,
          ...(ref.hold
            ? {
                caption: ref.caption ?? '',
                captionTimecode: formatTimecode(ref.captionTime ?? ref.sourceTime),
              }
            : {}),
        },
      };
    };
    // Hold frames repeat identically: reuse the encoded bytes.
    let cachedKey = '';
    let cachedBytes: Uint8Array | null = null;
    const frameBytes = async (index: number): Promise<Uint8Array | null> => {
      const item = frameOptions(index);
      if (!item) return null;
      const key = `${item.ref.sourceTime}|${item.ref.caption ?? ''}|${item.ref.hold}`;
      if (item.ref.hold && key === cachedKey && cachedBytes) return cachedBytes;
      const canvas = await captureExportFrame(pane, item.ref.sourceTime, item.options);
      if (!canvas) return null;
      const bytes = await canvasToBytes(canvas, 'jpeg', 0.88);
      if (bytes && item.ref.hold) {
        cachedKey = key;
        cachedBytes = bytes;
      }
      return bytes;
    };

    const ok = await runExport(plan.totalFrames, async (report) => {
      if (desktop && paneSource.path && destination) {
        const keepAudio =
          videoAudio && !plan.hasHolds &&
          Boolean((pane === 'A' ? probe : probeB)?.hasAudio);
        try {
          const begun = await exportVideoBegin(
            destination,
            plan.outputFps,
            plan.outputDuration,
            keepAudio
              ? {
                  sourcePath: paneSource.path,
                  startSec: start,
                  endSec: end,
                  speed: plan.speed,
                }
              : null,
          );
          if (!begun) {
            setError(t('export.engineFailed', { stage: 'start' }));
            return true;
          }
          for (let index = 0; index < plan.totalFrames; index++) {
            if (exportCancelRef.current) {
              await exportVideoCancel().catch(() => undefined);
              setNotice(t('export.cancelled'));
              return true;
            }
            const bytes = await frameBytes(index);
            if (!bytes) {
              await exportVideoCancel().catch(() => undefined);
              const ref = exportFrameAt(plan, index);
              setError(t('export.captureFailedAt', {
                frame: index + 1,
                total: plan.totalFrames,
                time: formatTimecode(ref?.sourceTime ?? 0),
                cause: lastCaptureErrorRef.current || 'unknown',
              }));
              return true; // error already reported precisely
            }
            await exportVideoWriteFrame(bytesToBase64(bytes));
            report(index + 1);
          }
          const result = await exportVideoFinish();
          if (!result) {
            setError(t('export.engineFailed', { stage: 'finish' }));
            return true;
          }
          setNotice(t('export.videoDone', { name: result.outputPath }));
          return true;
        } catch (e) {
          await exportVideoCancel().catch(() => undefined);
          engineNotice(e);
          return true; // error already reported with its engine code
        }
      }
      // Web: real-time WebM recording of the composited canvas.
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setError(t('export.failedWhat', {
          what: 'video',
          cause: 'canvas 2d context unavailable',
        }));
        return true;
      }
      const recorded = await recordWebVideo({
        canvas,
        fps: plan.outputFps,
        totalFrames: plan.totalFrames,
        isCancelled: () => exportCancelRef.current,
        onProgress: report,
        renderFrame: async (index) => {
          const item = frameOptions(index);
          if (!item) return false;
          const frame = await captureExportFrame(
            pane, item.ref.sourceTime, item.options,
          );
          if (!frame) return false;
          ctx.drawImage(frame, 0, 0, size.width, size.height);
          return true;
        },
      });
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      if (!recorded.blob) {
        const ref = exportFrameAt(plan, recorded.failedFrame ?? 0);
        setError(t('export.captureFailedAt', {
          frame: (recorded.failedFrame ?? 0) + 1,
          total: plan.totalFrames,
          time: formatTimecode(ref?.sourceTime ?? 0),
          cause: lastCaptureErrorRef.current || recorded.cause,
        }));
        return true; // error already reported precisely
      }
      let name = destination ??
        exportFilename(paneSource.name, 'annotated', 'webm', new Date());
      if (recorded.mimeType.startsWith('video/mp4')) {
        name = name.replace(/\.webm$/i, '.mp4');
      }
      if (webDestination?.kind === 'handle') {
        await webDestination.write(recorded.blob);
      } else {
        downloadBytes(name, new Uint8Array(await recorded.blob.arrayBuffer()), 'video/webm');
      }
      setNotice(t('export.videoDone', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'video', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [activePane, source, sourceB, videoPlan, exportProgress, runExport, captureExportFrame, videoAudio, probe, probeB, engineNotice, t]);

  // --- Parity completion ---------------------------------------------------
  const parityInputRefs = {
    trc: useRef<HTMLInputElement>(null),
    openPose: useRef<HTMLInputElement>(null),
    image: useRef<HTMLInputElement>(null),
  };

  /** Side-by-side composite export: both panes, synchronized (B via sync). */
  const exportComposite = useCallback(async () => {
    if (!source || !sourceB || exportProgress) return;
    const size = compositeSize(
      { width: meta.width || 1280, height: meta.height || 720 },
      { width: metaB.width || 1280, height: metaB.height || 720 },
      Number(videoMaxHeight),
    );
    const desktop = Boolean(source.path) && isTauri();
    let destination: string | null = null;
    if (desktop) {
      destination = await askExportDestination(
        exportFilename(source.name, 'composite', 'mp4', new Date()),
      ).catch(() => null);
      if (!destination) {
        setNotice(t('export.cancelled'));
        return;
      }
    } else {
      if (!webVideoMimeType()) {
        setError(t('export.videoUnsupported'));
        return;
      }
      destination = exportFilename(source.name, 'composite', 'webm', new Date());
    }
    setExportDestination(destination);
    const webDestination = desktop
      ? null
      : await askWebExportDestination(destination as string);
    if (!desktop && !webDestination) {
      setNotice(t('export.cancelled'));
      return;
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? duration;
    const plan = planVideoExport({
      mode: 'range',
      start,
      end,
      speed: Number(videoSpeed),
      pauseOnKeyframes: false,
      keyframes: [],
      sourceFps: fps,
    });
    if (plan.totalFrames === 0 || plan.tooLong) return;
    const compositeFrame = async (index: number) => {
      const ref = exportFrameAt(plan, index);
      if (!ref) return null;
      const timeBForFrame = clampedTimeBForA(sync, ref.sourceTime, durationB);
      const left = await captureExportFrame('A', ref.sourceTime, {
        targetWidth: size.left.width,
        targetHeight: size.left.height,
      });
      if (!left) return null;
      const right = await captureExportFrame('B', timeBForFrame, {
        targetWidth: size.right.width,
        targetHeight: size.right.height,
      });
      if (!right) return null;
      return compositeSideBySide(left, right, size.width, size.height);
    };
    const ok = await runExport(plan.totalFrames, async (report) => {
      if (desktop && destination) {
        try {
          const begun = await exportVideoBegin(destination, plan.outputFps, plan.outputDuration, null);
          if (!begun) {
            setError(t('export.engineFailed', { stage: 'start' }));
            return true;
          }
          for (let index = 0; index < plan.totalFrames; index++) {
            if (exportCancelRef.current) {
              await exportVideoCancel().catch(() => undefined);
              setNotice(t('export.cancelled'));
              return true;
            }
            const canvas = await compositeFrame(index);
            const bytes = canvas ? await canvasToBytes(canvas, 'jpeg', 0.88) : null;
            if (!bytes) {
              await exportVideoCancel().catch(() => undefined);
              setError(t('export.captureFailedAt', {
                frame: index + 1,
                total: plan.totalFrames,
                time: formatTimecode(exportFrameAt(plan, index)?.sourceTime ?? 0),
                cause: lastCaptureErrorRef.current || 'unknown',
              }));
              return true;
            }
            await exportVideoWriteFrame(bytesToBase64(bytes));
            report(index + 1);
          }
          const result = await exportVideoFinish();
          if (!result) {
            setError(t('export.engineFailed', { stage: 'finish' }));
            return true;
          }
          setNotice(t('export.videoDone', { name: result.outputPath }));
          return true;
        } catch (e) {
          await exportVideoCancel().catch(() => undefined);
          engineNotice(e);
          return true;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      const recorded = await recordWebVideo({
        canvas,
        fps: plan.outputFps,
        totalFrames: plan.totalFrames,
        isCancelled: () => exportCancelRef.current,
        onProgress: report,
        renderFrame: async (index) => {
          const frame = await compositeFrame(index);
          if (!frame) return false;
          ctx.drawImage(frame, 0, 0, size.width, size.height);
          return true;
        },
      });
      if (exportCancelRef.current) {
        setNotice(t('export.cancelled'));
        return true;
      }
      if (!recorded.blob) {
        setError(t('export.captureFailedAt', {
          frame: (recorded.failedFrame ?? 0) + 1,
          total: plan.totalFrames,
          time: formatTimecode(exportFrameAt(plan, recorded.failedFrame ?? 0)?.sourceTime ?? 0),
          cause: lastCaptureErrorRef.current || recorded.cause,
        }));
        return true;
      }
      let name = destination as string;
      if (recorded.mimeType.startsWith('video/mp4')) name = name.replace(/\.webm$/i, '.mp4');
      if (webDestination?.kind === 'handle') await webDestination.write(recorded.blob);
      else downloadBytes(name, new Uint8Array(await recorded.blob.arrayBuffer()), 'video/webm');
      setNotice(t('export.videoDone', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'composite', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [source, sourceB, exportProgress, meta, metaB, videoMaxHeight, range, duration, durationB, videoSpeed, fps, sync, runExport, captureExportFrame, engineNotice, t]);

  /** Animated GIF of the A-B loop (bounded frames/width, destination first). */
  const exportGif = useCallback(async () => {
    const pane = activePane;
    const paneSource = pane === 'A' ? source : sourceB;
    if (!paneSource || exportProgress) return;
    const paneDuration = pane === 'A' ? duration : durationB;
    const start = pane === 'A' && range ? range.start : 0;
    const end = pane === 'A' && range ? range.end : Math.min(paneDuration, start + 5);
    const gifFps = 10;
    const maxFrames = 100;
    const width = 480;
    const paneMeta = pane === 'A' ? meta : metaB;
    const height = Math.max(2, Math.round((width * (paneMeta.height || 720)) / (paneMeta.width || 1280)));
    const count = Math.min(maxFrames, Math.max(2, Math.floor((end - start) * gifFps)));
    const name = exportFilename(paneSource.name, 'loop', 'gif', new Date());
    setExportDestination(name);
    const webDestination = await askWebExportDestination(name);
    if (!webDestination) {
      setNotice(t('export.cancelled'));
      return;
    }
    const ok = await runExport(count, async (report) => {
      const frames: { width: number; height: number; pixels: Uint8ClampedArray }[] = [];
      for (let index = 0; index < count; index++) {
        if (exportCancelRef.current) {
          setNotice(t('export.cancelled'));
          return true;
        }
        const atTime = start + ((end - start) * index) / count;
        const canvas = await captureExportFrame(pane, atTime, { targetWidth: width, targetHeight: height });
        const ctx = canvas?.getContext('2d', { willReadFrequently: true });
        if (!canvas || !ctx) {
          setError(t('export.captureFailedAt', {
            frame: index + 1,
            total: count,
            time: formatTimecode(atTime),
            cause: lastCaptureErrorRef.current || 'unknown',
          }));
          return true;
        }
        frames.push({ width, height, pixels: ctx.getImageData(0, 0, width, height).data });
        report(index + 1);
      }
      const bytes = encodeGif(frames, Math.round(100 / gifFps));
      if (webDestination.kind === 'handle') {
        await webDestination.write(new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }));
      } else {
        downloadBytes(name, bytes, 'image/gif');
      }
      setNotice(t('export.done', { name }));
      return true;
    });
    if (!ok) setError(t('export.failedWhat', { what: 'GIF', cause: lastCaptureErrorRef.current || 'no frame captured' }));
  }, [activePane, source, sourceB, exportProgress, duration, durationB, range, meta, metaB, runExport, captureExportFrame, t]);

  /** Shared tail of TRC/OpenPose import: normalized tracks into the bundle. */
  const addImportedTracks = useCallback(
    (
      imported: { name: string; samples: { time: number; x: number; y: number; confidence?: number }[] }[],
      normalize: (x: number, y: number) => Point,
      fileName: string,
    ) => {
      const usable = imported.filter((track) => track.samples.length > 0);
      if (usable.length === 0) {
        setNotice(t('parity.importFailed', { name: fileName }));
        return;
      }
      pushHistory(activePane);
      const base = activeBundle.tracks.length;
      const tracks = usable.map((track, index) => ({
        ...emptyTrack(track.name, activePalette[(base + index) % activePalette.length] as string),
        samples: track.samples.map((sample) => ({
          time: sample.time,
          point: normalize(sample.x, sample.y),
          source: 'auto' as const,
          confidence: sample.confidence ?? 1,
        })),
      }));
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        tracks: [...bundle.tracks, ...tracks],
        selectedTrackId: tracks[0]?.id ?? bundle.selectedTrackId,
      }));
      setNotice(t('parity.importDone', { count: tracks.length, name: fileName }));
    },
    [activePane, activeBundle.tracks.length, activePalette, pushHistory, updateBundle, t],
  );

  const importTrc = useCallback(
    async (file: File) => {
      const data = parseTrc(await file.text());
      const paneMeta = activePane === 'A' ? meta : metaB;
      // TRC coordinates are raw file units: normalize by video size when
      // they look like pixels, else by the data extent (declared in UI).
      let maxX = 0;
      let maxY = 0;
      for (const track of data.tracks) {
        for (const sample of track.samples) {
          maxX = Math.max(maxX, Math.abs(sample.x));
          maxY = Math.max(maxY, Math.abs(sample.y));
        }
      }
      const scaleX = maxX > 1.5 ? (paneMeta.width > 0 && maxX <= paneMeta.width * 1.5 ? paneMeta.width : maxX) : 1;
      const scaleY = maxY > 1.5 ? (paneMeta.height > 0 && maxY <= paneMeta.height * 1.5 ? paneMeta.height : maxY) : 1;
      addImportedTracks(data.tracks, (x, y) => ({ x: x / scaleX, y: y / scaleY }), file.name);
    },
    [activePane, meta, metaB, addImportedTracks],
  );

  const importOpenPose = useCallback(
    async (file: File) => {
      const paneFps = activePane === 'A' ? fps : fpsB;
      const data = parseOpenPose(await file.text(), paneFps);
      const paneMeta = activePane === 'A' ? meta : metaB;
      const width = data.width || paneMeta.width || 1280;
      const height = data.height || paneMeta.height || 720;
      const before = activeBundle.tracks.length;
      addImportedTracks(
        data.tracks,
        (x, y) => ({ x: x / width, y: y / height }),
        file.name,
      );
      // Skeleton segments between imported keypoint tracks, when present.
      if (data.tracks.length > 0) {
        window.setTimeout(() => {
          updateBundle(activePane, (bundle) => {
            const importedTracks = bundle.tracks.slice(before);
            const byName = new Map(importedTracks.map((track) => [track.name, track.id]));
            const names = data.tracks.map((track) => track.name);
            const segments = OPENPOSE_SEGMENTS.flatMap(([a, b]) => {
              const fromId = byName.get(names[a] as string);
              const toId = byName.get(names[b] as string);
              return fromId && toId
                ? [{ ...emptyTrackedSegment(`${names[a]}-${names[b]}`, '#40c4ff', fromId, toId) }]
                : [];
            });
            return segments.length > 0
              ? { ...bundle, segments: [...bundle.segments, ...segments] }
              : bundle;
          });
        }, 0);
      }
    },
    [activePane, fps, fpsB, meta, metaB, activeBundle.tracks.length, addImportedTracks, updateBundle],
  );

  const importImageOverlay = useCallback(
    async (file: File) => {
      const dataUrl = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (!dataUrl) {
        setNotice(t('parity.importFailed', { name: file.name }));
        return;
      }
      const image = await loadImage(dataUrl);
      const paneMeta = activePane === 'A' ? meta : metaB;
      const naturalWidth = image?.naturalWidth || 320;
      const naturalHeight = image?.naturalHeight || 240;
      const overlay: ImageOverlay = {
        id: `overlay-${Date.now().toString(36)}`,
        name: file.name,
        dataUrl,
        width: naturalWidth,
        height: naturalHeight,
        x: 0.05,
        y: 0.05,
        // Default display width: 30% of the frame.
        scale: (0.3 * (paneMeta.width || 1280)) / naturalWidth,
        opacity: 0.85,
        time: activePane === 'A' ? time : timeB,
        endTime: Number.POSITIVE_INFINITY,
      };
      pushHistory(activePane);
      updateBundle(activePane, (bundle) => ({
        ...bundle,
        imageOverlays: [...(bundle.imageOverlays ?? []), overlay],
      }));
      setNotice(t('parity.importDone', { count: 1, name: file.name }));
    },
    [activePane, meta, metaB, time, timeB, pushHistory, updateBundle, t],
  );

  /** Decode the audio track locally into waveform peaks + sync markers. */
  const analyzeWaveform = useCallback(async () => {
    const paneSource = activePane === 'A' ? source : sourceB;
    if (!paneSource) return;
    try {
      const buffer = paneSource.url
        ? await (await fetch(paneSource.url)).arrayBuffer()
        : null;
      if (!buffer) throw new Error('no bytes');
      const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error('no AudioContext');
      const ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(buffer);
      void ctx.close().catch(() => undefined);
      const channel = decoded.getChannelData(0);
      const buckets = 600;
      const peaks = waveformPeaks(channel, buckets).map((peak) => peak.peak);
      const maxPeak = Math.max(0.001, ...peaks);
      const onsetBuckets = findOnsets(peaks, maxPeak * 0.55, { minDistanceBuckets: 8 });
      const onsets = onsetBuckets.map((bucket) => (bucket / buckets) * decoded.duration);
      setWaveform({ peaks, onsets, name: paneSource.name });
      setNotice(t('parity.waveformDone', { count: onsets.length }));
    } catch {
      setWaveform(null);
      setError(t('parity.waveformFailed'));
    }
  }, [activePane, source, sourceB, t]);

  /** Circle tracker: radial search around the selected track's last point. */
  const circleTrack = useCallback(async () => {
    const track = activeBundle.tracks.find((item) => item.id === activeBundle.selectedTrackId);
    const paneSource = activePane === 'A' ? source : sourceB;
    if (!track || track.samples.length === 0 || !paneSource || autoTracking) {
      setNotice(t('parity.circleFailed'));
      return;
    }
    const paneFps = activePane === 'A' ? fps : fpsB;
    const paneDuration = activePane === 'A' ? duration : durationB;
    const paneMeta = activePane === 'A' ? meta : metaB;
    const video = activePane === 'A' ? videoRef.current : videoRefB.current;
    pushHistory(activePane);
    setAutoTracking(true);
    autoCancelRef.current = false;
    let seed = { ...(track.samples[track.samples.length - 1] as { point: Point }).point };
    let atTime = (track.samples[track.samples.length - 1] as { time: number }).time;
    let radiusPx = Math.max(6, (paneMeta.width || 1280) * 0.02);
    let added = 0;
    try {
      for (let stepIndex = 0; stepIndex < 600; stepIndex++) {
        if (autoCancelRef.current) break;
        atTime += 1 / paneFps;
        if (paneDuration > 0 && atTime > paneDuration) break;
        const gray = await captureFrameGray(video, paneSource.path ?? null, atTime, perfMode, 854);
        if (!gray) break;
        const seedPx = { x: seed.x * gray.width, y: seed.y * gray.height };
        const found = detectCircle(Uint8ClampedArray.from(gray.data), gray.width, gray.height, seedPx, {
          min: Math.max(3, radiusPx * (gray.width / (paneMeta.width || gray.width)) * 0.5),
          max: radiusPx * (gray.width / (paneMeta.width || gray.width)) * 2,
        });
        if (!found) break;
        seed = { x: found.x / gray.width, y: found.y / gray.height };
        radiusPx = found.radius * ((paneMeta.width || gray.width) / gray.width);
        added += 1;
        const sample = { time: atTime, point: seed, source: 'auto' as const, confidence: found.confidence };
        updateBundle(activePane, (bundle) => ({
          ...bundle,
          tracks: bundle.tracks.map((item) =>
            item.id === track.id ? upsertSample(item, sample) : item,
          ),
        }));
        setTrackDiagnostics({
          frame: Math.round(atTime * paneFps),
          similarity: found.confidence,
          confidence: found.confidence,
          radius: Math.round(found.radius),
          searchX: seed.x,
          searchY: seed.y,
          status: 'circle',
        });
      }
    } finally {
      setAutoTracking(false);
    }
    setNotice(added > 0 ? t('parity.circleDone', { count: added }) : t('parity.circleFailed'));
  }, [activeBundle, activePane, source, sourceB, autoTracking, fps, fpsB, duration, durationB, meta, metaB, perfMode, pushHistory, updateBundle, t]);

  const persistWorkspaces = (next: NamedWorkspace[]) => {
    setWorkspaces(next);
    try {
      storageSet('kinetika-workspaces-v1', JSON.stringify(next));
    } catch {
      // Storage unavailable: workspaces simply do not persist.
    }
  };
  const saveNamedWorkspace = () => {
    const name = workspaceName.trim();
    if (!name) return;
    const workspace: NamedWorkspace = {
      id: `ws-${Date.now().toString(36)}`,
      name,
      mode,
      layout,
      focusMode,
      measureSections: Object.entries(measureSections)
        .filter(([, open]) => open)
        .map(([id]) => id),
      createdAt: Date.now(),
    };
    persistWorkspaces(upsertWorkspace(workspaces, workspace));
    setWorkspaceName('');
    setNotice(t('parity.workspaceSaved', { name }));
  };
  const loadWorkspaceById = (workspace: NamedWorkspace) => {
    const modes: Mode[] = ['observe', 'annotate', 'measure', 'compare', 'export', 'capture'];
    if (modes.includes(workspace.mode as Mode)) switchMode(workspace.mode as Mode);
    if (workspace.layout === 'side' || workspace.layout === 'stacked' || workspace.layout === 'overlay') {
      setLayout(workspace.layout);
    }
    setFocusMode(workspace.focusMode);
    if (workspace.measureSections) {
      const next = { ...measureSections };
      (Object.keys(next) as MeasureSectionId[]).forEach((id) => {
        next[id] = workspace.measureSections?.includes(id) ?? next[id];
      });
      setMeasureSectionChoice(next);
    }
    setLibraryOpen(false);
    setNotice(t('parity.workspaceLoaded', { name: workspace.name }));
  };

  // Metronome click while playing (WebAudio oscillator, local only).
  const metronomePrevRef = useRef(0);
  useEffect(() => {
    if (!metronome.enabled || !metronome.sound || !playing) return;
    if (isBeatOnset(metronomePrevRef.current, time, metronome.bpm, range?.start ?? 0)) {
      try {
        const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const oscillator = ctx.createOscillator();
          const gain = ctx.createGain();
          oscillator.frequency.value = 1568;
          gain.gain.setValueAtTime(0.12, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
          oscillator.connect(gain).connect(ctx.destination);
          oscillator.start();
          oscillator.stop(ctx.currentTime + 0.08);
          oscillator.onended = () => void ctx.close().catch(() => undefined);
        }
      } catch {
        // Audio unavailable: visual beat still shows.
      }
    }
    metronomePrevRef.current = time;
  }, [time, playing, metronome, range]);


  const syncHere = useCallback(() => {
    const next = {
      ...sync,
      anchorA: playerRef.current?.getState().time ?? time,
      anchorB: playerRefB.current?.getState().time ?? timeB,
    };
    setSync(next);
    syncRef.current = next;
  }, [sync, time, timeB]);

  const loadProjectFile = useCallback(
    async (file: File) => {
      const project = parseProject(await file.text());
      if (!project) {
        setError(t('project.loadFailed'));
        return;
      }
      pushHistory('A');
      applyProject(project);
      saveAnalysisSnapshot(
        'project',
        `project:${file.name.toLowerCase()}`,
        await file.text(),
      );
      void libraryThumbnail(frameOverlay, videoRef.current).then((thumbnail) => {
        setRecentProjects((prev) =>
          upsertRecentProject(prev, {
            name: file.name,
            videoName: project.video.name,
            thumbnail,
            lastOpenedAt: Date.now(),
          }),
        );
      });
      setError(null);
      if (
        project.video.name &&
        (!source || project.video.name.toLowerCase() !== source.name.toLowerCase())
      ) {
        // Analysis loaded; reopen its video from the remembered
        // path/URL/cache/handle, guided picker only as fallback.
        void openRememberedVideo(
          { name: project.video.name, path: project.video.path, url: project.video.url ?? null },
          true,
        );
      } else {
        setNotice(t('project.loaded', { count: project.annotations.length }));
      }
    },
    [pushHistory, source, t, applyProject, libraryThumbnail, frameOverlay, openRememberedVideo],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      const target = e.target as HTMLElement | null;
      // Text-entry fields keep their keys; range/checkbox/color inputs
      // (e.g. the timeline after scrubbing) must not swallow shortcuts.
      if (target && (target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      if (
        target?.tagName === 'INPUT' &&
        ['text', 'number', 'search', 'password', 'email', 'url', 'tel'].includes(
          (target as HTMLInputElement).type,
        )
      ) {
        return;
      }
      const keyMatches = (action: ShortcutAction) => {
        const bound = shortcuts[action];
        if (!bound) return false;
        if (bound === 'Space') return e.code === 'Space';
        return e.key === bound || e.key.toLowerCase() === bound.toLowerCase();
      };
      if (!e.ctrlKey && !e.metaKey && !e.altKey && keyMatches('focus')) {
        e.preventDefault();
        setFocusMode((focus) => !focus);
        return;
      }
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
      if (
        tool === 'calibrate' &&
        selectedCalibration?.pane === activePane &&
        e.key.startsWith('Arrow')
      ) {
        e.preventDefault();
        const delta = e.shiftKey ? 0.0005 : 0.003;
        const dx = e.key === 'ArrowRight' ? delta : e.key === 'ArrowLeft' ? -delta : 0;
        const dy = e.key === 'ArrowDown' ? delta : e.key === 'ArrowUp' ? -delta : 0;
        const index = selectedCalibration.index;
        updateBundle(activePane, (bundle) => ({
          ...bundle,
          calibration: bundle.calibration.map((c, i) =>
            i === index
              ? { ...c, image: { x: c.image.x + dx, y: c.image.y + dy } }
              : c,
          ),
          lineCalibration:
            bundle.calibrationMode === 'line' && bundle.lineCalibration
              ? {
                  ...bundle.lineCalibration,
                  ...(index === 0
                    ? { a: { x: bundle.lineCalibration.a.x + dx, y: bundle.lineCalibration.a.y + dy } }
                    : {}),
                }
              : bundle.lineCalibration,
        }));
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
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Enter' && tool === 'polygon') {
        e.preventDefault();
        closePolygon();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '+' || e.key === '=' || e.key === '-')) {
        const selected = activeBundle.annotations.find(
          (a) => a.id === activeBundle.selectedId && a.type === 'counter',
        );
        if (selected) {
          e.preventDefault();
          pushHistory(activePane);
          updateAnnotation(selected.id, {
            counterValue: (selected.counterValue ?? 0) + (e.key === '-' ? -1 : 1),
          });
          return;
        }
      }
      const remappedAction = (Object.keys(shortcuts) as ShortcutAction[]).some(
        (action) => shortcuts[action] !== DEFAULT_SHORTCUTS[action] && keyMatches(action),
      );
      if (
        !remappedAction &&
        !e.ctrlKey && !e.metaKey && !e.altKey && source &&
        TOOL_SHORTCUTS[e.key.toLowerCase()]
      ) {
        e.preventDefault();
        selectTool(TOOL_SHORTCUTS[e.key.toLowerCase()] as Tool);
        return;
      }
      if (!source) return;
      if (keyMatches('play')) {
        e.preventDefault();
        togglePlay();
      } else if (keyMatches('stepForward')) {
        e.preventDefault();
        step(e.shiftKey ? 10 : 1);
      } else if (keyMatches('stepBack')) {
        e.preventDefault();
        step(e.shiftKey ? -10 : -1);
      } else if (keyMatches('loopIn')) {
        setLoop((prev) => ({ ...prev, a: playerRef.current?.getState().time ?? 0 }));
      } else if (keyMatches('loopOut')) {
        setLoop((prev) => ({ ...prev, b: playerRef.current?.getState().time ?? 0 }));
      } else if (keyMatches('keyframe')) {
        void addKeyframe();
      } else if (keyMatches('previousKeyframe')) {
        jumpKeyframe(-1);
      } else if (keyMatches('nextKeyframe')) {
        jumpKeyframe(1);
      } else if (e.key === 'Escape') {
        setDraftPoints([]);
        setFocusMode(false);
        updateBundle(activePane, (bundle) => ({ ...bundle, selectedId: null }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [source, togglePlay, step, undo, redo, activeBundle.selectedId, activeBundle.selectedTrackId, activeBundle.annotations, deleteAnnotation, tool, updateTrack, pushHistory, updateBundle, activePane, closePolygon, updateAnnotation, addKeyframe, jumpKeyframe, selectedCalibration, selectTool, shortcuts]);

  const onDropPane = (pane: PaneId) => (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && looksLikeVideo(file)) {
      void rememberDroppedHandle(e.dataTransfer.items?.[0], file.name);
      if (pane === 'A' && !isTauri() && !cachedVideoFor(recentVideoKey(file.name, null))) {
        setCacheOffer({ key: recentVideoKey(file.name, null), file });
      }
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
  const seekActive = (tSec: number) => {
    if (activePane === 'A') seekTo(tSec);
    else if (linked) seekTo(clampedTimeAForB(sync, tSec, duration));
    else seekB(tSec);
  };
  const placedTargetIds = new Set(
    activeBundle.calibration.map((point) => point.targetId),
  );
  const nextTarget = targets.find((item) => !placedTargetIds.has(item.id));
  const calibrationHint = !calibrating
    ? null
    : activeBundle.calibrationMode === 'none'
      ? t('calibration.noneHint')
      : activeBundle.calibrationMode === 'line'
        ? !activeBundle.lineCalibration
          ? t('calibration.lineClickA')
          : Math.hypot(
                activeBundle.lineCalibration.a.x - activeBundle.lineCalibration.b.x,
                activeBundle.lineCalibration.a.y - activeBundle.lineCalibration.b.y,
              ) < 1e-6
            ? t('calibration.lineClickB')
            : t('calibration.lineDragHint')
        : pendingAnchor?.pane === activePane
          ? t('court.anchorHint', {
              name: t(`court.anchor.${pendingAnchor.anchor.labelKey}` as TranslationKey),
              x: pendingAnchor.anchor.plane.x,
              y: pendingAnchor.anchor.plane.y,
            })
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
        return planePoint &&
          classifyPlanePoint(homography, point, planePoint, plane) === 'valid'
          ? [{ point: planePoint, color: annotation.color }]
          : [];
      }),
    );
  }, [visible, homography, plane]);

  const miniPaths = useMemo(() => {
    if (!homography) return [];
    return activeBundle.tracks
      .filter((track) => track.visible)
      .map((track) => ({
        color: track.color,
        selected: track.id === activeBundle.selectedTrackId,
        points: track.samples.map((sample) => {
          const planePoint = applyHomography(homography, sample.point);
          return planePoint &&
            classifyPlanePoint(homography, sample.point, planePoint, plane) === 'valid'
            ? planePoint
            : null;
        }),
        invalidPoints: track.samples.flatMap((sample) => {
          const planePoint = applyHomography(homography, sample.point);
          return planePoint &&
            classifyPlanePoint(homography, sample.point, planePoint, plane) === 'invalid'
            ? [planePoint]
            : [];
        }),
      }));
  }, [activeBundle.tracks, homography, activeBundle.selectedTrackId, plane]);

  // Phase 8a chart data for the active pane.
  const activeMeta = activePane === 'A' ? meta : metaB;
  const chartSeries = useMemo(
    () =>
      buildChartSeries(activeBundle.tracks, activeBundle.angles, homography, {
        smoothingWindow,
        imageWidth: activeMeta.width || 1920,
        imageHeight: activeMeta.height || 1080,
        segments: activeBundle.segments,
        lineScale: activeLineScaleOptions,
        planeSize: plane,
      }),
    [activeBundle.tracks, activeBundle.angles, activeBundle.segments, homography, activeLineScaleOptions, smoothingWindow, activeMeta],
  );
  const defaultChartKeys = useMemo(() => {
    const keys: string[] = [];
    if (selectedTrack) keys.push(`track:${selectedTrack.id}:speed`);
    for (const angle of activeBundle.angles) keys.push(`angle:${angle.id}:angle`);
    for (const segment of activeBundle.segments) {
      keys.push(`segment:${segment.id}:segmentLength`);
    }
    return keys.filter((key) => chartSeries.some((s) => s.key === key));
  }, [selectedTrack, activeBundle.angles, activeBundle.segments, chartSeries]);
  const selectedChartKeys = chartSelection ?? defaultChartKeys;
  const selectedChartSeries = chartSeries.filter((s) =>
    selectedChartKeys.includes(s.key),
  );
  const chartRange = useMemo(() => {
    const activeDuration = activePane === 'A' ? duration : durationB;
    if (chartZoomLoop && range) return { start: range.start, end: range.end };
    let start = Infinity;
    let end = -Infinity;
    for (const s of selectedChartSeries) {
      for (const point of s.points) {
        start = Math.min(start, point.time);
        end = Math.max(end, point.time);
      }
    }
    if (!Number.isFinite(start)) return { start: 0, end: Math.max(1, activeDuration) };
    return { start, end: Math.max(end, start + 0.1) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartZoomLoop, range, selectedChartKeys.join(','), chartSeries, activePane, duration, durationB]);
  const angleSeriesById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof angleSeries>>();
    for (const angle of activeBundle.angles) {
      map.set(
        angle.id,
        angleSeries(angle, activeBundle.tracks, homography, {
          smoothingWindow,
          imageWidth: activeMeta.width || 1920,
          imageHeight: activeMeta.height || 1080,
          planeSize: plane,
        }),
      );
    }
    return map;
  }, [activeBundle.angles, activeBundle.tracks, homography, smoothingWindow, activeMeta]);
  const metricLabel = useCallback(
    (metric: ChartMetric): string =>
      t(
        metric === 'speed'
          ? 'charts.metricSpeed'
          : metric === 'acceleration'
            ? 'charts.metricAcceleration'
            : metric === 'positionX'
              ? 'charts.metricPositionX'
              : metric === 'positionY'
                ? 'charts.metricPositionY'
                : metric === 'angle'
                  ? 'charts.metricAngle'
                  : metric === 'segmentLength'
                    ? 'charts.metricSegmentLength'
                    : metric === 'segmentAngle'
                      ? 'charts.metricSegmentAngle'
                      : 'charts.metricAngularVelocity',
      ),
    [t],
  );

  const measureLabelFor = useCallback(
    (annotation: Annotation, pane: PaneId): string => {
      const paneMeta = pane === 'A' ? meta : metaB;
      const paneHomography = pane === 'A' ? homographyA : homographyB;
      const paneLineScale = pane === 'A' ? lineScaleA : lineScaleB;
      const measurement = measureAnnotation(
        annotation, paneHomography, paneMeta.width || 1920, paneMeta.height || 1080,
        paneLineScale?.metersPerPixel ?? null,
      );
      if (!measurement) return '';
      const digits = measurement.unit === 'px' ? 0 : 2;
      if (measurement.secondaryValue !== undefined) {
        return `${measurement.value.toFixed(digits)} x ${measurement.secondaryValue.toFixed(digits)} ${measurement.unit}`;
      }
      return `${measurement.value.toFixed(digits)} ${measurement.unit}`;
    },
    [homographyA, homographyB, lineScaleA, lineScaleB, meta, metaB],
  );
  const measureLabel = useCallback(
    (annotation: Annotation): string => measureLabelFor(annotation, activePane),
    [measureLabelFor, activePane],
  );

  const exportChartCsv = useCallback(() => {
    const base = ((activePane === 'A' ? source : sourceB)?.name ?? 'kinetika').replace(
      /\.[^.]+$/,
      '',
    );
    downloadText(
      `${base}-chart.csv`,
      chartSeriesToCsv(
        selectedChartSeries,
        (series) => `${series.sourceName} ${metricLabel(series.metric)} [${series.unit}]`,
      ),
      'text/csv',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePane, source, sourceB, selectedChartKeys.join(','), chartSeries, metricLabel]);

  const selectedAnnotation =
    activeBundle.annotations.find((a) => a.id === activeBundle.selectedId) ?? null;

  const activeView = activePane === 'A' ? viewA : viewB;
  const zoomActiveStep = (factor: number) => {
    const box = paneBoxes[activePane];
    updateView(activePane, (view) =>
      zoomAt(view, box, { x: box.width / 2, y: box.height / 2 }, factor),
    );
  };

  /** Every shell action, searchable in the command palette (Ctrl/Cmd+K). */
  const activeProbe = activePane === 'A' ? probe : probeB;
  const activeDeinterlace = activePane === 'A' ? deinterlaceA : deinterlaceB;
  const toggleDeinterlace = useCallback(() => {
    const pane = activePane;
    const next = !deinterlaceRef.current[pane];
    if (pane === 'A') {
      setDeinterlaceA(next);
      setFrameOverlay(null);
    } else {
      setDeinterlaceB(next);
      setFrameOverlayB(null);
    }
    deinterlaceRef.current = { ...deinterlaceRef.current, [pane]: next };
    showEngineFrame(pane === 'A' ? time : timeB, pane);
  }, [activePane, showEngineFrame, time, timeB]);

  const platform = useMemo(
    () =>
      typeof navigator !== 'undefined'
        ? detectPlatform(navigator.platform, navigator.userAgent)
        : 'other',
    [],
  );
  const copyCommand = useCallback(
    (command: string) => {
      void navigator.clipboard
        ?.writeText(command)
        .then(() => setNotice(t('proxy.copied')))
        .catch(() => undefined);
    },
    [t],
  );

  const runUpdateCheck = useCallback(
    async (manual: boolean) => {
      const result = await checkForUpdate();
      if (result.status === 'available') setAvailableUpdate(result.update);
      else if (manual && result.status === 'none') setNotice(t('update.none'));
      else if (manual && result.status === 'error') setNotice(t('update.checkFailed'));
      // Startup check stays silent when there is nothing to install.
    },
    [t],
  );
  useEffect(() => {
    void runUpdateCheck(false);
    registerPwa(() => setPwaUpdateReady(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commands: PaletteCommand[] = [
    { id: 'open', label: t('command.openVideo'), run: () => void openPicker() },
    {
      id: 'open-url',
      label: t('command.openUrl'),
      run: () => { setOpenUrlError(null); setOpenUrlOpen(true); },
    },
    {
      id: 'theme-kinetika',
      label: t('command.themeKinetika'),
      run: () => patchA11y({ theme: 'kinetika' }),
    },
    {
      id: 'theme-system',
      label: t('command.themeSystem'),
      run: () => patchA11y({ theme: 'system' }),
    },
    {
      id: 'accessibility',
      label: t('command.accessibility'),
      run: () => setA11yOpenSignal((n) => n + 1),
    },
    {
      id: 'a11y-colorblind',
      label: t('command.colorblind'),
      run: () => patchA11y({ colorblind: !a11y.colorblind }),
    },
    {
      id: 'a11y-high-contrast',
      label: t('command.highContrast'),
      run: () => patchA11y({ highContrast: !a11y.highContrast }),
    },
    {
      id: 'a11y-larger-text',
      label: t('command.largerText'),
      run: () =>
        patchA11y({
          textSize: a11y.textSize === 2 ? 0 : ((a11y.textSize + 1) as 0 | 1 | 2),
        }),
    },
    {
      id: 'about',
      label: t('command.about'),
      run: () => setAboutOpen(true),
    },
    {
      id: 'check-updates',
      label: t('command.checkUpdates'),
      disabled: !isTauri(),
      run: () => void runUpdateCheck(true),
    },
    {
      id: 'library',
      label: t('command.library'),
      run: () => setLibraryOpen((open) => !open),
    },
    {
      id: 'add-favorite-folder',
      label: t('command.addFavoriteFolder'),
      run: () => {
        setLibraryOpen(true);
        void addFavoriteFolder();
      },
    },
    {
      id: 'reopen-session',
      label: t('command.reopenSession'),
      disabled: !savedSession,
      run: () => void reopenSession(),
    },
    {
      id: 'clear-recents',
      label: t('command.clearRecents'),
      disabled: recentVideos.length === 0 && recentProjects.length === 0,
      run: clearRecents,
    },
    {
      id: 'open-b',
      label: t('command.openSecond'),
      disabled: !source,
      run: () => {
        switchMode('compare');
        void openPickerB();
      },
    },
    { id: 'play', label: t('command.playPause'), hint: 'Space', disabled: !source, run: togglePlay },
    { id: 'step-fwd', label: t('command.stepForward'), hint: '→', disabled: !source, run: () => step(1) },
    { id: 'step-back', label: t('command.stepBack'), hint: '←', disabled: !source, run: () => step(-1) },
    { id: 'step-fwd10', label: t('command.stepForward10'), disabled: !source, run: () => step(10) },
    { id: 'step-back10', label: t('command.stepBack10'), disabled: !source, run: () => step(-10) },
    {
      id: 'loop-a',
      label: t('command.loopA'),
      hint: 'I',
      disabled: !source,
      run: () => setLoop((p) => ({ ...p, a: playerRef.current?.getState().time ?? 0 })),
    },
    {
      id: 'loop-b',
      label: t('command.loopB'),
      hint: 'O',
      disabled: !source,
      run: () => setLoop((p) => ({ ...p, b: playerRef.current?.getState().time ?? 0 })),
    },
    { id: 'loop-toggle', label: t('command.loopToggle'), disabled: !range, run: () => setLoopOn((v) => !v) },
    {
      id: 'loop-clear',
      label: t('command.loopClear'),
      disabled: loop.a === null && loop.b === null,
      run: () => {
        setLoop(EMPTY_LOOP);
        setLoopOn(false);
      },
    },
    ...MODES.map((item) => ({
      id: `mode-${item.id}`,
      label: t('command.mode', { mode: t(item.labelKey) }),
      run: () => switchMode(item.id),
    })),
    ...TOOLS.map((item) => ({
      id: `tool-${item.id}`,
      label: t('command.tool', { tool: t(item.labelKey) }),
      disabled: !activeSource,
      run: () => selectTool(item.id),
    })),
    { id: 'undo', label: t('command.undo'), hint: 'Ctrl+Z', disabled: undoStack.length === 0, run: undo },
    { id: 'redo', label: t('command.redo'), hint: 'Ctrl+Shift+Z', disabled: redoStack.length === 0, run: redo },
    { id: 'zoom-in', label: t('command.zoomIn'), disabled: !activeSource, run: () => zoomActiveStep(1.5) },
    { id: 'zoom-out', label: t('command.zoomOut'), disabled: !activeSource, run: () => zoomActiveStep(1 / 1.5) },
    {
      id: 'reset-view',
      label: t('command.resetView'),
      disabled: !activeSource,
      run: () => updateView(activePane, () => DEFAULT_VIEW),
    },
    {
      id: 'mirror',
      label: t('command.mirror'),
      disabled: !activeSource,
      run: () => updateView(activePane, (view) => ({ ...view, mirror: !view.mirror })),
    },
    {
      id: 'rotate',
      label: t('command.rotate'),
      disabled: !activeSource,
      run: () => updateView(activePane, (view) => rotateView(view, 1)),
    },
    { id: 'focus', label: t('command.focus'), hint: 'F', run: () => setFocusMode((f) => !f) },
    {
      id: 'toggle-markings',
      label: t('command.toggleMarkings'),
      run: () => setShowMarkings((value) => !value),
    },
    {
      id: 'rotate-court',
      label: t('command.rotateCourt'),
      run: () => {
        switchMode('measure');
        rotateCourt();
      },
    },
    { id: 'new-track', label: t('command.newTrack'), disabled: !activeSource, run: () => createTrack() },
    {
      id: 'auto-track',
      label: t('command.autoTrack'),
      disabled: !activeSource || !selectedTrack,
      run: () => {
        switchMode('measure');
        if (autoTracking) autoCancelRef.current = true;
        else void runAutoTrack();
      },
    },
    {
      id: 'detect',
      label: t('command.detect'),
      disabled: !activeSource,
      run: () => {
        switchMode('measure');
        void runDetection();
      },
    },
    { id: 'sync-here', label: t('command.syncHere'), disabled: !sourceB, run: syncHere },
    { id: 'swap', label: t('command.swap'), disabled: !sourceB, run: () => void swapPanes() },
    { id: 'close-b', label: t('command.closeSecond'), disabled: !sourceB, run: closeB },
    {
      id: 'proxy',
      label: t('command.createProxy'),
      disabled:
        !source?.path || proxyBusy ||
        (Boolean(proxyPath) && proxyDeinterlaceA === deinterlaceA),
      run: () => void createProxy(),
    },
    { id: 'save', label: t('command.saveProject'), run: saveProject },
    { id: 'load', label: t('command.loadProject'), run: () => projectInputRef.current?.click() },
    {
      id: 'csv-annotations',
      label: t('command.exportAnnotationsCsv'),
      disabled:
        activeBundle.annotations.length === 0 &&
        (activePane !== 'A' || keyframes.length === 0),
      run: exportCsv,
    },
    {
      id: 'csv-tracks',
      label: t('command.exportTracksCsv'),
      disabled: activeBundle.tracks.every((track) => track.samples.length === 0),
      run: exportTracksCsv,
    },
    {
      id: 'new-angle',
      label: t('command.newAngle'),
      disabled:
        activeBundle.tracks.filter((track) => track.samples.length > 0).length < 3,
      run: createAngle,
    },
    {
      id: 'csv-angles',
      label: t('command.exportAnglesCsv'),
      disabled: activeBundle.angles.length === 0,
      run: exportAnglesCsv,
    },
    {
      id: 'new-segment',
      label: t('command.newSegment'),
      disabled:
        activeBundle.tracks.filter((track) => track.samples.length > 0).length < 2,
      run: createSegment,
    },
    {
      id: 'human-preset',
      label: t('command.humanPreset'),
      disabled: activeBundle.tracks.length === 0,
      run: createHumanPreset,
    },
    {
      id: 'csv-segments',
      label: t('command.exportSegmentsCsv'),
      disabled: activeBundle.segments.length === 0,
      run: exportSegmentsCsv,
    },
    {
      id: 'calibration-none',
      label: t('command.calibrationNone'),
      run: () => switchCalibrationMode('none'),
    },
    {
      id: 'calibration-line',
      label: t('command.calibrationLine'),
      run: () => switchCalibrationMode('line'),
    },
    {
      id: 'calibration-plane',
      label: t('command.calibrationPlane'),
      run: () => switchCalibrationMode('plane'),
    },
    {
      id: 'csv-chart',
      label: t('command.exportChartCsv'),
      disabled: selectedChartSeries.length === 0,
      run: exportChartCsv,
    },
    {
      id: 'export-frame',
      label: t('command.exportFrame'),
      disabled: !activeSource || !!exportProgress,
      run: () => void exportFrame(),
    },
    {
      id: 'export-keyframes',
      label: t('command.exportKeyframes'),
      disabled: !source || keyframes.length === 0 || !!exportProgress,
      run: () => void exportKeyframesZip(),
    },
    {
      id: 'export-contact-sheet',
      label: t('command.exportContactSheet'),
      disabled: !source || keyframes.length === 0 || !!exportProgress,
      run: () => void exportContactSheet(),
    },
    {
      id: 'export-report',
      label: t('command.exportReport'),
      disabled: !source || !!exportProgress,
      run: () => void exportReport(),
    },
    {
      id: 'export-sequence',
      label: t('command.exportSequence'),
      disabled: !activeSource || !!exportProgress,
      run: () => void exportSequence(),
    },
    {
      id: 'export-xlsx',
      label: t('command.exportXlsx'),
      disabled: !activeSource,
      run: exportXlsx,
    },
    {
      id: 'export-video',
      label: t('command.exportVideo'),
      disabled:
        !activeSource || !!exportProgress || videoPlan.plan.totalFrames === 0 ||
        videoPlan.plan.tooLong,
      run: () => {
        switchMode('export');
        void exportVideo();
      },
    },
    {
      id: 'toggle-deinterlace',
      label: t('command.toggleDeinterlace'),
      disabled: !activeSource?.path || !isTauri(),
      run: toggleDeinterlace,
    },
    {
      id: 'add-keyframe',
      label: t('command.addKeyframe'),
      hint: 'K',
      disabled: !source,
      run: () => void addKeyframe(),
    },
    {
      id: 'prev-keyframe',
      label: t('command.prevKeyframe'),
      hint: '[',
      disabled: keyframes.length === 0,
      run: () => jumpKeyframe(-1),
    },
    {
      id: 'next-keyframe',
      label: t('command.nextKeyframe'),
      hint: ']',
      disabled: keyframes.length === 0,
      run: () => jumpKeyframe(1),
    },
    {
      id: 'counter-inc',
      label: t('command.counterIncrement'),
      hint: '+',
      disabled: selectedAnnotation?.type !== 'counter',
      run: () => {
        if (!selectedAnnotation) return;
        pushHistory(activePane);
        updateAnnotation(selectedAnnotation.id, {
          counterValue: (selectedAnnotation.counterValue ?? 0) + 1,
        });
      },
    },
    {
      id: 'counter-dec',
      label: t('command.counterDecrement'),
      hint: '-',
      disabled: selectedAnnotation?.type !== 'counter',
      run: () => {
        if (!selectedAnnotation) return;
        pushHistory(activePane);
        updateAnnotation(selectedAnnotation.id, {
          counterValue: (selectedAnnotation.counterValue ?? 0) - 1,
        });
      },
    },
    {
      id: 'stopwatch-start',
      label: t('command.stopwatchStart'),
      disabled: selectedAnnotation?.type !== 'stopwatch',
      run: () => {
        if (!selectedAnnotation) return;
        pushHistory(activePane);
        const at = timeOf(activePane);
        updateAnnotation(selectedAnnotation.id, {
          stopwatchStart: at,
          time: Math.min(selectedAnnotation.time, at),
        });
      },
    },
    {
      id: 'stopwatch-end',
      label: t('command.stopwatchEnd'),
      disabled: selectedAnnotation?.type !== 'stopwatch',
      run: () => {
        if (!selectedAnnotation) return;
        pushHistory(activePane);
        updateAnnotation(selectedAnnotation.id, {
          stopwatchEnd: timeOf(activePane),
        });
      },
    },
    {
      id: 'proxy-quick',
      label: t('command.createQuickProxy'),
      disabled: !source?.path || proxyBusy || duration <= PROXY_QUICK_RANGE_SEC,
      run: () => void createQuickProxy(),
    },
    {
      id: 'proxy-cancel',
      label: t('command.cancelProxy'),
      disabled: !proxyBusy && !proxyBusyB,
      run: cancelProxyCreation,
    },
    {
      id: 'import-kva',
      label: t('command.importKva'),
      disabled: !activeSource,
      run: () => kvaInputRef.current?.click(),
    },
    {
      id: 'capture',
      label: t('command.capture'),
      run: () => switchMode('capture'),
    },
    {
      id: 'import-csv-track',
      label: t('command.importCsvTrack'),
      disabled: !activeSource,
      run: () => csvInputRef.current?.click(),
    },
    {
      id: 'import-srt',
      label: t('command.importSrt'),
      disabled: !activeSource,
      run: () => srtInputRef.current?.click(),
    },
    {
      id: 'composite-export',
      label: t('command.compositeExport'),
      disabled: !source || !sourceB,
      run: () => void exportComposite(),
    },
    {
      id: 'gif-export',
      label: t('command.gifExport'),
      disabled: !activeSource,
      run: () => void exportGif(),
    },
    {
      id: 'waveform',
      label: t('command.waveform'),
      disabled: !activeSource,
      run: () => void analyzeWaveform(),
    },
    {
      id: 'metronome',
      label: t('command.metronome'),
      run: () => setMetronome((prev) => ({ ...prev, enabled: !prev.enabled })),
    },
    {
      id: 'import-trc',
      label: t('parity.importTrc'),
      disabled: !activeSource,
      run: () => parityInputRefs.trc.current?.click(),
    },
    {
      id: 'import-openpose',
      label: t('parity.importOpenPose'),
      disabled: !activeSource,
      run: () => parityInputRefs.openPose.current?.click(),
    },
    {
      id: 'export-presets',
      label: t('command.exportPresets'),
      disabled: presets.length === 0,
      run: exportPresets,
    },
    ...customDefs.map((definition) => ({
      id: `place-custom-${definition.id}`,
      label: t('command.placeCustomTool', { name: definition.name }),
      disabled: !activeSource,
      run: () => placeCustomTool(definition),
    })),
    {
      id: 'csv-custom-tools',
      label: t('command.exportCustomToolsCsv'),
      disabled: activeBundle.customTools.length === 0,
      run: exportCustomToolsCsv,
    },
    {
      id: 'language',
      label: t('command.language'),
      run: () => setLanguage(language === 'it' ? 'en' : 'it'),
    },
    {
      id: 'performance',
      label: t('command.performance'),
      run: () => setPerfMode((current) => (current === 'auto' ? 'cpu' : 'auto')),
    },
  ];

  return (
    <div
      className={`app${dragging ? ' dragging' : ''}${focusMode ? ' focus' : ''}`}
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
        {/* Order of use, left to right (maintainer, 2026-12-18):
            open, library, performance; Info/FAQ centre; accessibility
            and language icons right. Palette/focus live in the rail. */}
        <div className="topbar-actions topbar-left">
          <button type="button" className="primary" onClick={() => void openPicker()}>
            {t('openVideo')}
          </button>
          <button
            type="button"
            onClick={() => { setOpenUrlError(null); setOpenUrlOpen(true); }}
          >
            {t('openUrl.open')}
          </button>
          <button
            type="button"
            className={libraryOpen ? 'active' : ''}
            onClick={() => setLibraryOpen((open) => !open)}
            aria-pressed={libraryOpen}
          >
            {t('library.open')}
          </button>
          <label className="field topbar-performance">
            <span className="performance-label">{t('performance.label')}</span>
            <select
              value={perfMode}
              onChange={(e) => {
                if (isPerformanceMode(e.target.value)) setPerfMode(e.target.value);
              }}
              title={t('performance.title')}
              aria-label={t('performance.label')}
            >
              {PERFORMANCE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode === 'auto' ? t('performance.auto') : t('performance.cpu')}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="topbar-actions topbar-center">
          <button type="button" onClick={() => setAboutOpen(true)}>
            {t('about.open')}
          </button>
        </div>
        <div className="topbar-actions topbar-right">
          <AccessibilityMenu
            settings={a11y}
            onChange={patchA11y}
            openSignal={a11yOpenSignal}
            t={t}
          />
          <LanguageMenu language={language} onLanguage={setLanguage} t={t} />
        </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,.mkv,.ts"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                if (pendingReopen) {
                  pendingVerifyRef.current = {
                    session: pendingReopen,
                    pickedName: file.name,
                  };
                  setPendingReopen(null);
                }
                loadSource(sourceFromFile(file));
                if (!isTauri() && !cachedVideoFor(recentVideoKey(file.name, null))) {
                  setCacheOffer({ key: recentVideoKey(file.name, null), file });
                }
              }
              e.target.value = '';
            }}
          />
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
          <input
            ref={folderInputRef}
            type="file"
            hidden
            // Web folder browse (session only); desktop uses the dialog.
            {...({ webkitdirectory: '' } as Record<string, string>)}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onWebFolderPicked(e.target.files);
              }
              e.target.value = '';
            }}
          />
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
      </header>

      <div className="workspace">
        {!focusMode && (
          <Rail
            mode={mode}
            onMode={(next) => {
              setLibraryOpen(false);
              switchMode(next);
            }}
            onPalette={() => setPaletteOpen(true)}
            onFocus={() => setFocusMode(true)}
            libraryOpen={libraryOpen}
            onLibrary={() => setLibraryOpen((open) => !open)}
            t={t}
          />
        )}
        <main className="stage" ref={stageRef}>
          {libraryOpen && (
            <LibraryView
              t={t}
              language={language}
              desktop={isTauri()}
              fileAccess={fileAccessSupported()}
              hasVideo={Boolean(source)}
              recentVideos={recentVideos}
              recentProjects={recentProjects}
              favoriteFolders={favoriteFolders}
              folderEntries={folderEntries}
              folderTruncated={folderTruncated}
              folderErrors={folderErrors}
              folderThumbnails={folderThumbnails}
              webFolder={webFolder}
              sessionVideoName={savedSession?.videoA?.name ?? null}
              sessionSecondName={savedSession?.videoB?.name ?? null}
              onClose={() => setLibraryOpen(false)}
              onOpenVideo={() => void openPicker()}
              onOpenUrl={() => { setOpenUrlError(null); setOpenUrlOpen(true); }}
              onOpenRecentVideo={openRecentVideo}
              onRemoveRecentVideo={(key) => {
                dropAnalysisSnapshot('video', key);
                setRecentVideos((prev) => removeRecent(prev, key));
              }}
              onOpenRecentProject={openRecentProject}
              onRemoveRecentProject={(key) => {
                dropAnalysisSnapshot('project', key);
                setRecentProjects((prev) => removeRecent(prev, key));
              }}
              onClearRecents={clearRecents}
              onAddFolder={() => void addFavoriteFolder()}
              onRemoveFolder={(folderPath) =>
                setFavoriteFolders((prev) => removeFavoriteFolder(prev, folderPath))
              }
              onRefreshFolder={(folderPath) => void refreshFolder(folderPath)}
              onOpenFolderEntry={openFolderEntry}
              onReopenSession={() => void reopenSession()}
              onStartFresh={startFresh}
              missingVideoKeys={missingVideoKeys}
              cachedVideos={cachedVideos}
              onDeleteCachedVideo={(key) => {
                void deleteCachedVideo(key).then(() =>
                  setCachedVideos(listCachedVideos()),
                );
              }}
              onPickAgain={() => fileInputRef.current?.click()}
            />
          )}
          {pendingReopen && !libraryOpen && (
            <div className="library-session reopen-banner" role="status">
              <div>
                <strong>{t('library.pickVideoToContinue')}</strong>
                <p>
                  {pendingReopen.analysisLoaded
                    ? t('library.analysisLoadedPick', {
                        name: pendingReopen.expected.name,
                      })
                    : t('library.pickVideoNamed', {
                        name: pendingReopen.expected.name,
                      })}
                </p>
                <p>
                  {t(
                    pendingReopenReason === 'browser-no-file-access'
                      ? 'library.reopenWhyFirefox'
                      : pendingReopenReason === 'no-handle'
                        ? 'library.reopenWhyNoHandle'
                        : 'library.reopenWhyDesktopMissing',
                  )}
                </p>
                {pendingFolderHint && (
                  <p>{t('library.rememberedFolder', { folder: pendingFolderHint })}</p>
                )}
              </div>
              <div className="group">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    if (isTauri()) {
                      void pickVideoNative(pendingFolderHint).then((picked) => {
                        if (picked) {
                          setPendingReopen(null);
                          loadSource(picked);
                        }
                      });
                    } else {
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  {t('library.pickVideoNamed', {
                    name: pendingReopen.expected.name,
                  })}
                </button>
                <button type="button" onClick={() => setPendingReopen(null)}>
                  {t('library.cancelReopen')}
                </button>
              </div>
            </div>
          )}
          {cacheOffer && !libraryOpen && (
            <div className="library-session reopen-banner" role="status">
              <div>
                <strong>{t('library.cachedCopies')}</strong>
                <p>{t('library.cacheCopyHint')}</p>
              </div>
              <div className="group">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    const offer = cacheOffer;
                    setCacheOffer(null);
                    void storeCachedVideo(offer.key, offer.file).then((result) => {
                      if (result.ok) {
                        setCachedVideos(listCachedVideos());
                        setNotice(t('library.cacheStored', {
                          name: offer.file.name,
                          size: formatBytes(offer.file.size),
                        }));
                      } else {
                        setNotice(t(
                          result.reason === 'too-large'
                            ? 'library.cacheTooLarge'
                            : result.reason === 'quota'
                              ? 'library.cacheQuota'
                              : 'library.cacheFailed',
                          { size: formatBytes(offer.file.size) },
                        ));
                      }
                    });
                  }}
                >
                  {t('library.cacheCopy', { size: formatBytes(cacheOffer.file.size) })}
                </button>
                <button type="button" onClick={() => setCacheOffer(null)}>
                  {t('library.cancelReopen')}
                </button>
              </div>
            </div>
          )}
          {mode === 'capture' && !libraryOpen && (
            <CaptureView
              t={t}
              onOpenRecording={(file) => {
                loadSource(sourceFromFile(file));
                switchMode('observe');
              }}
            />
          )}
          <div
            className={`panes layout-${sourceB ? layout : 'single'}${libraryOpen || mode === 'capture' ? ' panes-hidden' : ''}`}
          >
            {(['A', 'B'] as PaneId[]).map((pane) => {
                const bundle = pane === 'A' ? bundleA : paneB;
                const paneSource = pane === 'A' ? source : sourceB;
                const paneTime = pane === 'A' ? time : timeB;
                const paneVisible = pane === 'A' ? visibleA : visibleB;
                const paneHomography = pane === 'A' ? homographyA : homographyB;
                const panePlane = pane === 'A' ? planeA : planeB;
                const tinted = tint && layout === 'overlay' && sourceB;
                const paneMotionOffset = motionOffsetFor(bundle, paneTime);
                const overlayAnnotations = paneVisible.map((a) => ({
                  ...a,
                  points: a.points.map((point) => shiftPoint(point, paneMotionOffset)),
                  ...(tinted ? { color: PANE_TINT[pane] } : {}),
                  displayLabel: measureLabelFor(a, pane) || undefined,
                }));
                const overlayTracks = bundle.tracks.map((track) => {
                  const mode = effectiveVisibilityMode(track, globalTrackVisibility);
                  return {
                    ...track,
                    // Ball-only view hides detected people only: a
                    // manually seeded/selected track must never vanish.
                    visible:
                      mode !== 'hidden' &&
                      !(ballOnlyView &&
                        track.kind === 'person' &&
                        track.id !== bundle.selectedTrackId),
                    ...(tinted ? { color: PANE_TINT[pane] } : {}),
                    samples: visibleSamplesForMode(track.samples, mode, {
                      time: paneTime,
                      interval: range,
                    }).map((sample) => ({
                      ...sample,
                      point: shiftPoint(sample.point, motionOffsetFor(bundle, sample.time)),
                    })),
                  };
                });
                const isOverlayB = layout === 'overlay' && pane === 'B' && sourceB;
                const basePaneView = pane === 'A' ? viewA : viewB;
                const paneCalibrating = calibrating && activePane === pane;
                const paneView = paneCalibrating
                  ? calibrationView(basePaneView)
                  : basePaneView;
                const paneBox = paneBoxes[pane];
                const content = contentSize(paneBox, paneView.rotation);
                // Visible video rectangle for the zoom minimap.
                const visibleRect = (() => {
                  if (paneView.zoom <= 1.01 || paneBox.width === 0) return null;
                  const corners = [
                    paneToVideo(paneView, paneBox, { x: 0, y: 0 }),
                    paneToVideo(paneView, paneBox, { x: paneBox.width, y: 0 }),
                    paneToVideo(paneView, paneBox, { x: 0, y: paneBox.height }),
                    paneToVideo(paneView, paneBox, {
                      x: paneBox.width,
                      y: paneBox.height,
                    }),
                  ];
                  const xs = corners.map((c) => Math.min(1, Math.max(0, c.x)));
                  const ys = corners.map((c) => Math.min(1, Math.max(0, c.y)));
                  return {
                    left: Math.min(...xs) * 100,
                    top: Math.min(...ys) * 100,
                    width: (Math.max(...xs) - Math.min(...xs)) * 100,
                    height: (Math.max(...ys) - Math.min(...ys)) * 100,
                  };
                })();
                return (
                  <div
                    key={pane}
                    data-pane={pane}
                    className={`pane${activePane === pane && sourceB ? ' pane-active' : ''}${isOverlayB ? ' pane-overlay' : ''}${pane === 'B' && !sourceB ? ' pane-hidden' : ''}${tool === 'pan' ? ' pane-pan' : ''}`}
                    style={{
                      width: paneBox.width,
                      height: paneBox.height,
                      ...(isOverlayB
                        ? {
                            opacity: overlayOpacity,
                            mixBlendMode: blend ? ('difference' as const) : undefined,
                          }
                        : {}),
                    }}
                    onDrop={onDropPane(pane)}
                    onDragOver={(e) => e.preventDefault()}
                    onPointerDown={onPanePointerDown(pane)}
                    onPointerMove={onPanePointerMove(pane)}
                    onPointerUp={onPanePointerUp(pane)}
                    onDoubleClick={() => closePolygon()}
                    onPointerLeave={() => setCursor(null)}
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
                    <div
                      className="pane-content"
                      style={{
                        width: content.width,
                        height: content.height,
                        marginLeft: -content.width / 2,
                        marginTop: -content.height / 2,
                        transform: viewCssTransform(paneView, paneBox),
                      }}
                    >
                    <video
                      ref={pane === 'A' ? videoRef : videoRefB}
                      className={paneSource ? 'video' : 'video hidden'}
                      style={{ filter: viewCssFilter(paneView) }}
                    />
                    {paneSource && (pane === 'A' ? frameOverlay : frameOverlayB) && (
                      <img
                        className="frame-overlay"
                        src={(pane === 'A' ? frameOverlay : frameOverlayB) as string}
                        alt=""
                        aria-hidden="true"
                        style={{ filter: viewCssFilter(paneView) }}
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
                          tool !== 'pan' &&
                          tool !== 'track' &&
                          tool !== 'custom'
                            ? { type: tool, points: draftPoints, color, lineWidth, opacity }
                            : null
                        }
                        customTools={overlayCustomToolsFor(pane, paneTime)}
                        customDraft={
                          activePane === pane &&
                          tool === 'custom' &&
                          activeCustomDef &&
                          customDraftPoints.length > 0
                            ? {
                                points: customDraftPoints,
                                nextName:
                                  activeCustomDef.points[customDraftPoints.length]
                                    ?.name ?? '',
                                color: activeCustomDef.color,
                              }
                            : null
                        }
                        selectedId={bundle.selectedId}
                        calibration={
                          bundle.calibrationMode === 'plane' ? bundle.calibration : []
                        }
                        calibrating={calibrating && activePane === pane}
                        viewportMargin={paneCalibrating ? CALIBRATION_MARGIN : 0}
                        selectedCalibrationIndex={
                          selectedCalibration?.pane === pane
                            ? selectedCalibration.index
                            : null
                        }
                        showGrid={showGrid}
                        showMarkings={showMarkings}
                        markingOpacity={markingOpacity}
                        plane={panePlane}
                        planeOrientation={bundle.planeOrientation ?? 0}
                        preset={planePreset(bundle.presetId)}
                        planeToImage={
                          paneHomography ? invertHomography(paneHomography) : null
                        }
                        cursor={activePane === pane ? cursor : null}
                        tracks={overlayTracks}
                        trackedAngles={overlayAnglesFor(pane, paneTime)}
                        segments={overlaySegmentsFor(pane, paneTime)}
                        centerOfMass={overlayComFor(pane, paneTime)}
                        lineCalibration={
                          calibrating &&
                          activePane === pane &&
                          bundle.calibrationMode === 'line' &&
                          bundle.lineCalibration
                            ? {
                                a: bundle.lineCalibration.a,
                                b: bundle.lineCalibration.b,
                                label: `${bundle.lineCalibration.meters} m`,
                              }
                            : null
                        }
                        lineMetersPerPixel={
                          (pane === 'A' ? lineScaleA : lineScaleB)
                            ?.metersPerPixel ?? null
                        }
                        selectedTrackId={bundle.selectedTrackId}
                        highlightTrackId={activePane === pane ? flashTrackId : null}
                        time={paneTime}
                        trailSeconds={trailSeconds}
                        speedColor={speedColor}
                        smoothingWindow={smoothingWindow}
                        homography={paneHomography}
                        dataOverlay={{
                          ...dataOverlay,
                          hudText: t('overlay.hudText', {
                            tracks: bundle.tracks.filter((track) => track.visible).length,
                            samples: bundle.tracks.reduce((n, track) => n + track.samples.length, 0),
                            ball: bundle.tracks.filter((track) => track.kind === 'ball').length,
                          }),
                          planeSpeedUnit: 'm/s',
                          imageSpeedUnit: t('overlay.imageSpeedUnit'),
                        }}
                        imageOverlays={resolvedOverlaysFor(bundle, paneTime, (pane === 'A' ? meta : metaB).width || 1280)}
                        metronome={metronomeScene(paneTime)}
                        lensGrid={bundle.lens?.enabled ? { k1: bundle.lens.k1, k2: bundle.lens.k2 } : null}
                      />
                    )}
                    </div>
                    {paneSource && visibleRect && (
                      <div className="minimap" aria-hidden="true">
                        <div
                          className="minimap-viewport"
                          style={{
                            left: `${visibleRect.left}%`,
                            top: `${visibleRect.top}%`,
                            width: `${visibleRect.width}%`,
                            height: `${visibleRect.height}%`,
                          }}
                        />
                      </div>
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

        {!focusMode && !libraryOpen && mode !== 'capture' && (
        <>
        {sidePanelOverlays(sidePanelWidth) && (
          <div
            className="sidepanel-spacer"
            style={{ width: SIDE_PANEL_DEFAULT_WIDTH }}
            aria-hidden="true"
          />
        )}
        <div
          className={sidePanelOverlays(sidePanelWidth) ? 'sidepanel-shell overlay' : 'sidepanel-shell'}
          style={{ width: sidePanelWidth }}
        >
        <aside className="sidepanel">
          {mode === 'observe' && (
            <>
              {sourceB && (
                <section aria-label={t('observe.pane')}>
                  <h2>{t('observe.pane')}</h2>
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
                </section>
              )}
              <ObservationPanel
                view={activeView}
                disabled={!activeSource}
                onZoomStep={zoomActiveStep}
                onResetView={() => updateView(activePane, () => DEFAULT_VIEW)}
                onMirror={() =>
                  updateView(activePane, (view) => ({ ...view, mirror: !view.mirror }))
                }
                onRotate={(direction) =>
                  updateView(activePane, (view) => rotateView(view, direction))
                }
                onAdjust={(patch) =>
                  updateView(activePane, (view) => ({ ...view, ...patch }))
                }
                t={t}
              />
              <section aria-label={t('observe.deinterlace')}>
                <h2>{t('observe.deinterlace')}</h2>
                <label className="field">
                  <input
                    type="checkbox"
                    checked={activeDeinterlace}
                    disabled={!activeSource?.path || !isTauri()}
                    onChange={toggleDeinterlace}
                  />{' '}
                  {t('observe.deinterlace')}
                </label>
                {activeProbe && (
                  <p className="hint-text">
                    {isInterlaced(activeProbe.fieldOrder)
                      ? t('observe.fieldOrder', {
                          order: t('observe.fieldInterlaced', {
                            order: activeProbe.fieldOrder,
                          }),
                        })
                      : t('observe.fieldOrder', {
                          order:
                            activeProbe.fieldOrder === 'progressive'
                              ? t('observe.fieldProgressive')
                              : activeProbe.fieldOrder,
                        })}
                  </p>
                )}
                <p className="hint-text">
                  {isTauri()
                    ? t('observe.deinterlaceHint')
                    : t('observe.deinterlaceWeb')}
                </p>
              </section>
              <section aria-label={t('parity.title')}>
                <h2>{t('parity.title')}</h2>
                <div className="parity-grid">
                  <label className="field">
                    {t('parity.aspect')}
                    <select value={aspectOverride} onChange={(e) => setAspectOverride(e.target.value)}>
                      <option value="native">{t('parity.aspectNative')}</option>
                      <option value="4:3">4:3</option>
                      <option value="16:9">16:9</option>
                      <option value="1:1">1:1</option>
                      <option value="9:16">9:16</option>
                    </select>
                  </label>
                  <p className="hint-text">{t('parity.aspectHint')}</p>
                  <h3>{t('parity.waveform')}</h3>
                  <button type="button" disabled={!activeSource} onClick={() => void analyzeWaveform()}>
                    {t('parity.waveformLoad')}
                  </button>
                  <p className="hint-text">{t('parity.waveformHint')}</p>
                  <h3>{t('parity.metronome')}</h3>
                  <label className="field">
                    <input
                      type="checkbox"
                      checked={metronome.enabled}
                      onChange={(e) => setMetronome((prev) => ({ ...prev, enabled: e.target.checked }))}
                    />{' '}
                    {t('parity.metronomeEnable')}
                  </label>
                  <label className="field">
                    {t('parity.metronomeBpm')}
                    <input
                      type="number"
                      min="20"
                      max="300"
                      value={metronome.bpm}
                      onChange={(e) => setMetronome((prev) => ({ ...prev, bpm: Math.max(20, Math.min(300, Number(e.target.value) || 120)) }))}
                    />
                  </label>
                  <label className="field">
                    <input
                      type="checkbox"
                      checked={metronome.sound}
                      onChange={(e) => setMetronome((prev) => ({ ...prev, sound: e.target.checked }))}
                    />{' '}
                    {t('parity.metronomeSound')}
                  </label>
                  <p className="hint-text">{t('parity.metronomeHint')}</p>
                  <h3>{t('parity.workspaces')}</h3>
                  <label className="field">
                    {t('parity.workspaceName')}
                    <input
                      type="text"
                      value={workspaceName}
                      placeholder={t('parity.workspaceName')}
                      aria-label={t('parity.workspaceName')}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                    />
                  </label>
                  <button type="button" disabled={!workspaceName.trim()} onClick={saveNamedWorkspace}>
                    {t('parity.workspaceSave')}
                  </button>
                  {workspaces.map((workspace) => (
                    <div className="workspace-row" key={workspace.id}>
                      <span>{workspace.name}</span>
                      <button type="button" onClick={() => loadWorkspaceById(workspace)}>
                        {t('parity.workspaceLoad')}
                      </button>
                      <button
                        type="button"
                        onClick={() => persistWorkspaces(removeWorkspace(workspaces, workspace.id))}
                      >
                        {t('parity.workspaceDelete')}
                      </button>
                    </div>
                  ))}
                  <p className="hint-text">{t('parity.workspaceHint')}</p>
                  <h3>{t('parity.shortcuts')}</h3>
                  {(['play', 'stepForward', 'stepBack', 'loopIn', 'loopOut', 'keyframe', 'focus'] as ShortcutAction[]).map((action) => (
                    <div className="shortcut-row" key={action}>
                      <span>{t(`parity.shortcut.${action}` as TranslationKey)}</span>
                      <input
                        type="text"
                        readOnly
                        value={shortcuts[action]}
                        aria-label={t(`parity.shortcut.${action}` as TranslationKey)}
                        onKeyDown={(e) => {
                          e.preventDefault();
                          const result = remapShortcut(shortcuts, action, e.key);
                          if (result.conflict) {
                            setNotice(t('parity.shortcutConflict', { key: e.key, action: result.conflict }));
                            return;
                          }
                          setShortcuts(result.map);
                          try {
                            storageSet('kinetika-shortcuts-v1', JSON.stringify(result.map));
                          } catch {
                            // Best effort persistence.
                          }
                        }}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setShortcuts({ ...DEFAULT_SHORTCUTS });
                      try {
                        storageSet('kinetika-shortcuts-v1', JSON.stringify(DEFAULT_SHORTCUTS));
                      } catch {
                        // Best effort persistence.
                      }
                    }}
                  >
                    {t('parity.shortcutReset')}
                  </button>
                  <p className="hint-text">{t('parity.shortcutHint')}</p>
                </div>
              </section>
              <section aria-label={t('observe.tools')}>
                <h2>{t('observe.tools')}</h2>
                <Toolbar
                  mode="observe"
                  modeTools={MODE_TOOLS.observe}
                  activeTool={tool}
                  disabled={!activeSource}
                  onSelect={selectTool}
                />
                <p className="hint-text">
                  {t(TOOLS.find((item) => item.id === tool)?.hintKey ?? 'tools.hintPan')}
                </p>
              </section>
            </>
          )}

          {mode === 'compare' && (
          <section aria-label={t('compare.title')}>
            <h2>{t('compare.title')}</h2>
            <div className="group">
              <button type="button" disabled={!source} onClick={() => void openPickerB()}>
                {t('compare.openSecond')}
              </button>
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
                    onClick={syncHere}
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
                {sourceB.path && (!proxyPathB || proxyDeinterlaceB !== deinterlaceB) && (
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
          )}

          {mode === 'annotate' && (
          <section aria-label={t('tools.label')}>
            <h2>{t('tools.label')}</h2>
            <Toolbar
              mode="annotate"
              modeTools={MODE_TOOLS.annotate}
              activeTool={tool}
              disabled={!activeSource}
              onSelect={selectTool}
            />
            <p className="hint-text">
              {tool === 'custom' && activeCustomDef
                ? t('tools.hintCustom', {
                    name: activeCustomDef.name,
                    next:
                      activeCustomDef.points[customDraftPoints.length]?.name ??
                      activeCustomDef.points[0]?.name ??
                      '',
                  })
                : (calibrationHint ??
                  t(
                    TOOLS.find((item) => item.id === tool)?.hintKey ??
                      'tools.hintSelect',
                  ))}
            </p>
            <div className="tool-options">
              <span className="field">
                {t('tools.color')}
                <span className="swatches">
                  {activePalette.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      className={
                        (selectedAnnotation?.color ?? color) === swatch
                          ? 'swatch active'
                          : 'swatch'
                      }
                      style={{ background: swatch }}
                      aria-label={swatch}
                      onClick={() => {
                        setColor(swatch);
                        if (selectedAnnotation) {
                          pushHistory(activePane);
                          updateAnnotation(selectedAnnotation.id, { color: swatch });
                        }
                      }}
                    />
                  ))}
                  <input
                    type="color"
                    value={selectedAnnotation?.color ?? color}
                    aria-label={t('tools.color')}
                    onChange={(e) => {
                      setColor(e.target.value);
                      if (selectedAnnotation) {
                        pushHistoryCoalesced(`color-${selectedAnnotation.id}`);
                        updateAnnotation(selectedAnnotation.id, {
                          color: e.target.value,
                        });
                      }
                    }}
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
              <label className="field">
                {t('tools.labelText')}
                <input
                  type="text"
                  value={selectedAnnotation ? (selectedAnnotation.text ?? '') : textInput}
                  placeholder={t('tools.textPlaceholder')}
                  onChange={(e) => {
                    if (selectedAnnotation) {
                      pushHistoryCoalesced(`label-${selectedAnnotation.id}`);
                      updateAnnotation(selectedAnnotation.id, {
                        text: e.target.value,
                      });
                    } else {
                      setTextInput(e.target.value);
                    }
                  }}
                />
              </label>
              <label className="field">
                {t('tools.lineWidth')}
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={0.5}
                  value={selectedAnnotation?.lineWidth ?? lineWidth}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    setLineWidth(value);
                    if (selectedAnnotation) {
                      pushHistoryCoalesced(`width-${selectedAnnotation.id}`);
                      updateAnnotation(selectedAnnotation.id, { lineWidth: value });
                    }
                  }}
                />
                <span>{(selectedAnnotation?.lineWidth ?? lineWidth).toFixed(1)}</span>
              </label>
              <label className="field">
                {t('tools.opacity')}
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={selectedAnnotation?.opacity ?? opacity}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    setOpacity(value);
                    if (selectedAnnotation) {
                      pushHistoryCoalesced(`opacity-${selectedAnnotation.id}`);
                      updateAnnotation(selectedAnnotation.id, { opacity: value });
                    }
                  }}
                />
                <span>
                  {Math.round((selectedAnnotation?.opacity ?? opacity) * 100)}%
                </span>
              </label>
              <p className="hint-text">{t('tools.styleHint')}</p>
              {selectedAnnotation && (
                <>
                  <label className="field">
                    {t('parity.fadeIn')}
                    <input
                      type="number"
                      min="0"
                      max="10"
                      step="0.1"
                      value={selectedAnnotation.fadeInSec ?? 0}
                      onChange={(e) => updateAnnotation(selectedAnnotation.id, { fadeInSec: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  <label className="field">
                    {t('parity.fadeOut')}
                    <input
                      type="number"
                      min="0"
                      max="10"
                      step="0.1"
                      value={selectedAnnotation.fadeOutSec ?? 0}
                      onChange={(e) => updateAnnotation(selectedAnnotation.id, { fadeOutSec: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                  {selectedAnnotation.type === 'stopwatch' && (
                    <label className="field">
                      {t('parity.stopwatchFactor')}
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={selectedAnnotation.stopwatchFactor ?? 1}
                        onChange={(e) => updateAnnotation(selectedAnnotation.id, { stopwatchFactor: Math.max(0.01, Number(e.target.value) || 1) })}
                      />
                    </label>
                  )}
                </>
              )}
              {(activeBundle.imageOverlays ?? []).length > 0 && (
                <div className="tool-options">
                  <h3>{t('parity.imageOverlays')}</h3>
                  {(activeBundle.imageOverlays ?? []).map((overlay) => (
                    <div key={overlay.id} className="parity-grid">
                      <span>{overlay.name}</span>
                      <label className="field">
                        {t('parity.overlayOpacity')}
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.05"
                          value={overlay.opacity}
                          onChange={(e) =>
                            updateBundle(activePane, (bundle) => ({
                              ...bundle,
                              imageOverlays: (bundle.imageOverlays ?? []).map((item) =>
                                item.id === overlay.id ? { ...item, opacity: Number(e.target.value) } : item,
                              ),
                            }))
                          }
                        />
                      </label>
                      <label className="field">
                        {t('parity.overlayScale')}
                        <input
                          type="range"
                          min="0.05"
                          max="3"
                          step="0.05"
                          value={Math.min(3, overlay.scale * (overlay.width / Math.max(2, (activePane === 'A' ? meta : metaB).width || 1280)) / 0.3)}
                          onChange={(e) =>
                            updateBundle(activePane, (bundle) => ({
                              ...bundle,
                              imageOverlays: (bundle.imageOverlays ?? []).map((item) =>
                                item.id === overlay.id
                                  ? { ...item, scale: (Number(e.target.value) * 0.3 * ((activePane === 'A' ? meta : metaB).width || 1280)) / item.width }
                                  : item,
                              ),
                            }))
                          }
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            imageOverlays: (bundle.imageOverlays ?? []).filter((item) => item.id !== overlay.id),
                          }))
                        }
                      >
                        {t('parity.overlayRemove')}
                      </button>
                    </div>
                  ))}
                  <p className="hint-text">{t('parity.overlayHint')}</p>
                </div>
              )}
              {tool === 'polygon' && draftPoints.length >= 3 && (
                <button type="button" onClick={closePolygon}>
                  {t('tools.closePolygon')}
                </button>
              )}
              {selectedAnnotation?.type === 'stopwatch' && (
                <div className="tool-options">
                  <h3>{t('stopwatch.title')}</h3>
                  <p className="hint-text">
                    {t('stopwatch.state', {
                      start: formatTimecode(
                        selectedAnnotation.stopwatchStart ?? selectedAnnotation.time,
                      ).slice(3),
                      end:
                        selectedAnnotation.stopwatchEnd === null ||
                        selectedAnnotation.stopwatchEnd === undefined
                          ? t('stopwatch.running')
                          : formatTimecode(selectedAnnotation.stopwatchEnd).slice(3),
                    })}
                  </p>
                  <span className="group">
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        const at = timeOf(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          stopwatchStart: at,
                          time: Math.min(selectedAnnotation.time, at),
                        });
                      }}
                    >
                      {t('stopwatch.setStart')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          stopwatchEnd: timeOf(activePane),
                        });
                      }}
                    >
                      {t('stopwatch.setEnd')}
                    </button>
                    <button
                      type="button"
                      disabled={
                        selectedAnnotation.stopwatchEnd === null ||
                        selectedAnnotation.stopwatchEnd === undefined
                      }
                      onClick={() => {
                        pushHistory(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          stopwatchEnd: null,
                        });
                      }}
                    >
                      {t('stopwatch.clearEnd')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        const at = timeOf(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          stopwatchStart: at,
                          stopwatchEnd: null,
                          time: Math.min(selectedAnnotation.time, at),
                        });
                      }}
                    >
                      {t('stopwatch.reset')}
                    </button>
                  </span>
                </div>
              )}
              {selectedAnnotation?.type === 'counter' && (
                <div className="tool-options">
                  <h3>{t('counter.title')}</h3>
                  <span className="group">
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          counterValue: (selectedAnnotation.counterValue ?? 0) - 1,
                        });
                      }}
                    >
                      {t('counter.decrement')}
                    </button>
                    <label className="field">
                      {t('counter.value')}
                      <input
                        type="number"
                        value={selectedAnnotation.counterValue ?? 0}
                        onChange={(e) => {
                          pushHistoryCoalesced(`counter-${selectedAnnotation.id}`);
                          updateAnnotation(selectedAnnotation.id, {
                            counterValue: Number(e.target.value) || 0,
                          });
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        updateAnnotation(selectedAnnotation.id, {
                          counterValue: (selectedAnnotation.counterValue ?? 0) + 1,
                        });
                      }}
                    >
                      {t('counter.increment')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushHistory(activePane);
                        updateAnnotation(selectedAnnotation.id, { counterValue: 0 });
                      }}
                    >
                      {t('counter.reset')}
                    </button>
                  </span>
                </div>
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
            <PresetsPanel
              presets={presets}
              onApply={applyPreset}
              onSave={savePreset}
              onRename={(id, name) =>
                persistPresets(renamePreset(presets, id, name))
              }
              onDelete={(id) => persistPresets(removePreset(presets, id))}
              onExport={exportPresets}
              onImportFile={(file) => void importPresetsFile(file)}
            />
            <CustomToolsPanel
              definitions={customDefs}
              builtinIds={builtinCustomIds}
              activeDefId={activeCustomDef?.id ?? null}
              placing={
                tool === 'custom' && activeCustomDef
                  ? {
                      nextName:
                        activeCustomDef.points[customDraftPoints.length]
                          ?.name ?? '',
                      done: customDraftPoints.length,
                      total: activeCustomDef.points.length,
                    }
                  : null
              }
              placedCount={activeBundle.customTools.length}
              selectedPlaced={selectedPlacedCustom}
              durationOption={durationOption}
              onDurationChange={setDurationOption}
              onPlace={placeCustomTool}
              onEdit={(definition) => setCustomEditor({ initial: definition })}
              onDeleteDef={(id) =>
                persistCustomDefs(customDefs.filter((def) => def.id !== id))
              }
              onDeletePlaced={deletePlacedCustom}
              onExportCsv={exportCustomToolsCsv}
            />
            <section className="group-box" aria-label={t('kva.title')}>
              <h3>{t('kva.title')}</h3>
              <p className="hint-text">{t('kva.hint')}</p>
              <button
                type="button"
                disabled={!activeSource}
                onClick={() => kvaInputRef.current?.click()}
              >
                {t('kva.open')}
              </button>
            </section>
          </section>
          )}

          {mode === 'measure' && (
          <>
          <MeasureSection
            title={t('measure.stepVideo')}
            subtitle={t('measure.stepVideoSub')}
            summary={activeSource ? t('measure.videoLoaded', { name: activeSource.name }) : t('measure.videoNone')}
            open={measureSections.video}
            onToggle={() => toggleMeasureStep('video')}
          >
            {activeSource ? (
              <>
                <p className="hint-text" role="status">{activeSource.name}</p>
                <button type="button" onClick={() => void openPicker()}>
                  {t('measure.videoChange')}
                </button>
              </>
            ) : (
              <>
                <p className="hint-text">{t('measure.videoHint')}</p>
                <button type="button" className="primary pipeline-start" onClick={() => void openPicker()}>
                  {t('openVideo')}
                </button>
              </>
            )}
            <span className="group">
              <button type="button" disabled={undoStack.length === 0} onClick={undo}>
                {t('tools.undo')}
              </button>
              <button type="button" disabled={redoStack.length === 0} onClick={redo}>
                {t('tools.redo')}
              </button>
            </span>
          </MeasureSection>
          <MeasureSection
            title={t('measure.stepCalibrate')}
            subtitle={t('measure.stepCalibrateSub')}
            summary={(() => {
              const summary = calibrationSummary({
                mode: activeBundle.calibrationMode,
                presetName: t(
                  `calibration.preset.${activeBundle.presetId}` as TranslationKey,
                ).replace(/\s[\d.,x×]+$/, ''),
                width: activeBundle.planeWidth,
                height: activeBundle.planeHeight,
                pointCount: activeBundle.calibration.length,
                lineMeters: activeBundle.lineCalibration?.meters ?? null,
              });
              return t(summary.key as TranslationKey, summary.params);
            })()}
            open={measureSections.calibrate}
            onToggle={() => toggleMeasureStep('calibrate')}
          >
            <div className="group" role="group" aria-label={t('calibration.title')}>
              {(
                [
                  ['none', 'calibration.modeNone'],
                  ['line', 'calibration.modeLine'],
                  ['plane', 'calibration.modePlane'],
                ] as const
              ).map(([modeValue, labelKey]) => (
                <button
                  key={modeValue}
                  type="button"
                  className={
                    activeBundle.calibrationMode === modeValue ? 'active' : ''
                  }
                  aria-pressed={activeBundle.calibrationMode === modeValue}
                  onClick={() => switchCalibrationMode(modeValue)}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
            {activeBundle.calibrationMode === 'none' && (
              <p className="hint-text">{t('calibration.noneHint')}</p>
            )}
            {activeBundle.calibrationMode === 'line' && (
              <>
                <div className="group">
                  <button
                    type="button"
                    className={calibrating ? 'active' : ''}
                    disabled={!activeSource}
                    onClick={() => selectTool(calibrating ? 'select' : 'calibrate')}
                  >
                    {calibrating ? t('calibration.lineStop') : t('calibration.lineStart')}
                  </button>
                  <button
                    type="button"
                    disabled={!activeBundle.lineCalibration}
                    onClick={() => {
                      pushHistory(activePane);
                      updateBundle(activePane, (bundle) => ({
                        ...bundle,
                        lineCalibration: null,
                      }));
                    }}
                  >
                    {t('calibration.lineReset')}
                  </button>
                </div>
                <label className="field">
                  {t('calibration.lineMeters')}
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    key={`line-m-${activePane}-${activeBundle.lineCalibration?.meters ?? ''}`}
                    defaultValue={activeBundle.lineCalibration?.meters ?? 1}
                    disabled={!activeBundle.lineCalibration}
                    onBlur={(e) => {
                      const meters = Number(e.target.value);
                      if (!(meters > 0) || !activeBundle.lineCalibration) return;
                      if (meters === activeBundle.lineCalibration.meters) return;
                      pushHistory(activePane);
                      updateBundle(activePane, (bundle) => ({
                        ...bundle,
                        lineCalibration: bundle.lineCalibration
                          ? { ...bundle.lineCalibration, meters }
                          : bundle.lineCalibration,
                      }));
                    }}
                  />
                </label>
                {lineQuality.scale ? (
                  <p className="hint-text">
                    {t('calibration.lineScale', {
                      pxPerMeter: lineQuality.scale.pixelsPerMeter.toFixed(1),
                      pixels: Math.round(lineQuality.scale.pixelLength),
                      meters: activeBundle.lineCalibration?.meters ?? 0,
                    })}
                  </p>
                ) : (
                  <p className="hint-text">{t('calibration.lineInvalid')}</p>
                )}
                {lineQuality.warnings.includes('tooShort') && lineQuality.scale && (
                  <p className="hint-text warning-text">
                    {t('calibration.lineTooShort', {
                      pixels: Math.round(lineQuality.scale.pixelLength),
                    })}
                  </p>
                )}
                <p className="hint-text">{t('calibration.lineNote')}</p>
              </>
            )}
            {activeBundle.calibrationMode === 'plane' && (
              <>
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
              <button type="button" onClick={rotateCourt}>
                {t('calibration.rotateCourt')}
              </button>
              <span className="hint-text">
                {t('calibration.orientation', {
                  degrees: activeBundle.planeOrientation ?? 0,
                  layout: t(
                    (activeBundle.planeOrientation ?? 0) % 180 === 0
                      ? 'calibration.orientationHorizontal'
                      : 'calibration.orientationVertical',
                  ),
                })}
              </span>
            </div>
            <p className="hint-text">{t('calibration.orientationHint')}</p>
            <div className="group">
              <button
                type="button"
                className={calibrating ? 'active' : ''}
                disabled={!activeSource}
                onClick={() => selectTool(calibrating ? 'select' : 'calibrate')}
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
            {hasCourtMarkings(activeBundle.presetId) && (
              <>
                <div className="group">
                  <label className="field">
                    <input
                      type="checkbox"
                      checked={showMarkings}
                      onChange={(e) => setShowMarkings(e.target.checked)}
                    />
                    {t('court.showMarkings')}
                  </label>
                  <label className="field">
                    {t('court.markingOpacity')}
                    <input
                      type="range"
                      min="0.1"
                      max="1"
                      step="0.05"
                      value={markingOpacity}
                      onChange={(e) => setMarkingOpacity(Number(e.target.value))}
                    />
                  </label>
                </div>
                <p className="hint-text">{t('court.alignHint')}</p>
                <h3>{t('court.anchorsTitle')}</h3>
                <p className="hint-text">{t('court.anchorsHint')}</p>
                <ul className="anchor-list">
                  {courtAnchors(activeBundle.presetId, { width: activeBundle.planeWidth, height: activeBundle.planeHeight }, activeBundle.planeOrientation ?? 0).map((anchor) => {
                    const placed = activeBundle.calibration.some(
                      (point) => point.targetId === anchor.id,
                    );
                    const pending =
                      pendingAnchor?.pane === activePane &&
                      pendingAnchor.anchor.id === anchor.id;
                    return (
                      <li key={anchor.id}>
                        <span>
                          {t(`court.anchor.${anchor.labelKey}` as TranslationKey)}
                          {' '}({anchor.plane.x.toFixed(2)}, {anchor.plane.y.toFixed(2)} m)
                        </span>
                        {placed ? (
                          <button
                            type="button"
                            onClick={() => {
                              pushHistory(activePane);
                              updateBundle(activePane, (bundle) => ({
                                ...bundle,
                                calibration: bundle.calibration.filter(
                                  (point) => point.targetId !== anchor.id,
                                ),
                              }));
                            }}
                          >
                            {t('court.anchorRemove')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={pending ? 'active' : ''}
                            disabled={!activeSource}
                            onClick={() => {
                              if (pending) {
                                setPendingAnchor(null);
                                return;
                              }
                              setPendingAnchor({ pane: activePane, anchor });
                              selectTool('calibrate');
                            }}
                          >
                            {pending
                              ? t('court.anchorPending')
                              : t('court.anchorAdd')}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            <h3>{t('calibration.qualityTitle')}</h3>
            {planeQuality.warnings.map((warning) => (
              <p className="hint-text warning-text" key={warning}>
                {t(
                  warning === 'tooFewPoints'
                    ? 'calibration.warnTooFew'
                    : warning === 'degenerate'
                      ? 'calibration.warnDegenerate'
                      : warning === 'nearCollinear'
                        ? 'calibration.warnNearCollinear'
                        : warning === 'tinyCoverage'
                          ? 'calibration.warnTinyCoverage'
                          : 'calibration.warnHighResidual',
                  {
                    coverage: (planeQuality.coverage * 100).toFixed(1),
                    max: (planeQuality.maxM ?? 0).toFixed(3),
                  },
                )}
              </p>
            ))}
            {planeQuality.residuals.length > 0 &&
              planeQuality.meanM !== null &&
              planeQuality.maxM !== null &&
              planeQuality.rmsM !== null && (
                <>
                  <p className="hint-text">
                    {t('calibration.residualSummary', {
                      mean: planeQuality.meanM.toFixed(3),
                      max: planeQuality.maxM.toFixed(3),
                      rms: planeQuality.rmsM.toFixed(3),
                      coverage: (planeQuality.coverage * 100).toFixed(1),
                    })}
                  </p>
                  <ul className="residual-list">
                    {planeQuality.residuals.map((residual, index) => (
                      <li
                        key={residual.targetId}
                        className={
                          residual.planeErrorM > 0.15
                            ? 'residual-bad'
                            : residual.planeErrorM > 0.05
                              ? 'residual-warn'
                              : 'residual-ok'
                        }
                      >
                        {t('calibration.residualPoint', {
                          index: index + 1,
                          error: residual.planeErrorM.toFixed(3),
                          pixels:
                            residual.imageErrorPx === null
                              ? '—'
                              : residual.imageErrorPx.toFixed(1),
                        })}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            <h3>{t('mini.title')}</h3>
            <MiniPlane
              plane={plane}
              planeOrientation={activeBundle.planeOrientation ?? 0}
              preset={preset}
              showMarkings={showMarkings}
              markingOpacity={markingOpacity}
              markers={miniMarkers}
              cursorPlane={cursorPlane}
              paths={miniPaths}
              calibrationPoints={activeBundle.calibration.map((point, index) => {
                const residual = planeQuality.residuals[index];
                return {
                  plane: point.plane,
                  color:
                    residual && residual.planeErrorM > 0.15
                      ? '#ff5252'
                      : residual && residual.planeErrorM > 0.05
                        ? '#ffd740'
                        : '#69f0ae',
                };
              })}
            />
              </>
            )}
                      <PanelSubsection title={t('measure.correctionsTitle')} open={measureSubGroups.corrections} onToggle={() => toggleMeasureSubGroup('corrections')}>

            <h3>{t('parity.lens')}</h3>
            <label className="field">
              <input
                type="checkbox"
                checked={activeBundle.lens?.enabled ?? false}
                onChange={(e) =>
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    lens: { ...(bundle.lens ?? DEFAULT_LENS_DISTORTION), enabled: e.target.checked },
                  }))
                }
              />{' '}
              {t('parity.lensEnable')}
            </label>
            <label className="field">
              {t('parity.lensK1')} {(activeBundle.lens?.k1 ?? 0).toFixed(2)}
              <input
                type="range"
                min="-0.6"
                max="0.6"
                step="0.01"
                value={activeBundle.lens?.k1 ?? 0}
                onChange={(e) =>
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    lens: { ...(bundle.lens ?? DEFAULT_LENS_DISTORTION), enabled: true, k1: Number(e.target.value) },
                  }))
                }
              />
            </label>
            <label className="field">
              {t('parity.lensK2')} {(activeBundle.lens?.k2 ?? 0).toFixed(2)}
              <input
                type="range"
                min="-0.4"
                max="0.4"
                step="0.01"
                value={activeBundle.lens?.k2 ?? 0}
                onChange={(e) =>
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    lens: { ...(bundle.lens ?? DEFAULT_LENS_DISTORTION), enabled: true, k2: Number(e.target.value) },
                  }))
                }
              />
            </label>
            <p className="hint-text">{t('parity.lensHint')}</p>
            <h3>{t('parity.cameraMotion')}</h3>
            <label className="field">
              <input
                type="checkbox"
                checked={activeBundle.cameraMotion?.enabled ?? false}
                onChange={(e) =>
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    cameraMotion: {
                      enabled: e.target.checked,
                      trackId: bundle.cameraMotion?.trackId ?? bundle.selectedTrackId,
                    },
                  }))
                }
              />{' '}
              {t('parity.cameraMotionEnable')}
            </label>
            <label className="field">
              {t('parity.cameraMotionTrack')}
              <select
                value={activeBundle.cameraMotion?.trackId ?? ''}
                onChange={(e) =>
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    cameraMotion: { enabled: true, trackId: e.target.value || null },
                  }))
                }
              >
                <option value="">—</option>
                {activeBundle.tracks.map((track) => (
                  <option key={track.id} value={track.id}>
                    {track.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="hint-text">{t('parity.cameraMotionHint')}</p>
          
            </PanelSubsection>
          </MeasureSection>
          <MeasureSection
            title={t('measure.stepTrack')}
            subtitle={t('measure.stepTrackSub')}
            summary={(() => {
              const summary = trackSummary(
                activeBundle.tracks.length,
                activeBundle.tracks.reduce(
                  (total, track) => total + track.samples.length, 0,
                ),
              );
              return t(summary.key as TranslationKey, summary.params);
            })()}
            open={measureSections.track}
            onToggle={() => toggleMeasureStep('track')}
          >
            <div className="track-mode-toggle" role="group" aria-label={t('measure.stepTrack')}>
              <button
                type="button"
                className={trackMode === 'select' ? 'active' : ''}
                aria-pressed={trackMode === 'select'}
                onClick={() => { setTrackMode('select'); selectTool('track'); }}
              >
                <strong>{t('measure.trackModeSelect')}</strong>
                <span>{t('measure.trackModeSelectSub')}</span>
              </button>
              <button
                type="button"
                className={trackMode === 'auto' ? 'active' : ''}
                aria-pressed={trackMode === 'auto'}
                onClick={() => setTrackMode('auto')}
              >
                <strong>{t('measure.trackModeAuto')}</strong>
                <span>{t('measure.trackModeAutoSub')}</span>
              </button>
            </div>
            <div className="pipeline-interval">
              <strong>{t('measure.interval')}</strong>
              <span role="status">
                {range
                  ? t('measure.intervalRange', {
                      start: formatTimecode(range.start).slice(3),
                      end: formatTimecode(range.end).slice(3),
                      seconds: (range.end - range.start).toFixed(1),
                    })
                  : t('measure.intervalWhole')}
              </span>
              {range && (
                <label className="field">
                  <input
                    type="checkbox"
                    checked={detectLoopOnly}
                    onChange={(e) => setDetectLoopOnly(e.target.checked)}
                  />
                  {t('measure.intervalUse')}
                </label>
              )}
              {!range && <span className="hint-text">{t('measure.intervalHint')}</span>}
              {range && <span className="hint-text">{t('measure.intervalSaved')}</span>}
            </div>
            <PanelSubsection
              title={t('measure.config')}
              summary={trackMode === 'auto'
                ? t('measure.configSummaryAuto', {
                    method: t(detectMethod === 'both' ? 'detect.methodBoth' : detectMethod === 'yolo' ? 'detect.methodYolo' : 'detect.methodMotion'),
                    sensitivity: t(detectSensitivity <= 0.3 ? 'detect.sensitivityLow' : detectSensitivity <= 0.5 ? 'detect.sensitivityMedium' : detectSensitivity <= 0.7 ? 'detect.sensitivityHigh' : 'detect.sensitivityMax'),
                    fps: detectSampleFps,
                    min: detectMinBallPx,
                    max: detectMaxBallPx,
                    players: t(detectPeople ? 'measure.configPlayers' : 'measure.configNoPlayers'),
                  })
                : t('measure.configSummarySelect', {
                    template: templateSize,
                    radius: searchRadius,
                    threshold: matchThreshold.toFixed(1),
                  })}
              open={measureSubGroups.trackConfig}
              onToggle={() => toggleMeasureSubGroup('trackConfig')}
            >
              <p className="hint-text">{t('measure.configHint')}</p>
            {trackMode === 'select' && (
            <>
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
            <PanelSubsection title={t('measure.advanced')} open={measureSubGroups.trackAdvanced} onToggle={() => toggleMeasureSubGroup('trackAdvanced')}>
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
              {(['arrows', 'labels', 'boxes', 'hud'] as const).map((key) => (
                <label className="field" key={key}>
                  <input
                    type="checkbox"
                    checked={dataOverlay[key]}
                    onChange={(e) => setDataOverlay((prev) => ({ ...prev, [key]: e.target.checked }))}
                  />
                  {t(`overlay.${key}` as TranslationKey)}
                </label>
              ))}
              <label className="field">
                {t('tracks.templateSize')}
                <select
                  value={templateSize}
                  onChange={(e) => setTemplateSize(Number(e.target.value))}
                >
                  {[15, 21, 25, 31, 41].map((size) => (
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
              <label className="field">
                {t('tracks.searchRadius')}
                <select
                  value={searchRadius}
                  onChange={(e) => setSearchRadius(Number(e.target.value))}
                >
                  {[60, 90, 100, 130, 170].map((radius) => (
                    <option key={radius} value={radius}>
                      {radius}px
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <input
                  type="checkbox"
                  checked={gravityFlight}
                  onChange={(e) => setGravityFlight(e.target.checked)}
                />
                {t('tracks.gravityFlight')}
              </label>
              <button
                type="button"
                disabled={!activeSource || !selectedTrack || autoTracking}
                onClick={() => void runAutoTrack(-1)}
              >
                {t('tracks.autoBackward')}
              </button>
              <label className="field">
                <input
                  type="checkbox"
                  checked={showTrackDiagnostics}
                  onChange={(e) => setShowTrackDiagnostics(e.target.checked)}
                />
                {t('tracks.diagnostics')}
              </label>
              {showTrackDiagnostics && trackDiagnostics && (
                <p className="hint-text" role="status">
                  {t('tracks.diagnosticsLine', {
                    frame: trackDiagnostics.frame,
                    similarity: trackDiagnostics.similarity.toFixed(2),
                    confidence: trackDiagnostics.confidence.toFixed(2),
                    radius: trackDiagnostics.radius,
                    x: trackDiagnostics.searchX.toFixed(3),
                    y: trackDiagnostics.searchY.toFixed(3),
                    status: trackDiagnostics.status,
                  })}
                </p>
              )}
              <p className="hint-text">{t('tracks.keysHint')}</p>
            </div>
            </PanelSubsection>
            </>
            )}
            {trackMode === 'auto' && (
            <div className="group">
<div className="detect-panel">
                
                <p className="hint-text">{t('detect.hint')}</p>
                <label className="field">
                  {t('detect.method')}
                  <select
                    value={detectMethod}
                    onChange={(e) => {
                      const next = e.target.value as 'yolo' | 'motion' | 'both';
                      setDetectMethod(next);
                    }}
                  >
                    <option value="both">{t('detect.methodBoth')}</option>
                    <option value="yolo">{t('detect.methodYolo')}</option>
                    <option value="motion">{t('detect.methodMotion')}</option>
                  </select>
                </label>
                <label className="field">
                  <input
                    type="checkbox"
                    checked={detectPeople}
                    onChange={(e) => setDetectPeople(e.target.checked)}
                  />
                  {t('detect.classPerson')}
                </label>
                <p className="hint-text">{t('detect.createPeopleHint')}</p>
                {detectMethod === 'both' && (
                  <p className="hint-text" role="status">{t('detect.peopleForced')}</p>
                )}
                {detectMethod !== 'yolo' && (
                  <>
                    <p className="hint-text">{t('detect.motionHint')}</p>
                    {detectMethod === 'motion' && (
                      <p className="hint-text" role="status">{t('detect.motionNoExclusion')}</p>
                    )}
                    <label className="field">
                      {t('detect.motionSensitivity')}
                      <select value={detectSensitivity} onChange={(e) => setDetectSensitivity(Number(e.target.value))}>
                        <option value={0.3}>{t('detect.sensitivityLow')}</option>
                        <option value={0.5}>{t('detect.sensitivityMedium')}</option>
                        <option value={0.7}>{t('detect.sensitivityHigh')}</option>
                        <option value={0.9}>{t('detect.sensitivityMax')}</option>
                      </select>
                    </label>
                    <label className="field">
                      {t('detect.motionMinPx')}
                      <select value={detectMinBallPx} onChange={(e) => setDetectMinBallPx(Number(e.target.value))}>
                        {[4, 6, 8, 12].map((v) => (
                          <option key={v} value={v}>{v}px</option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      {t('detect.motionMaxPx')}
                      <select value={detectMaxBallPx} onChange={(e) => setDetectMaxBallPx(Number(e.target.value))}>
                        {[24, 32, 42, 60, 90].map((v) => (
                          <option key={v} value={v}>{v}px</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <PanelSubsection title={t('measure.advanced')} open={detectGroups.params} onToggle={() => toggleDetectGroup('params')}>
                {detectModelChecking ? (
                  <p className="hint-text" role="status">{t('detect.modelChecking')}</p>
                ) : detectModelName ? (
                  <p className="hint-text" role="status">
                    {detectProvider
                      ? t('detect.modelReady', {
                          name: detectModelName,
                          size: ((CURATED_MODELS[0]?.sizeBytes ?? 0) / 1_000_000).toFixed(1),
                          provider: detectProvider === 'webgpu' ? t('detect.providerGpu') : t('detect.providerCpu'),
                        })
                      : t('detect.modelCached', { name: detectModelName })}
                  </p>
                ) : (
                  <>
                    <p className="hint-text">{t('detect.modelNone')}</p>
                    <p className="hint-text">{t('detect.cacheOriginNote', { origin: window.location.origin })}</p>
                    <p className="hint-text">
                      {t('detect.license', {
                        name: CURATED_MODELS[0]?.name ?? '',
                        size: ((CURATED_MODELS[0]?.sizeBytes ?? 0) / 1_000_000).toFixed(1),
                        license: CURATED_MODELS[0]?.license ?? '',
                      })}
                    </p>
                    <button
                      type="button"
                      className="primary"
                      disabled={detectBusy}
                      onClick={() => void downloadRecommendedModel()}
                    >
                      {detectDownloadPct !== null
                        ? t('detect.downloading', { percent: detectDownloadPct })
                        : t('detect.downloadRecommended')}
                    </button>
                  </>
                )}
                {detectDownloadFallback && !detectModelName && (
                  <div className="detect-fallback" role="status">
                    <h5>{t('detect.fallbackTitle')}</h5>
                    <p className="hint-text">
                      {t('detect.fallbackStep1', {
                        name: CURATED_MODELS[0]?.name ?? '',
                        size: ((CURATED_MODELS[0]?.sizeBytes ?? 0) / 1_000_000).toFixed(1),
                        license: CURATED_MODELS[0]?.license ?? '',
                      })}
                    </p>
                    <a
                      className="button-link"
                      href={CURATED_MODELS[0]?.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t('detect.fallbackOpen')}
                    </a>
                    <p className="hint-text">{t('detect.fallbackStep2')}</p>
                    <button
                      type="button"
                      className="primary"
                      disabled={detectBusy}
                      onClick={() => detectModelInputRef.current?.click()}
                    >
                      {t('detect.fallbackLoad')}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  disabled={detectBusy}
                  onClick={() => detectModelInputRef.current?.click()}
                >
                  {t('detect.loadLocal')}
                </button>
                <input
                  ref={detectModelInputRef}
                  type="file"
                  accept=".onnx"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void loadLocalModel(file);
                    e.target.value = '';
                  }}
                />
                {detectModelName && (
                  <button
                    type="button"
                    disabled={detectBusy}
                    onClick={() => {
                      void clearCachedModel();
                      void detectSessionRef.current?.dispose().catch(() => undefined);
                      detectSessionRef.current = null;
                      setDetectModelName(null);
                      setDetectProvider(null);
                    }}
                  >
                    {t('detect.removeModel')}
                  </button>
                )}
                <label className="field">
                  <input type="checkbox" checked={detectBall} onChange={(e) => setDetectBall(e.target.checked)} />
                  {t('detect.classBall')}
                </label>
                <label className="field">
                  {t('detect.threshold')}
                  <select value={detectThreshold} onChange={(e) => setDetectThreshold(Number(e.target.value))}>
                    {[0.15, 0.25, 0.35, 0.5].map((v) => (
                      <option key={v} value={v}>{v.toFixed(2)}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {t('detect.sampleFps')}
                  <select value={detectSampleFps} onChange={(e) => setDetectSampleFps(Number(e.target.value))}>
                    {[2, 5, 8, 15, 30].map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {t('detect.inputSize')}
                  <select
                    value={detectInputSize}
                    onChange={(e) => {
                      setDetectInputSize(Number(e.target.value));
                      void detectSessionRef.current?.dispose().catch(() => undefined);
                      detectSessionRef.current = null;
                      setDetectProvider(null);
                    }}
                  >
                    {DETECTION_INPUT_SIZES.map((v) => (
                      <option key={v} value={v}>{v}px</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {t('detect.minTrack')}
                  <select value={detectMinSamples} onChange={(e) => setDetectMinSamples(Number(e.target.value))}>
                    {[2, 3, 5, 8].map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <input type="checkbox" checked={detectTiling} onChange={(e) => setDetectTiling(e.target.checked)} />
                  {t('detect.tiling')}
                </label>
                </PanelSubsection>
              </div>
            </div>
            )}
            </PanelSubsection>
            <div className="pipeline-start-bar">
            <button
              type="button"
              className={(trackMode === 'auto' ? detectBusy : autoTracking) ? 'active pipeline-start' : 'primary pipeline-start'}
              disabled={!activeSource || (trackMode === 'auto' ? detectBusy : autoTracking) || (trackMode === 'select' && !selectedTrack)}
              onClick={() => {
                if (trackMode === 'auto') void runDetection();
                else void runAutoTrack(1);
              }}
            >
              {(trackMode === 'auto' ? detectBusy : autoTracking)
                ? t('measure.trackingRunning')
                : t('measure.startTracking')}
            </button>
            {trackMode === 'select' && autoTracking && (
              <button type="button" onClick={() => { autoCancelRef.current = true; }}>
                {t('measure.stopTracking')}
              </button>
            )}
            {trackMode === 'select' && !selectedTrack && (
              <p className="hint-text">{t('measure.seedHint')}</p>
            )}
            {trackingDone && !detectBusy && !autoTracking && (
              <>
                <div className="proxy-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={100} aria-label={t('measure.trackingDone')}>
                  <span style={{ width: '100%' }} />
                </div>
                <p className="hint-text" role="status" aria-live="polite">{trackingDone}</p>
              </>
            )}
            <label className="field">
              <input type="checkbox" checked={trackingSound} onChange={(e) => { setTrackingSound(e.target.checked); try { localStorage.setItem('kinetika-tracking-sound', e.target.checked ? '1' : '0'); } catch { /* best effort */ } }} />
              {t('measure.trackingSound')}
            </label>
            {detectBusy && detectProgress && (
              <>
                <div className="proxy-progress" role="progressbar" aria-valuemin={0} aria-valuemax={detectProgress.total} aria-valuenow={detectProgress.done}>
                  <span style={{ width: `${detectProgress.total > 0 ? Math.round((detectProgress.done / detectProgress.total) * 100) : 0}%` }} />
                </div>
                <p className="hint-text" role="status">
                  {t('measure.trackingProgress', { percent: detectProgress.total > 0 ? Math.round((detectProgress.done / detectProgress.total) * 100) : 0 })}
                  {' · '}
                  {t('detect.progress', {
                    done: detectProgress.done,
                    total: detectProgress.total,
                    ms: detectProgress.ms.toFixed(0),
                    provider: detectProvider === 'webgpu' ? t('detect.providerGpu') : t('detect.providerCpu'),
                  })}
                </p>
              </>
            )}
            {autoTracking && trackDiagnostics && (
              <p className="hint-text" role="status">
                {t('measure.trackingProgress', {
                  percent: (() => {
                    const at = fps > 0 ? trackDiagnostics.frame / fps : 0;
                    const span = range && detectLoopOnly ? range.end - range.start : duration;
                    const from = range && detectLoopOnly ? range.start : 0;
                    return span > 0 ? Math.max(0, Math.min(100, Math.round(((at - from) / span) * 100))) : 0;
                  })(),
                })}
              </p>
            )}
            </div>
          </MeasureSection>
          <MeasureSection
            title={t('measure.stepResults')}
            subtitle={t('measure.stepResultsSub')}
            summary={(() => {
              const summary = detectSummary(
                activeBundle.tracks.filter((track) => track.kind === 'ball' || track.kind === 'person').length,
              );
              return t(summary.key as TranslationKey, summary.params);
            })()}
            open={measureSections.results}
            onToggle={() => toggleMeasureStep('results')}
          >
            <div className="group">
              <div className="detect-panel">
                {!detectDiagnostics && !motionDiagnostics && activeBundle.tracks.length === 0 && (
                  <p className="hint-text">{t('detect.resultsEmpty')}</p>
                )}
                {trackRunLog.length > 0 &&
                  !trackRunLog.some((entry) => entry.status === 'tracked' || entry.status === 'reacquired') && (
                  <div role="alert">
                    <p className="hint-text">{t('tracks.runLogTitle')}</p>
                    <ul className="hint-text">
                      {trackRunLog.slice(0, 30).map((entry, index) => (
                        <li key={index}>
                          {formatTimecode(entry.time).slice(3)}
                          {' · '}{t('tracks.runLogScore', {
                            score: entry.score.toFixed(2),
                            second: entry.secondScore.toFixed(2),
                            confidence: entry.confidence.toFixed(2),
                            status: entry.status,
                          })}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {activeBundle.tracks.length > 0 && (
                  <p className="hint-text" role="status">
                    {t('detect.resultsTracks', { count: activeBundle.tracks.length })}
                    {': '}
                    {pinBallTracksFirst(activeBundle.tracks)
                      .map((track) => `${track.name} (${track.samples.length})`)
                      .join(' · ')}
                  </p>
                )}
            {activeBundle.tracks.length === 0 ? (
              !detectDiagnostics && !motionDiagnostics ? (
              <div className="measure-empty">
                <p className="hint-text">{t('measure.emptyTrackNext')}</p>
                <button type="button" className="primary" disabled={!activeSource} onClick={createTrack}>
                  {t('tracks.new')}
                </button>
              </div>
              ) : null
            ) : (
              <ResultsTable
                rows={activeBundle.tracks
                  .map((track) => {
                    const kinematics = trackKinematics(track, homography, {
                      smoothingWindow,
                      lineScale: activeLineScaleOptions,
                      planeSize: plane,
                    });
                    const finiteSpeeds = kinematics
                      .map((point) => point.speed)
                      .filter(Number.isFinite);
                    return {
                      ...resultsRow(track, {
                        path: trackPathLength(
                          track, homography, smoothingWindow, activeLineScaleOptions, plane,
                        ),
                        maxSpeed: finiteSpeeds.length > 0 ? Math.max(...finiteSpeeds) : null,
                        invalidCount: kinematics.filter(
                          (point) => point.planeValidity === 'invalid',
                        ).length,
                      }),
                      color: track.color,
                      visibilityMode:
                        track.visibilityMode ??
                        (track.visible ? null : 'hidden'),
                    };
                  })}
                selectedTrackId={activeBundle.selectedTrackId}
                pathUnit={t(homography || activeLineScale ? 'tracks.unitMeters' : 'tracks.unitNormalized')}
                speedUnit={t(homography || activeLineScale ? 'tracks.unitSpeed' : 'tracks.unitSpeedNormalized')}
                t={t}
                onRowClick={(id) => {
                  const track = activeBundle.tracks.find((item) => item.id === id);
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    selectedTrackId: id,
                    tracks: bundle.tracks.map((item) =>
                      item.id === id
                        ? { ...item, visible: true, visibilityMode: 'always' as const }
                        : item,
                    ),
                  }));
                  setFlashTrackId(id);
                  const first = track?.samples.find((sample) => sample.source === 'auto')
                    ?? track?.samples[0];
                  if (first) seekActive(first.time);
                  selectTool('track');
                }}
                globalVisibility={globalTrackVisibility}
                onGlobalVisibility={changeGlobalTrackVisibility}
                onVisibilityMode={(id, mode) =>
                  updateTrack(id, (current) => {
                    const next = { ...current };
                    if (mode === null) delete next.visibilityMode;
                    else next.visibilityMode = mode;
                    next.visible = mode !== 'hidden';
                    return next;
                  })
                }
                onColor={(id, color) =>
                  updateTrack(id, (current) => ({ ...current, color }))
                }
                onDeleteMany={(ids) => {
                  const doomed = new Set(ids);
                  pushHistory(activePane);
                  updateBundle(activePane, (bundle) => ({
                    ...bundle,
                    tracks: bundle.tracks.filter((item) => !doomed.has(item.id)),
                    angles: bundle.angles.filter(
                      (angle) =>
                        !doomed.has(angle.vertexTrackId) &&
                        !doomed.has(angle.armATrackId) &&
                        !doomed.has(angle.armBTrackId),
                    ),
                    segments: bundle.segments.filter(
                      (segment) =>
                        !doomed.has(segment.fromTrackId) &&
                        !doomed.has(segment.toTrackId),
                    ),
                    selectedTrackId:
                      bundle.selectedTrackId && doomed.has(bundle.selectedTrackId)
                        ? null
                        : bundle.selectedTrackId,
                  }));
                }}
              />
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
              </div>
            )}
                {motionDiagnostics?.nearMiss && (
                  <p className="detect-near-miss" role="alert">
                    {t('detect.motionNearMiss', {
                      points: motionDiagnostics.nearMiss.points,
                      duration: motionDiagnostics.nearMiss.durationSeconds.toFixed(2),
                      residual: motionDiagnostics.nearMiss.residualPx.toFixed(1),
                      failures: motionDiagnostics.nearMiss.failures
                        .map((failure) => t(`detect.gate.${failure.gate}`, {
                          value: failure.value.toFixed(2),
                          threshold: failure.threshold.toFixed(2),
                        }))
                        .join('; '),
                    })}
                  </p>
                )}
                {detectDiagnostics && (
                  <>
                    <p className="hint-text" role="status">
                      {t('detect.diagnostics', {
                        people: detectDiagnostics.classes.find((c) => c.classId === PERSON_CLASS)?.count ?? 0,
                        peopleMax: (detectDiagnostics.classes.find((c) => c.classId === PERSON_CLASS)?.maxConfidence ?? 0).toFixed(2),
                        peopleSimultaneous: detectDiagnostics.classes.find((c) => c.classId === PERSON_CLASS)?.maxSimultaneous ?? 0,
                        ball: detectDiagnostics.classes.find((c) => c.classId === SPORTS_BALL_CLASS)?.count ?? 0,
                        ballMax: (detectDiagnostics.classes.find((c) => c.classId === SPORTS_BALL_CLASS)?.maxConfidence ?? 0).toFixed(2),
                        frames: detectDiagnostics.frames,
                      })}
                    </p>
                    {detectBall &&
                      (detectDiagnostics.classes.find((c) => c.classId === SPORTS_BALL_CLASS)?.count ?? 0) === 0 && (
                        <>
                          <p className="hint-text">{t('detect.noBallHint')}</p>
                          <button
                            type="button"
                            disabled={detectBusy}
                            onClick={() => {
                              setDetectInputSize(960);
                              setDetectThreshold(0.15);
                              setDetectTiling(true);
                              void runDetection({ inputSize: 960, threshold: 0.15, tiling: true });
                            }}
                          >
                            {t('detect.retrySmallBall')}
                          </button>
                          <button
                            type="button"
                            disabled={detectBusy}
                            onClick={() => {
                              setDetectMethod('both');
                              void runDetection({ method: 'both' });
                            }}
                          >
                            {t('detect.retryMotion')}
                          </button>
                        </>
                      )}
                  </>
                )}
                {motionDiagnostics && (
                  <p className="hint-text" role="status">
                    {t('detect.motionDiagnostics', {
                      candidates: motionDiagnostics.candidates,
                      frames: motionDiagnostics.frames,
                      segments: motionDiagnostics.segments,
                      inliers: motionDiagnostics.inliers,
                    })}
                    {motionDiagnostics.segments === 0 && ` ${t('detect.motionNoneHint')}`}
                  </p>
                )}
                {detectTiming && (
                  <p className="hint-text" role="status">
                    {t('detect.timing', {
                      total: (detectTiming.totalMs / 1000).toFixed(1),
                      capture: (detectTiming.captureMs / 1000).toFixed(1),
                      inference: (detectTiming.inferenceMs / 1000).toFixed(1),
                      motion: (detectTiming.motionMs / 1000).toFixed(1),
                      inferences: detectTiming.inferences,
                      frames: detectTiming.frames,
                    })}
                  </p>
                )}
                {motionDiagnostics && motionDiagnostics.rejectedSegments.length > 0 && (
                  <p className="hint-text" role="status">
                    {t('detect.motionRejected', {
                      count: motionDiagnostics.rejectedSegments.length,
                      reasons: motionDiagnostics.rejectedSegments
                        .flatMap((seg) => seg.failures.map((failure) =>
                          t(`detect.gate.${failure.gate}`, {
                            value: failure.value.toFixed(2),
                            threshold: failure.threshold.toFixed(2),
                          })))
                        .join('; '),
                    })}
                  </p>
                )}
                {activeBundle.tracks.some(isBallTrack) && (
                  <div className="ball-flights">
                    <label className="field ball-only-toggle">
                      <input
                        type="checkbox"
                        checked={ballOnlyView}
                        onChange={(e) => setBallOnlyView(e.target.checked)}
                      />
                      {t('detect.ballOnly')}
                    </label>
                    <p className="hint-text">{t('detect.ballFlightsHint')}</p>
                    {pinBallTracksFirst(activeBundle.tracks)
                      .filter(isBallTrack)
                      .map((track) => (
                        <button
                          key={track.id}
                          type="button"
                          className="ball-flight-button"
                          onClick={() => {
                            updateBundle(activePane, (bundle) => ({
                              ...bundle,
                              selectedTrackId: track.id,
                              tracks: bundle.tracks.map((item) =>
                                item.id === track.id
                                  ? { ...item, visible: true }
                                  : item,
                              ),
                            }));
                            setBallOnlyView(true);
                            setFlashTrackId(track.id);
                            const first = track.samples.find(
                              (sample) => sample.source === 'auto',
                            ) ?? track.samples[0];
                            if (first) seekActive(first.time);
                            selectTool('track');
                          }}
                        >
                          <span
                            className="ball-dot"
                            style={{ background: track.color }}
                            aria-hidden="true"
                          />
                          {track.flight
                            ? t('detect.ballFlightLine', {
                                name: track.name,
                                points: track.flight.measuredPoints,
                                duration: track.flight.durationSeconds.toFixed(2),
                                residual: track.flight.residualPx.toFixed(1),
                                confidence: track.flight.meanConfidence.toFixed(2),
                              })
                            : track.name}
                          {(track.flight?.segments ?? []).map((segment, index) => (
                            <span key={index} className="ball-segment-line">
                              {t('detect.ballSegmentLine', {
                                index: index + 1,
                                points: segment.measuredPoints,
                                duration: segment.durationSeconds.toFixed(2),
                                residual: segment.residualPx.toFixed(1),
                                confidence: segment.meanConfidence.toFixed(2),
                              })}
                            </span>
                          ))}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>
                      <PanelSubsection title={t('measure.importTitle')} open={measureSubGroups.importData} onToggle={() => toggleMeasureSubGroup('importData')}>

            
            <p className="hint-text">{t('measure.importHint')}</p>
            <span className="group">
              <button type="button" disabled={!activeSource} onClick={() => csvInputRef.current?.click()}>
                CSV
              </button>
              <button type="button" disabled={!activeSource} onClick={() => srtInputRef.current?.click()}>
                SRT
              </button>
            </span>
            {selectedTrack && selectedTrack.samples.length >= 16 && (() => {
              const freq = dominantFrequency(
                selectedTrack.samples.map((sample) => sample.time),
                selectedTrack.samples.map((sample) => sample.point.y),
              );
              return freq ? (
                <p className="hint-text">
                  {t('measure.dominantFrequency', {
                    hz: freq.hz.toFixed(2),
                    period: freq.periodSec.toFixed(2),
                  })}
                </p>
              ) : null;
            })()}
            <span className="group">
              <button type="button" disabled={!activeSource} onClick={() => parityInputRefs.trc.current?.click()}>
                {t('parity.importTrc')}
              </button>
              <button type="button" disabled={!activeSource} onClick={() => parityInputRefs.openPose.current?.click()}>
                {t('parity.importOpenPose')}
              </button>
              <button type="button" disabled={!activeSource} onClick={() => parityInputRefs.image.current?.click()}>
                {t('parity.importImage')}
              </button>
            </span>
            <p className="hint-text">{t('parity.importHint')}</p>
            <span className="group">
              <button
                type="button"
                disabled={!activeSource || !selectedTrack || selectedTrack.samples.length === 0 || autoTracking}
                onClick={() => void circleTrack()}
              >
                {t('parity.circleTrack')}
              </button>
              {autoTracking && (
                <button type="button" onClick={() => { autoCancelRef.current = true; }}>
                  {t('export.cancel')}
                </button>
              )}
            </span>
            <p className="hint-text">{t('parity.circleHint')}</p>
            {selectedTrack && selectedTrack.samples.length >= 16 && (
              <button
                type="button"
                onClick={() => {
                  const freq = dominantFrequency(
                    selectedTrack.samples.map((sample) => sample.time),
                    selectedTrack.samples.map((sample) => sample.point.y),
                  );
                  if (freq) {
                    setMetronome((prev) => ({
                      ...prev,
                      enabled: true,
                      bpm: Math.round(Math.max(20, Math.min(300, bpmFromHz(freq.hz)))),
                    }));
                  }
                }}
              >
                {t('parity.metronomeFromTrack')}
              </button>
            )}
          
            </PanelSubsection>
          </MeasureSection>
          <MeasureSection
            title={t('measure.stepMeasure')}
            subtitle={t('measure.stepMeasureSub')}
            summary={(() => {
              const summary = measureSummary(
                activeBundle.angles.length,
                activeBundle.segments.length,
                activeBundle.customTools.length,
              );
              return t(summary.key as TranslationKey, summary.params);
            })()}
            open={measureSections.measure}
            onToggle={() => toggleMeasureStep('measure')}
          >
          <section aria-label={t('angles.title')}>
            <h3 className="measure-subhead">{t('angles.title')}</h3>
            <div className="group">
              <button
                type="button"
                disabled={
                  activeBundle.tracks.filter((track) => track.samples.length > 0)
                    .length < 3
                }
                onClick={createAngle}
              >
                {t('angles.new')}
              </button>
              <button
                type="button"
                disabled={activeBundle.angles.length === 0}
                onClick={exportAnglesCsv}
              >
                {t('angles.exportCsv')}
              </button>
            </div>
            {activeBundle.angles.length === 0 ? (
              <p className="hint-text">{t('measure.emptyAnglesNext')}</p>
            ) : (
              <ul className="annotation-list track-list">
                {activeBundle.angles.map((angle) => {
                  const series = angleSeriesById.get(angle.id) ?? [];
                  const playhead = activePane === 'A' ? time : timeB;
                  const nearest = series.reduce<(typeof series)[number] | null>(
                    (best, sample) =>
                      best === null ||
                      Math.abs(sample.time - playhead) < Math.abs(best.time - playhead)
                        ? sample
                        : best,
                    null,
                  );
                  const inRange =
                    nearest !== null &&
                    playhead >= (series[0]?.time ?? Infinity) &&
                    playhead <= (series[series.length - 1]?.time ?? -Infinity);
                  const atPlayhead = angleAtTime(
                    angle, activeBundle.tracks, homography, playhead, {
                      smoothingWindow,
                      imageWidth: activeMeta.width || 1920,
                      imageHeight: activeMeta.height || 1080,
                      planeSize: plane,
                    },
                  );
                  return (
                    <li
                      key={angle.id}
                      className={angle.id === activeBundle.selectedAngleId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        onClick={() =>
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            selectedAngleId: angle.id,
                          }))
                        }
                      >
                        <span
                          className="annotation-dot"
                          style={{ background: angle.color }}
                        />
                        <span className="track-meta">
                          {angle.name}
                          {' - '}
                          {inRange && nearest
                            ? t('angles.current', {
                                degrees: (atPlayhead?.degrees ?? nearest.degrees).toFixed(1),
                                velocity: nearest.angularVelocity.toFixed(1),
                              })
                            : t('angles.noValue')}
                        </span>
                      </button>
                      <input
                        type="checkbox"
                        checked={angle.visible}
                        aria-label={t('angles.visible')}
                        title={t('angles.visible')}
                        onChange={(e) =>
                          updateAngle(angle.id, (current) => ({
                            ...current,
                            visible: e.target.checked,
                          }))
                        }
                      />
                      <input
                        type="color"
                        value={angle.color}
                        aria-label={t('tools.color')}
                        onChange={(e) =>
                          updateAngle(angle.id, (current) => ({
                            ...current,
                            color: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        aria-label={t('angles.delete')}
                        title={t('angles.delete')}
                        onClick={() => deleteAngle(angle.id)}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {selectedAngle && (
              <div className="tool-options">
                <input
                  type="text"
                  value={selectedAngle.name}
                  aria-label={t('angles.rename')}
                  placeholder={t('angles.rename')}
                  onChange={(e) =>
                    updateAngle(selectedAngle.id, (current) => ({
                      ...current,
                      name: e.target.value,
                    }))
                  }
                />
                {(
                  [
                    ['vertexTrackId', 'angles.vertex'],
                    ['armATrackId', 'angles.armA'],
                    ['armBTrackId', 'angles.armB'],
                  ] as const
                ).map(([field, labelKey]) => (
                  <label className="field" key={field}>
                    {t(labelKey)}
                    <select
                      value={selectedAngle[field]}
                      onChange={(e) => {
                        pushHistory(activePane);
                        updateAngle(selectedAngle.id, (current) => ({
                          ...current,
                          [field]: e.target.value,
                        }));
                      }}
                    >
                      {activeBundle.tracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          {track.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <label className="field">
                  <input
                    type="checkbox"
                    checked={selectedAngle.reflex}
                    onChange={(e) => {
                      pushHistory(activePane);
                      updateAngle(selectedAngle.id, (current) => ({
                        ...current,
                        reflex: e.target.checked,
                      }));
                    }}
                  />
                  {t('angles.reflex')}
                </label>
                <p className="hint-text">
                  {t(homography ? 'angles.calibrated' : 'angles.imagePlane')}
                </p>
              </div>
            )}
            <p className="hint-text">{t('angles.hint')}</p>
          </section>

          <section aria-label={t('segments.title')}>
            <h3 className="measure-subhead">{t('segments.title')}</h3>
            <div className="group">
              <button
                type="button"
                disabled={
                  activeBundle.tracks.filter((track) => track.samples.length > 0)
                    .length < 2
                }
                onClick={createSegment}
              >
                {t('segments.new')}
              </button>
              <button
                type="button"
                disabled={activeBundle.tracks.length === 0}
                onClick={createHumanPreset}
              >
                {t('segments.humanPreset')}
              </button>
              <button
                type="button"
                disabled={activeBundle.segments.length === 0}
                onClick={exportSegmentsCsv}
              >
                {t('segments.exportCsv')}
              </button>
            </div>
            {activeBundle.segments.length === 0 ? (
              <p className="hint-text">{t('measure.emptySegmentsNext')}</p>
            ) : (
              <ul className="annotation-list track-list">
                {activeBundle.segments.map((segment) => {
                  const playhead = activePane === 'A' ? time : timeB;
                  const atPlayhead = segmentAtTime(
                    segment, activeBundle.tracks, homography, playhead, {
                      smoothingWindow,
                      imageWidth: activeMeta.width || 1920,
                      imageHeight: activeMeta.height || 1080,
                      lineMetersPerPixel: activeLineScale?.metersPerPixel ?? null,
                      planeSize: plane,
                    },
                  );
                  return (
                    <li
                      key={segment.id}
                      className={segment.id === activeBundle.selectedSegmentId ? 'selected' : ''}
                    >
                      <button
                        type="button"
                        className="annotation-jump"
                        onClick={() =>
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            selectedSegmentId: segment.id,
                          }))
                        }
                      >
                        <span
                          className="annotation-dot"
                          style={{ background: segment.color }}
                        />
                        <span className="track-meta">
                          {segment.name}
                          {' - '}
                          {atPlayhead
                            ? t('segments.current', {
                                length: atPlayhead.length.toFixed(
                                  atPlayhead.unit === 'px' ? 0 : 2,
                                ),
                                unit: atPlayhead.unit,
                                angle: atPlayhead.angleDeg.toFixed(1),
                              })
                            : t('segments.noValue')}
                        </span>
                      </button>
                      <input
                        type="checkbox"
                        checked={segment.visible}
                        aria-label={t('segments.visible')}
                        title={t('segments.visible')}
                        onChange={(e) =>
                          updateSegment(segment.id, (current) => ({
                            ...current,
                            visible: e.target.checked,
                          }))
                        }
                      />
                      <input
                        type="color"
                        value={segment.color}
                        aria-label={t('tools.color')}
                        onChange={(e) =>
                          updateSegment(segment.id, (current) => ({
                            ...current,
                            color: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        aria-label={t('segments.delete')}
                        title={t('segments.delete')}
                        onClick={() => deleteSegment(segment.id)}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {selectedSegment && (
              <div className="tool-options">
                <input
                  type="text"
                  value={selectedSegment.name}
                  aria-label={t('segments.rename')}
                  placeholder={t('segments.rename')}
                  onChange={(e) =>
                    updateSegment(selectedSegment.id, (current) => ({
                      ...current,
                      name: e.target.value,
                    }))
                  }
                />
                {(
                  [
                    ['fromTrackId', 'segments.from'],
                    ['toTrackId', 'segments.to'],
                  ] as const
                ).map(([field, labelKey]) => (
                  <label className="field" key={field}>
                    {t(labelKey)}
                    <select
                      value={selectedSegment[field]}
                      onChange={(e) => {
                        pushHistory(activePane);
                        updateSegment(selectedSegment.id, (current) => ({
                          ...current,
                          [field]: e.target.value,
                        }));
                      }}
                    >
                      {activeBundle.tracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          {track.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <label className="field">
                  {t('segments.massPercent')}
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    key={`mass-${selectedSegment.id}-${selectedSegment.massFraction ?? ''}`}
                    defaultValue={
                      selectedSegment.massFraction !== undefined
                        ? (selectedSegment.massFraction * 100).toFixed(2)
                        : ''
                    }
                    onBlur={(e) => {
                      const percent = Number(e.target.value);
                      pushHistory(activePane);
                      updateSegment(selectedSegment.id, (current) => ({
                        ...current,
                        massFraction:
                          percent > 0 ? Math.min(1, percent / 100) : undefined,
                      }));
                    }}
                  />
                </label>
                <label className="field">
                  {t('segments.comPercent')}
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    key={`com-${selectedSegment.id}-${selectedSegment.comFraction ?? ''}`}
                    defaultValue={Math.round((selectedSegment.comFraction ?? 0.5) * 100)}
                    onBlur={(e) => {
                      const percent = Number(e.target.value);
                      if (!Number.isFinite(percent)) return;
                      pushHistory(activePane);
                      updateSegment(selectedSegment.id, (current) => ({
                        ...current,
                        comFraction: Math.min(1, Math.max(0, percent / 100)),
                      }));
                    }}
                  />
                </label>
              </div>
            )}
            {(() => {
              const playhead = activePane === 'A' ? time : timeB;
              const estimate = centerOfMassAtTime(
                activeBundle.segments, activeBundle.tracks, homography, playhead, {
                  smoothingWindow,
                  imageWidth: activeMeta.width || 1920,
                  imageHeight: activeMeta.height || 1080,
                  planeSize: plane,
                },
              );
              return (
                <p className="hint-text">
                  {estimate
                    ? t('segments.comEstimate', {
                        mass: (estimate.totalMassFraction * 100).toFixed(1),
                      })
                    : t('segments.comNone')}
                </p>
              );
            })()}
            <p className="hint-text">{t('segments.hint')}</p>
          </section>

            <div className="group-box">
              <p className="hint-text">{t('measure.customToolsNote')}</p>
              <button type="button" onClick={() => switchMode('annotate')}>
                {t('measure.openCustomTools')}
              </button>
            </div>
          </MeasureSection>

          <MeasureSection
            title={t('measure.stepCharts')}
            subtitle={t('measure.stepChartsSub')}
            summary={(() => {
              const summary = chartsSummary(chartSeries.length);
              return t(summary.key as TranslationKey, summary.params);
            })()}
            open={measureSections.charts}
            onToggle={() => toggleMeasureStep('charts')}
          >
            {chartSeries.length === 0 ? (
              <p className="hint-text">{t('measure.emptyChartsNext')}</p>
            ) : (
              <>
                <div className="chart-picker">
                  {chartSeries.map((series) => (
                    <label className="field chart-series-toggle" key={series.key}>
                      <input
                        type="checkbox"
                        checked={selectedChartKeys.includes(series.key)}
                        onChange={(e) =>
                          setChartSelection(
                            e.target.checked
                              ? [...selectedChartKeys, series.key]
                              : selectedChartKeys.filter((key) => key !== series.key),
                          )
                        }
                      />
                      <span
                        className="annotation-dot"
                        style={{ background: series.color }}
                      />
                      <span>
                        {series.sourceName} · {metricLabel(series.metric)} [{series.unit}]
                      </span>
                    </label>
                  ))}
                </div>
                <div className="group">
                  <label className="field">
                    <input
                      type="checkbox"
                      checked={chartZoomLoop}
                      disabled={!range}
                      onChange={(e) => setChartZoomLoop(e.target.checked)}
                    />
                    {t('charts.zoomLoop')}
                  </label>
                  <button
                    type="button"
                    disabled={selectedChartSeries.length === 0}
                    onClick={exportChartCsv}
                  >
                    {t('charts.exportCsv')}
                  </button>
                </div>
                <MultiSeriesChart
                  series={selectedChartSeries}
                  range={chartRange}
                  time={activePane === 'A' ? time : timeB}
                  hoverTime={chartHoverTime}
                  onSeek={seekActive}
                  onHover={setChartHoverTime}
                  label={t('charts.title')}
                  normalizedLabel={t('charts.normalized')}
                />
                {Math.max(0, ...selectedChartSeries.map((s) => s.invalidCount ?? 0)) > 0 && (
                  <p className="hint-text plane-invalid-warning" role="note">
                    {t('charts.planeInvalidNote', {
                      count: Math.max(
                        0,
                        ...selectedChartSeries.map((s) => s.invalidCount ?? 0),
                      ),
                    })}
                  </p>
                )}
                {a11y.dataTables ? (
                  <table className="chart-data-table">
                    <tbody>
                      {selectedChartSeries.map((series) => {
                        const at =
                          chartHoverTime ?? (activePane === 'A' ? time : timeB);
                        const value = seriesValueAt(series.points, at);
                        return (
                          <tr key={series.key}>
                            <th scope="row">
                              {series.sourceName} · {metricLabel(series.metric)}
                            </th>
                            <td>
                              {value === null
                                ? '—'
                                : `${value.toFixed(2)} ${series.unit}`}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <ul className="chart-legend">
                    {selectedChartSeries.map((series) => {
                      const at = chartHoverTime ?? (activePane === 'A' ? time : timeB);
                      const value = seriesValueAt(series.points, at);
                      return (
                        <li key={series.key}>
                          <span
                            className="annotation-dot"
                            style={{ background: series.color }}
                          />
                          {series.sourceName} · {metricLabel(series.metric)}:{' '}
                          {value === null ? '—' : `${value.toFixed(2)} ${series.unit}`}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {chartHoverTime !== null && (
                  <p className="hint-text">
                    {t('charts.hoverAt', { time: chartHoverTime.toFixed(2) })}
                  </p>
                )}
                <h3>{t('charts.angleAngleTitle')}</h3>
                {activeBundle.angles.length < 2 ? (
                  <p className="hint-text">{t('charts.angleAngleEmpty')}</p>
                ) : (
                  <>
                    <div className="tool-options">
                      <label className="field">
                        {t('charts.angleAngleX')}
                        <select
                          value={angleAngleX ?? activeBundle.angles[0]?.id ?? ''}
                          onChange={(e) => setAngleAngleX(e.target.value)}
                        >
                          {activeBundle.angles.map((angle) => (
                            <option key={angle.id} value={angle.id}>
                              {angle.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        {t('charts.angleAngleY')}
                        <select
                          value={angleAngleY ?? activeBundle.angles[1]?.id ?? ''}
                          onChange={(e) => setAngleAngleY(e.target.value)}
                        >
                          {activeBundle.angles.map((angle) => (
                            <option key={angle.id} value={angle.id}>
                              {angle.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <AngleAngleChart
                      points={angleAnglePoints(
                        angleSeriesById.get(
                          angleAngleX ?? activeBundle.angles[0]?.id ?? '',
                        ) ?? [],
                        angleSeriesById.get(
                          angleAngleY ?? activeBundle.angles[1]?.id ?? '',
                        ) ?? [],
                      )}
                      time={activePane === 'A' ? time : timeB}
                      xLabel={
                        activeBundle.angles.find(
                          (angle) =>
                            angle.id ===
                            (angleAngleX ?? activeBundle.angles[0]?.id),
                        )?.name ?? ''
                      }
                      yLabel={
                        activeBundle.angles.find(
                          (angle) =>
                            angle.id ===
                            (angleAngleY ?? activeBundle.angles[1]?.id),
                        )?.name ?? ''
                      }
                      color={selectedAngle?.color ?? '#f5a623'}
                      label={t('charts.angleAngleTitle')}
                      onSeek={seekActive}
                    />
                  </>
                )}
              </>
            )}
                      <p className="hint-text">{t('measure.chartsExportHint')}</p>
            <button type="button" onClick={() => switchMode('export')}>
              {t('measure.openExport')}
            </button>
          </MeasureSection>
          </>
          )}

          {mode === 'annotate' && (
          <section aria-label={t('keyframes.title')}>
            <h2>{t('keyframes.title')}</h2>
            <div className="group">
              <button type="button" disabled={!source} onClick={() => void addKeyframe()}>
                {t('keyframes.add')}
              </button>
              <button
                type="button"
                disabled={keyframes.length === 0}
                title={t('keyframes.prev')}
                aria-label={t('keyframes.prev')}
                onClick={() => jumpKeyframe(-1)}
              >
                ◀
              </button>
              <button
                type="button"
                disabled={keyframes.length === 0}
                title={t('keyframes.next')}
                aria-label={t('keyframes.next')}
                onClick={() => jumpKeyframe(1)}
              >
                ▶
              </button>
            </div>
            {keyframes.length === 0 ? (
              <p className="hint-text">{t('keyframes.empty')}</p>
            ) : (
              <ul className="keyframe-list">
                {sortKeyframes(keyframes).map((keyframe) => (
                  <li
                    key={keyframe.id}
                    className={keyframe.id === selectedKeyframeId ? 'selected' : ''}
                  >
                    <button
                      type="button"
                      className="keyframe-jump"
                      title={t('keyframes.jumpTitle')}
                      onClick={() => {
                        setSelectedKeyframeId(keyframe.id);
                        seekTo(keyframe.time);
                      }}
                    >
                      {keyframe.thumbnail ? (
                        <img src={keyframe.thumbnail} alt="" />
                      ) : (
                        <span className="keyframe-nothumb" aria-hidden="true" />
                      )}
                      <span>{formatTimecode(keyframe.time).slice(3)}</span>
                    </button>
                    <textarea
                      value={keyframe.comment}
                      placeholder={t('keyframes.commentPlaceholder')}
                      aria-label={t('keyframes.commentPlaceholder')}
                      rows={2}
                      onChange={(e) =>
                        setKeyframes((prev) =>
                          prev.map((k) =>
                            k.id === keyframe.id
                              ? { ...k, comment: e.target.value }
                              : k,
                          ),
                        )
                      }
                    />
                    <button
                      type="button"
                      aria-label={t('keyframes.delete')}
                      title={t('keyframes.delete')}
                      onClick={() => deleteKeyframe(keyframe.id)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint-text">{t('keyframes.hint')}</p>
          </section>
          )}

          {(mode === 'annotate' || activeBundle.annotations.length > 0) && (
          <section aria-label={t('annotations.title')}>
            <h2>{t('annotations.title')} ({activeBundle.annotations.length})</h2>
            <p className="hint-text">{t('annotations.deleteHint')}</p>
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
                        {t('annotations.delete')}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
            {activeBundle.annotations.length > 0 && (
              <button type="button" className="danger" onClick={deleteAllAnnotations}>
                {t('annotations.deleteAll')}
              </button>
            )}
          </section>
          )}

          {mode === 'export' && (
          <>
          <section aria-label={t('export.title')}>
            <h2>{t('export.title')}</h2>
            <div className="field">
              <label htmlFor="export-format">{t('export.frameFormat')}</label>
              <select
                id="export-format"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as ImageFormat)}
              >
                <option value="png">PNG</option>
                <option value="jpeg">JPEG</option>
              </select>
            </div>
            <div className="group">
              <button
                type="button"
                disabled={!activeSource || !!exportProgress}
                onClick={() => void exportFrame()}
              >
                {t('export.frame')}
              </button>
              <button
                type="button"
                disabled={!source || keyframes.length === 0 || !!exportProgress}
                onClick={() => void exportKeyframesZip()}
              >
                {t('export.keyframesZip')}
              </button>
              <button
                type="button"
                disabled={!source || keyframes.length === 0 || !!exportProgress}
                onClick={() => void exportContactSheet()}
              >
                {t('export.contactSheet')}
              </button>
              <button
                type="button"
                disabled={!source || !!exportProgress}
                onClick={() => void exportReport()}
              >
                {t('export.report')}
              </button>
              <button
                type="button"
                disabled={!activeSource}
                onClick={exportXlsx}
              >
                {t('export.xlsx')}
              </button>
            </div>
            <div className="field">
              <label htmlFor="export-sequence-fps">{t('export.sequenceFps')}</label>
              <select
                id="export-sequence-fps"
                value={sequenceFpsCap}
                onChange={(e) => setSequenceFpsCap(e.target.value)}
              >
                <option value="full">{t('export.sequenceFpsFull')}</option>
                {['10', '5', '2', '1'].map((value) => (
                  <option key={value} value={value}>
                    {t('export.sequenceFpsValue', { fps: value })}
                  </option>
                ))}
              </select>
            </div>
            <div className="group">
              <button
                type="button"
                disabled={!activeSource || !!exportProgress || sequencePlan.paneDuration <= 0}
                onClick={() => void exportSequence()}
              >
                {t('export.sequence')}
              </button>
            </div>
            {activeSource && sequencePlan.paneDuration > 0 && (
              <p className="hint-text">
                {t('export.sequencePlan', {
                  count: sequencePlan.times.length,
                  range: t(
                    sequencePlan.useLoop
                      ? 'export.sequenceRangeLoop'
                      : 'export.sequenceRangeFull',
                  ),
                })}
                {sequencePlan.capped &&
                  ` ${t('export.sequenceCapped', {
                    requested: sequencePlan.requestedCount,
                    max: MAX_SEQUENCE_FRAMES,
                  })}`}
              </p>
            )}
            <div className="field">
              <label htmlFor="export-video-range">{t('export.videoRange')}</label>
              <select
                id="export-video-range"
                value={videoRange}
                onChange={(e) =>
                  setVideoRange(e.target.value as 'loop' | 'full' | 'slideshow')
                }
              >
                <option value="loop" disabled={activePane !== 'A' || !range}>
                  {t('export.videoRangeLoop')}
                </option>
                <option value="full">{t('export.videoRangeFull')}</option>
                <option value="slideshow" disabled={activePane !== 'A' || keyframes.length === 0}>
                  {t('export.videoRangeSlideshow')}
                </option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="export-video-speed">{t('export.videoSpeed')}</label>
              <select
                id="export-video-speed"
                value={videoSpeed}
                disabled={videoRange === 'slideshow'}
                onChange={(e) => setVideoSpeed(e.target.value)}
              >
                {['0.25', '0.5', '1', '2'].map((value) => (
                  <option key={value} value={value}>
                    {t('export.videoSpeedValue', { speed: value })}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="export-video-height">{t('export.videoResolution')}</label>
              <select
                id="export-video-height"
                value={videoMaxHeight}
                onChange={(e) => setVideoMaxHeight(e.target.value)}
              >
                {['1080', '720'].map((value) => (
                  <option key={value} value={value}>
                    {t('export.videoResolutionValue', { height: value })}
                  </option>
                ))}
              </select>
            </div>
            <label className="field">
              <input
                type="checkbox"
                checked={videoPauseKeyframes}
                disabled={activePane !== 'A' || videoRange === 'slideshow' || keyframes.length === 0}
                onChange={(e) => setVideoPauseKeyframes(e.target.checked)}
              />{' '}
              {t('export.videoPauseKeyframes')}
            </label>
            <label className="field">
              <input
                type="checkbox"
                checked={videoAudio}
                disabled={!isTauri() || videoPlan.plan.hasHolds || !activeProbe?.hasAudio}
                onChange={(e) => setVideoAudio(e.target.checked)}
              />{' '}
              {t('export.videoAudio')}
            </label>
            <div className="group">
              <button
                type="button"
                disabled={
                  !activeSource || !!exportProgress ||
                  videoPlan.plan.totalFrames === 0 || videoPlan.plan.tooLong
                }
                onClick={() => void exportVideo()}
              >
                {t('export.video')}
              </button>
            </div>
            <div className="group">
              <button
                type="button"
                disabled={!source || !sourceB || !!exportProgress}
                onClick={() => void exportComposite()}
              >
                {t('export.composite')}
              </button>
              <button
                type="button"
                disabled={!activeSource || !!exportProgress}
                onClick={() => void exportGif()}
              >
                {t('export.gif')}
              </button>
            </div>
            <p className="hint-text">{t('export.compositeHint')}</p>
            <p className="hint-text">{t('export.gifHint', { max: 100, width: 480 })}</p>
            {activeSource && videoPlan.plan.totalFrames > 0 && (
              <p className="hint-text">
                {t('export.videoPlan', {
                  frames: videoPlan.plan.totalFrames,
                  duration: videoPlan.plan.outputDuration.toFixed(1),
                  fps: Math.round(videoPlan.plan.outputFps * 100) / 100,
                  width: videoPlan.size.width,
                  height: videoPlan.size.height,
                })}
              </p>
            )}
            {videoPlan.plan.tooLong && (
              <p className="hint-text">
                {t('export.videoTooLong', {
                  frames: videoPlan.plan.totalFrames,
                  max: MAX_VIDEO_EXPORT_FRAMES,
                })}
              </p>
            )}
            {activePane === 'A' && keyframes.length === 0 && (
              <p className="hint-text">{t('export.videoNoKeyframes')}</p>
            )}
            <p className="hint-text">
              {isTauri() ? t('export.videoHintDesktop') : t('export.videoHintWeb')}
            </p>
            {exportProgress && (
              <>
                {exportDestination && (
                  <p className="hint-text">
                    {t('export.destination', { path: exportDestination })}
                  </p>
                )}
                <p className="hint-text" role="status">
                  {t('export.progress', {
                    done: exportProgress.done,
                    total: exportProgress.total,
                  })}
                </p>
                <span className="proxy-progress" aria-hidden="true">
                  <span
                    style={{
                      width: `${exportProgress.total > 0 ? (exportProgress.done / exportProgress.total) * 100 : 0}%`,
                    }}
                  />
                </span>
                <div className="group">
                  <button
                    type="button"
                    onClick={() => {
                      exportCancelRef.current = true;
                    }}
                  >
                    {t('export.cancel')}
                  </button>
                </div>
              </>
            )}
            <p className="hint-text">{t('export.hint')}</p>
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
              <button
                type="button"
                disabled={
                  activeBundle.annotations.length === 0 &&
                  (activePane !== 'A' || keyframes.length === 0)
                }
                onClick={exportCsv}
              >
                {t('project.exportCsv')}
              </button>
              <button
                type="button"
                disabled={activeBundle.tracks.every((track) => track.samples.length === 0)}
                onClick={exportTracksCsv}
              >
                {t('tracks.exportCsv')}
              </button>
              <button
                type="button"
                disabled={activeBundle.angles.length === 0}
                onClick={exportAnglesCsv}
              >
                {t('angles.exportCsv')}
              </button>
              <button
                type="button"
                disabled={activeBundle.segments.length === 0}
                onClick={exportSegmentsCsv}
              >
                {t('segments.exportCsv')}
              </button>
              <button
                type="button"
                disabled={selectedChartSeries.length === 0}
                onClick={exportChartCsv}
              >
                {t('charts.exportCsv')}
              </button>
            </div>
            <p className="hint-text">{t('project.autosaved')}</p>
          </section>
          </>
          )}
        </aside>
          <div
            className="sidepanel-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('panel.resize')}
            title={t('panel.resize')}
            aria-valuemin={SIDE_PANEL_MIN_WIDTH}
            aria-valuemax={SIDE_PANEL_MAX_WIDTH}
            aria-valuenow={sidePanelWidth}
            tabIndex={0}
            onDoubleClick={() => setSidePanelWidth(SIDE_PANEL_DEFAULT_WIDTH)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 40 : 10;
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setSidePanelWidth((w) => clampSidePanelWidth(w + step, window.innerWidth));
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                setSidePanelWidth((w) => clampSidePanelWidth(w - step, window.innerWidth));
              } else if (e.key === 'Home') {
                e.preventDefault();
                setSidePanelWidth(SIDE_PANEL_DEFAULT_WIDTH);
              } else if (e.key === 'End') {
                e.preventDefault();
                setSidePanelWidth(clampSidePanelWidth(SIDE_PANEL_MAX_WIDTH, window.innerWidth));
              }
            }}
            onPointerDown={(e) => {
              sidePanelDragRef.current = { startX: e.clientX, startWidth: sidePanelWidth };
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const drag = sidePanelDragRef.current;
              if (!drag) return;
              setSidePanelWidth(
                clampSidePanelWidth(
                  drag.startWidth + (drag.startX - e.clientX),
                  window.innerWidth,
                ),
              );
            }}
            onPointerUp={() => { sidePanelDragRef.current = null; }}
            onPointerCancel={() => { sidePanelDragRef.current = null; }}
          />
        </div>
        </>
        )}
      </div>

      {source && (playbackFailed || proxyBusy) && (
        <ProxyBanner
          platform={platform}
          durationSec={duration}
          fps={fps}
          busy={proxyBusy}
          percent={proxyPercent}
          elapsedSec={
            proxyStartedAt ? Math.max(0, (proxyNow - proxyStartedAt) / 1000) : 0
          }
          encodeSec={proxyEncodeSec || duration}
          quickSec={PROXY_QUICK_RANGE_SEC}
          showQuick={duration > PROXY_LONG_FILE_SEC}
          canCreate={Boolean(source.path)}
          onCreateFull={() => void createProxy()}
          onCreateQuick={() => void createQuickProxy()}
          onCancel={cancelProxyCreation}
          onCopyCommand={copyCommand}
        />
      )}
      {sourceB && (playbackFailedB || proxyBusyB) && (
        <ProxyBanner
          platform={platform}
          durationSec={durationB}
          fps={fpsB}
          busy={proxyBusyB}
          percent={proxyPercentB}
          elapsedSec={
            proxyStartedAtB
              ? Math.max(0, (proxyNow - proxyStartedAtB) / 1000)
              : 0
          }
          encodeSec={proxyEncodeSecB || durationB}
          quickSec={PROXY_QUICK_RANGE_SEC}
          showQuick={durationB > PROXY_LONG_FILE_SEC}
          canCreate={Boolean(sourceB.path)}
          onCreateFull={() => void createProxyFor('B')}
          onCreateQuick={() =>
            void createProxyFor('B', PROXY_QUICK_RANGE_SEC)
          }
          onCancel={cancelProxyCreation}
          onCopyCommand={copyCommand}
        />
      )}
      {(() => {
        const guidance =
          mode === 'capture'
            ? { id: 'capture', text: t('guidance.capture') }
            : mode === 'measure' && activeBundle.tracks.length === 0 && source
            ? { id: 'measure-track', text: t('guidance.measureTrack') }
            : mode === 'annotate' && activeBundle.annotations.length === 0 && source
              ? { id: 'annotate', text: t('guidance.annotate') }
              : calibrating && activeBundle.calibration.length === 0
                ? { id: 'calibrate', text: t('guidance.calibrate') }
                : null;
        if (!guidance || (!a11y.explanations && guidanceDismissed.includes(guidance.id)))
          return null;
        return (
          <div className="guidance" role="status">
            <span>{guidance.text}</span>
            {!a11y.explanations && (
              <button type="button" onClick={() => dismissGuidance(guidance.id)}>
                {t('guidance.dismiss')}
              </button>
            )}
          </div>
        );
      })()}
      {availableUpdate && (
        <UpdateBanner
          update={availableUpdate}
          platform={platform}
          onDismiss={() => setAvailableUpdate(null)}
        />
      )}
      {pwaUpdateReady && (
        <div className="notice" role="status">
          {t('pwa.updateAvailable')}{' '}
          <button type="button" onClick={() => void applyPwaUpdate()}>
            {t('pwa.reload')}
          </button>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {trackingDone && (
        <div className="notice tracking-done-banner" role="status" aria-live="polite">
          {trackingDone}{' '}
          <div className="proxy-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={100} aria-label={t('measure.trackingDone')}>
            <span style={{ width: '100%' }} />
          </div>
          <button type="button" onClick={() => setTrackingDone(null)} aria-label={t('measure.dismiss')}>×</button>
        </div>
      )}
      {notice && !trackingDone && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      {!libraryOpen && (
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
                  {proxyRange !== null
                    ? t('proxy.quickActive', {
                        quick: formatApproxDuration(proxyRange),
                      })
                    : t('proxy.active')}
                </span>
              ) : (
                proxy.needed && (
                  <span className="badge" title={t('proxy.recommendedTitle')}>
                    {t('proxy.recommended')}
                  </span>
                )
              )}
              {source.path &&
                (!proxyPath ||
                  proxyRange !== null ||
                  proxyDeinterlaceA !== deinterlaceA) && (
                  <button
                    type="button"
                    disabled={proxyBusy}
                    onClick={() => void createProxy()}
                    title={t('proxy.createTitle')}
                  >
                    {proxyBusy
                      ? t('proxy.progress', {
                          percent: Math.round(proxyPercent),
                        })
                      : proxyRange !== null
                        ? t('proxy.createFull')
                        : t('proxy.create')}
                  </button>
                )}
              {proxyBusy && (
                <button type="button" onClick={cancelProxyCreation}>
                  {t('proxy.cancel')}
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
          <TimeField
            className="timecode"
            value={time}
            disabled={!source}
            label={t('time.current')}
            hint={t('time.hint')}
            invalidHint={t('time.invalid')}
            onCommit={(seconds) => {
              if (seconds !== null) seekTo(duration > 0 ? Math.min(seconds, duration) : seconds);
            }}
          />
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

        {source && duration > 0 && waveform && waveform.name === source.name && (
          <div className="timeline-lanes">
            <div className="timeline-lane" role="group" aria-label={t('timeline.laneAudio')}>
              <span className="lane-label">{t('timeline.laneAudio')}</span>
              <div className="waveform-lane">
                <canvas
                  width={900}
                  height={44}
                  ref={(canvas) => {
                    const ctx = canvas?.getContext('2d');
                    if (!canvas || !ctx) return;
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = 'rgba(64,196,255,0.75)';
                    const maxPeak = Math.max(0.001, ...waveform.peaks);
                    const barWidth = canvas.width / waveform.peaks.length;
                    waveform.peaks.forEach((peak, index) => {
                      const h = Math.max(1, (peak / maxPeak) * canvas.height);
                      ctx.fillRect(index * barWidth, (canvas.height - h) / 2, Math.max(1, barWidth - 0.5), h);
                    });
                    ctx.fillStyle = '#e3b341';
                    ctx.fillRect((time / duration) * canvas.width - 1, 0, 2, canvas.height);
                  }}
                />
                {waveform.onsets.map((onset) => (
                  <button
                    key={onset}
                    type="button"
                    className="waveform-marker"
                    style={{ left: `${(Math.min(onset, duration) / duration) * 100}%` }}
                    title={formatTimecode(onset)}
                    aria-label={formatTimecode(onset)}
                    onClick={() => seekTo(onset)}
                  />
                ))}
              </div>
            </div>
          </div>
        )}

        {source && duration > 0 &&
          (activeBundle.annotations.length > 0 ||
            activeBundle.tracks.length > 0 ||
            keyframes.length > 0) && (
            <div className="timeline-lanes">
              {keyframes.length > 0 && (
                <div
                  className="timeline-lane"
                  role="group"
                  aria-label={t('timeline.laneKeyframes')}
                >
                  <span className="lane-label">{t('timeline.laneKeyframes')}</span>
                  <div className="lane-track">
                    {sortKeyframes(keyframes).map((keyframe) => (
                      <button
                        key={keyframe.id}
                        type="button"
                        className="lane-marker lane-keyframe"
                        style={{
                          left: `${(Math.min(keyframe.time, duration) / duration) * 100}%`,
                        }}
                        title={`${formatTimecode(keyframe.time).slice(3)} ${keyframe.comment}`}
                        aria-label={t('keyframes.jumpTitle')}
                        onClick={() => {
                          setSelectedKeyframeId(keyframe.id);
                          seekTo(keyframe.time);
                        }}
                      />
                    ))}
                  </div>
                </div>
              )}
              {activeBundle.annotations.length > 0 && (
                <div
                  className="timeline-lane"
                  role="group"
                  aria-label={t('timeline.laneAnnotations')}
                >
                  <span className="lane-label">{t('timeline.laneAnnotations')}</span>
                  <div className="lane-track">
                    {activeBundle.annotations.map((annotation) => (
                      <button
                        key={annotation.id}
                        type="button"
                        className="lane-marker"
                        style={{
                          left: `${(Math.min(annotation.time, duration) / duration) * 100}%`,
                          background: annotation.color,
                        }}
                        title={`${formatTimecode(annotation.time).slice(3)} ${
                          annotation.text ||
                          t(`annotations.type.${annotation.type}` as TranslationKey)
                        }`}
                        aria-label={t('timeline.laneAnnotations')}
                        onClick={() => {
                          updateBundle(activePane, (bundle) => ({
                            ...bundle,
                            selectedId: annotation.id,
                          }));
                          seekActive(annotation.time);
                        }}
                      />
                    ))}
                  </div>
                </div>
              )}
              {activeBundle.tracks.some((track) => track.samples.length > 0) && (
                <div
                  className="timeline-lane"
                  role="group"
                  aria-label={t('timeline.laneTracks')}
                >
                  <span className="lane-label">{t('timeline.laneTracks')}</span>
                  <div className="lane-track">
                    {activeBundle.tracks
                      .filter((track) => track.samples.length > 0)
                      .map((track) => {
                        const start = track.samples[0]?.time ?? 0;
                        const end =
                          track.samples[track.samples.length - 1]?.time ?? start;
                        return (
                          <button
                            key={track.id}
                            type="button"
                            className="lane-span"
                            style={{
                              left: `${(Math.min(start, duration) / duration) * 100}%`,
                              width: `${Math.max(0.6, ((Math.min(end, duration) - Math.min(start, duration)) / duration) * 100)}%`,
                              background: track.color,
                            }}
                            title={track.name}
                            aria-label={track.name}
                            onClick={() => {
                              updateBundle(activePane, (bundle) => ({
                                ...bundle,
                                selectedTrackId: track.id,
                              }));
                              seekActive(start);
                            }}
                          />
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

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
              {t('loop.pointA')}
            </button>
            <TimeField
              value={loop.a}
              clearable
              disabled={!source}
              label={t('time.pointA')}
              hint={t('time.hint')}
              invalidHint={t('time.invalid')}
              onCommit={(seconds) =>
                setLoop((p) => ({
                  ...p,
                  a: seconds === null ? null : duration > 0 ? Math.min(seconds, duration) : seconds,
                }))
              }
            />
            <button
              type="button"
              disabled={!source}
              onClick={() => setLoop((p) => ({ ...p, b: playerRef.current?.getState().time ?? 0 }))}
              title={t('loop.setB')}
            >
              {t('loop.pointB')}
            </button>
            <TimeField
              value={loop.b}
              clearable
              disabled={!source}
              label={t('time.pointB')}
              hint={t('time.hint')}
              invalidHint={t('time.invalid')}
              onCommit={(seconds) =>
                setLoop((p) => ({
                  ...p,
                  b: seconds === null ? null : duration > 0 ? Math.min(seconds, duration) : seconds,
                }))
              }
            />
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
      )}

      {openUrlOpen && (
        <div className="about-backdrop" role="presentation">
          <div
            className="about-dialog open-url-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t('openUrl.title')}
          >
            <div className="about-header">
              <h2>{t('openUrl.title')}</h2>
              <button
                type="button"
                aria-label={t('openUrl.cancel')}
                onClick={() => setOpenUrlOpen(false)}
              >
                ×
              </button>
            </div>
            <p className="hint-text">{t('openUrl.hint')}</p>
            <label className="field open-url-field">
              {t('openUrl.label')}
              <input
                type="url"
                value={openUrlValue}
                placeholder={t('openUrl.placeholder')}
                autoFocus
                onChange={(e) => setOpenUrlValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !openUrlBusy) {
                    void openFromUrl(openUrlValue, { download: openUrlDownload });
                  }
                  if (e.key === 'Escape') setOpenUrlOpen(false);
                }}
              />
            </label>
            {isTauri() && (
              <label className="field">
                <input
                  type="checkbox"
                  checked={openUrlDownload}
                  onChange={(e) => setOpenUrlDownload(e.target.checked)}
                />
                {t('openUrl.downloadCache')}
              </label>
            )}
            <p className="hint-text">{t('openUrl.limits')}</p>
            {openUrlError && (
              <p className="error" role="alert">{openUrlError}</p>
            )}
            {openUrlProgress !== null && (
              <p className="hint-text" role="status">
                {t('openUrl.downloading', { percent: openUrlProgress })}
              </p>
            )}
            <div className="group">
              <button
                type="button"
                className="primary"
                disabled={openUrlBusy}
                onClick={() => void openFromUrl(openUrlValue, { download: openUrlDownload })}
              >
                {openUrlBusy ? t('openUrl.checking') : t('openUrl.submit')}
              </button>
              {openUrlStreamAnyway && (
                <button
                  type="button"
                  disabled={openUrlBusy}
                  onClick={() => void openFromUrl(openUrlValue, { streamAnyway: true })}
                >
                  {t('openUrl.streamAnyway')}
                </button>
              )}
              <button type="button" onClick={() => setOpenUrlOpen(false)}>
                {t('openUrl.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
      {aboutOpen && <AboutView onClose={() => setAboutOpen(false)} />}
      {paletteOpen && (
        <CommandPalette
          commands={commands}
          onClose={() => setPaletteOpen(false)}
          t={t}
        />
      )}
      <input
        ref={csvInputRef}
        type="file"
        accept=".csv,text/csv"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importCsvTrack(file);
          e.target.value = '';
        }}
      />
      <input
        ref={srtInputRef}
        type="file"
        accept=".srt"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importSrt(file);
          e.target.value = '';
        }}
      />
      <input
        ref={parityInputRefs.trc}
        type="file"
        accept=".trc"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importTrc(file);
          e.target.value = '';
        }}
      />
      <input
        ref={parityInputRefs.openPose}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importOpenPose(file);
          e.target.value = '';
        }}
      />
      <input
        ref={parityInputRefs.image}
        type="file"
        accept="image/*,.svg"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importImageOverlay(file);
          e.target.value = '';
        }}
      />
      <input
        ref={kvaInputRef}
        type="file"
        accept=".kva"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void openKvaFile(file);
          e.target.value = '';
        }}
      />
      {customEditor && (
        <CustomToolEditor
          initial={customEditor.initial}
          onSave={saveCustomDef}
          onCancel={() => setCustomEditor(null)}
        />
      )}
      {kvaReport && (
        <KvaReport
          result={kvaReport.result}
          fileName={kvaReport.fileName}
          onMerge={() => applyKva(false)}
          onReplace={() => applyKva(true)}
          onCancel={() => setKvaReport(null)}
        />
      )}
    </div>
  );
}
