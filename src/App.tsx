// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useEffect, useRef, useState } from 'react';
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
  engineErrorMessage,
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

declare const __APP_VERSION__: string;

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<VideoPlayer | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const loadTokenRef = useRef(0);
  const overlayTokenRef = useRef(0);
  const overlayTimerRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const probeRef = useRef<VideoProbe | null>(null);
  const sourceRef = useRef<VideoSource | null>(null);
  const proxyPathRef = useRef<string | null>(null);
  const perfModeRef = useRef<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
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

  // Frame-accurate still from the FFmpeg engine, shown while paused/stepping
  // so stepping does not depend on webview seek precision.
  const showEngineFrame = useCallback((t: number) => {
    const path = proxyPathRef.current ?? sourceRef.current?.path;
    if (!path || !isTauri()) return;
    const token = ++overlayTokenRef.current;
    extractFrame(path, t * 1000, 1280, perfModeRef.current)
      .then((frame) => {
        if (frame && token === overlayTokenRef.current) {
          setFrameOverlay(`data:${frame.mimeType};base64,${frame.jpegBase64}`);
        }
      })
      .catch((e: unknown) => {
        if (token === overlayTokenRef.current) setNotice(engineErrorMessage(e));
      });
  }, []);

  const showEngineFrameDebounced = useCallback(
    (t: number) => {
      if (overlayTimerRef.current !== null) window.clearTimeout(overlayTimerRef.current);
      overlayTimerRef.current = window.setTimeout(() => showEngineFrame(t), 120);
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
      // Desktop: read real metadata (fps, codec, size) through ffprobe.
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
            if (token === loadTokenRef.current) setNotice(engineErrorMessage(e));
          });
      }
    },
    [rate],
  );

  // Create the phase-1 HTML5 player once the <video> element exists.
  useEffect(() => {
    if (!videoRef.current || playerRef.current) return;
    const player = new Html5Player(videoRef.current);
    playerRef.current = player;
    const offs = [
      player.on('metadata', () => {
        // Probed metadata (original file) wins over the playing element,
        // which may be showing the downscaled proxy.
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
      player.on('error', () =>
        setError(
          'Impossibile riprodurre questo file nella webview (codec non supportato?). ' +
            'Crea il proxy 720p con il motore FFmpeg per riprodurlo comunque.',
        ),
      ),
    ];
    return () => {
      offs.forEach((off) => off());
      player.dispose();
      playerRef.current = null;
    };
  }, []);

  // Smooth time display + A-B loop enforcement while playing.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const player = playerRef.current;
      if (player) {
        const t = player.getState().time;
        const jump = loopJumpTarget(t, loop, loopOn);
        if (jump !== null) {
          player.seek(jump);
          setTime(jump);
        } else {
          setTime(t);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, loop, loopOn]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player || !source) return;
    if (player.getState().playing) {
      player.pause();
      const t = player.getState().time;
      setTime(t);
      showEngineFrame(t);
    } else {
      void player.play().catch(() => setError('Riproduzione non avviata.'));
    }
  }, [source, showEngineFrame]);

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
    (t: number) => {
      playerRef.current?.seek(t);
      setTime(t);
      if (!playerRef.current?.getState().playing) showEngineFrameDebounced(t);
    },
    [showEngineFrameDebounced],
  );

  // Create (or reuse from cache) a 720p proxy and play it, keeping the
  // original path for analysis/export. Encoding is CPU x264; hardware is
  // only an optional decode bonus in Auto mode.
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
      setNotice(
        result.cached
          ? 'Proxy 720p riusato dalla cache.'
          : 'Proxy 720p pronto: riproduzione sul proxy, originale conservato.',
      );
    } catch (e) {
      setNotice(engineErrorMessage(e));
    } finally {
      off();
      setProxyBusy(false);
    }
  }, [proxyBusy, rate]);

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

  // Keyboard: space play/pause, arrows step 1 frame (shift = 10), I/O loop points.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!source) return;
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [source, togglePlay, step]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && looksLikeVideo(file)) loadSource(sourceFromFile(file));
    else if (file) setError(`"${file.name}" non sembra un file video.`);
  };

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
            <p>Analisi video sportiva multipiattaforma - v{__APP_VERSION__}</p>
          </div>
        </div>
        <div className="topbar-actions">
          <label className="field">
            Prestazioni
            <select
              value={perfMode}
              onChange={(e) => {
                if (isPerformanceMode(e.target.value)) setPerfMode(e.target.value);
              }}
              title="Auto: accelerazione hardware se disponibile. CPU: solo software, sempre funzionante."
            >
              {PERFORMANCE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode === 'auto' ? 'Auto (HW se c\u2019e)' : 'Solo CPU'}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" onClick={() => void openPicker()}>
            Apri video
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

      <main className="stage">
        <video ref={videoRef} className={source ? 'video' : 'video hidden'} />
        {frameOverlay && source && (
          <img className="frame-overlay" src={frameOverlay} alt="" aria-hidden="true" />
        )}
        {!source && (
          <div className="empty">
            <h2>Trascina qui un video di partita</h2>
            <p>
              Oppure usa <strong>Apri video</strong>. Tutto resta sul tuo computer: nessun account,
              nessun caricamento online.
            </p>
            <p className="hint">
              Riproduzione, slow-motion, fotogramma preciso via FFmpeg, proxy 720p per i file pesanti, loop A-B.
              Poi: annotazioni, calibrazione del campo, rilevamento giocatrici e palla.
            </p>
          </div>
        )}
        {dragging && <div className="drop-overlay">Rilascia per aprire il video</div>}
      </main>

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

      <section className="panel" aria-label="Controlli di riproduzione">
        <div className="fileline">
          {source ? (
            <>
              <span className="filename" title={source.path ?? source.name}>
                {source.name}
              </span>
              <span className="filemeta">
                {meta.width > 0 ? `${meta.width}x${meta.height}` : 'risoluzione ?'}
                {' - '}
                {duration > 0 ? formatDuration(duration) : 'durata ?'}
                {duration > 0 && ` - ${totalFrames(duration, fps)} frame a ${formatFps(fps)} fps`}
                {probe &&
                  ` - ${probe.codec} - ${formatFileSize(probe.fileSizeBytes)}` +
                    (probe.rotationDeg !== 0 ? ` - rotazione ${probe.rotationDeg} gradi` : '')}
              </span>
              {proxyPath ? (
                <span className="badge" title="Riproduzione sul proxy leggero; analisi ed export restano sull'originale">
                  proxy 720p attivo
                </span>
              ) : (
                proxy.needed && (
                  <span className="badge" title="File pesante per la CPU o codec non supportato dalla webview">
                    proxy consigliato
                  </span>
                )
              )}
              {source.path && !proxyPath && (
                <button
                  type="button"
                  disabled={proxyBusy}
                  onClick={() => void createProxy()}
                  title="Crea una copia leggera 720p (CPU) per analisi fluida"
                >
                  {proxyBusy ? `Proxy ${Math.round(proxyPercent)}%` : 'Crea proxy 720p'}
                </button>
              )}
              {proxyBusy && (
                <span className="proxy-progress" aria-label="Avanzamento proxy">
                  <span style={{ width: `${Math.min(100, proxyPercent)}%` }} />
                </span>
              )}
            </>
          ) : (
            <span className="filemeta">Nessun video caricato</span>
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
              aria-label="Linea temporale"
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
          <span className="framebox" title="Frame corrente / totale">
            f {timeToFrame(time, fps)}
            {duration > 0 ? ` / ${totalFrames(duration, fps)}` : ''}
          </span>
        </div>

        <div className="controls">
          <div className="group" role="group" aria-label="Trasporto">
            <button type="button" disabled={!source} onClick={() => step(-10)} title="Indietro 10 frame (Maiusc + freccia sinistra)">
              -10f
            </button>
            <button type="button" disabled={!source} onClick={() => step(-1)} title="Frame precedente (freccia sinistra)">
              {'\u25C0'}|
            </button>
            <button type="button" className="play" disabled={!source} onClick={togglePlay} title="Play / pausa (spazio)">
              {playing ? '\u275A\u275A Pausa' : '\u25B6 Play'}
            </button>
            <button type="button" disabled={!source} onClick={() => step(1)} title="Frame successivo (freccia destra)">
              |{'\u25B6'}
            </button>
            <button type="button" disabled={!source} onClick={() => step(10)} title="Avanti 10 frame (Maiusc + freccia destra)">
              +10f
            </button>
          </div>

          <div className="group" role="group" aria-label="Velocita">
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
            fps
            <select
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              title="Frame rate per l'avanzamento frame per frame (dal file, modificabile)"
            >
              {!(FPS_OPTIONS as readonly number[]).includes(fps) && (
                <option value={fps}>{formatFps(fps)} (dal file)</option>
              )}
              {FPS_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <div className="group" role="group" aria-label="Loop A-B">
            <button
              type="button"
              disabled={!source}
              onClick={() => setLoop((p) => ({ ...p, a: playerRef.current?.getState().time ?? 0 }))}
              title="Imposta inizio loop (I)"
            >
              A{loop.a !== null ? ` ${formatTimecode(loop.a).slice(3)}` : ''}
            </button>
            <button
              type="button"
              disabled={!source}
              onClick={() => setLoop((p) => ({ ...p, b: playerRef.current?.getState().time ?? 0 }))}
              title="Imposta fine loop (O)"
            >
              B{loop.b !== null ? ` ${formatTimecode(loop.b).slice(3)}` : ''}
            </button>
            <button
              type="button"
              className={loopOn ? 'active' : ''}
              disabled={!range}
              onClick={() => setLoopOn((v) => !v)}
              title="Ripeti il segmento A-B"
            >
              Loop
            </button>
            <button
              type="button"
              disabled={loop.a === null && loop.b === null}
              onClick={() => {
                setLoop(EMPTY_LOOP);
                setLoopOn(false);
              }}
            >
              Azzera
            </button>
          </div>
        </div>

        <p className="keys">
          Spazio: play/pausa - Frecce: frame - Maiusc+frecce: 10 frame - I/O: punti A/B del loop.
          Modalita {perfMode === 'cpu' ? 'solo CPU (software)' : 'auto'}: l'accelerazione
          hardware e un bonus, mai un requisito.
        </p>
      </section>
    </div>
  );
}
