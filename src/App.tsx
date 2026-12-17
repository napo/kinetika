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
  isFps,
  loopJumpTarget,
  loopRange,
  stepFrameTime,
  timeToFrame,
  totalFrames,
  type Fps,
  type LoopSegment,
} from './core/playback';
import {
  DEFAULT_PERFORMANCE_MODE,
  PERFORMANCE_MODES,
  isPerformanceMode,
  recommendProxy,
  type PerformanceMode,
} from './core/performance';
import { isTauri, looksLikeVideo, pickVideoNative, sourceFromFile } from './platform/openVideo';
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
  const [fps, setFps] = useState<Fps>(DEFAULT_FPS);
  const [loop, setLoop] = useState<LoopSegment>(EMPTY_LOOP);
  const [loopOn, setLoopOn] = useState(false);
  const [perfMode, setPerfMode] = useState<PerformanceMode>(DEFAULT_PERFORMANCE_MODE);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const duration = Number.isFinite(meta.duration) ? meta.duration : 0;
  const range = loopRange(loop);

  const loadSource = useCallback((next: VideoSource) => {
    setError(null);
    setLoop(EMPTY_LOOP);
    setLoopOn(false);
    setTime(0);
    setPlaying(false);
    setMeta({ duration: Number.NaN, width: 0, height: 0 });
    setSource(next);
    playerRef.current?.load(next);
    playerRef.current?.setRate(rate);
  }, [rate]);

  // Create the phase-1 HTML5 player once the <video> element exists.
  useEffect(() => {
    if (!videoRef.current || playerRef.current) return;
    const player = new Html5Player(videoRef.current);
    playerRef.current = player;
    const offs = [
      player.on('metadata', () => setMeta(player.getMetadata())),
      player.on('play', () => setPlaying(true)),
      player.on('pause', () => setPlaying(false)),
      player.on('ended', () => setPlaying(false)),
      player.on('error', () =>
        setError(
          'Impossibile riprodurre questo file nella webview (codec non supportato?). ' +
            'Nella fase FFmpeg il file verra letto direttamente dal motore nativo.',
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
      setTime(player.getState().time);
    } else {
      void player.play().catch(() => setError('Riproduzione non avviata.'));
    }
  }, [source]);

  const step = useCallback(
    (deltaFrames: number) => {
      const player = playerRef.current;
      if (!player || !source) return;
      player.pause();
      const target = stepFrameTime(player.getState().time, deltaFrames, fps, duration);
      player.seek(target);
      setTime(target);
    },
    [source, fps, duration],
  );

  const seekTo = useCallback((t: number) => {
    playerRef.current?.seek(t);
    setTime(t);
  }, []);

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
        {!source && (
          <div className="empty">
            <h2>Trascina qui un video di partita</h2>
            <p>
              Oppure usa <strong>Apri video</strong>. Tutto resta sul tuo computer: nessun account,
              nessun caricamento online.
            </p>
            <p className="hint">
              Fase 1: riproduzione, slow-motion, avanzamento frame per frame, loop A-B.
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
                {duration > 0 && ` - ${totalFrames(duration, fps)} frame a ${fps} fps`}
              </span>
              {recommendProxy(meta.width, meta.height, duration) && (
                <span className="badge" title="File pesante per la CPU: nella fase FFmpeg verra creato un proxy leggero per l'analisi">
                  proxy consigliato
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
              onChange={(e) => {
                const v = Number(e.target.value);
                if (isFps(v)) setFps(v);
              }}
              title="Frame rate usato per l'avanzamento frame per frame"
            >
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
