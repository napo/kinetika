<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinetika

Analisi video sportiva **multipiattaforma** (Linux, Windows, macOS), local-first:
nessun account, nessun caricamento online. Ispirata a Kinovea, che gira solo su
Windows (WinForms/.NET Framework 4.8, circa 189.000 righe C#): qui il codice e
nuovo, scritto da zero con Tauri 2 + React 19 + TypeScript + Vite, lo stesso
stack di MatchUp. Obiettivo finale: estrarre giocatrici e tocchi di palla da un
video di partita di pallavolo, con calibrazione del campo.

## Principio CPU-first

L'accelerazione hardware / GPU **non e sempre disponibile** e non deve mai
essere un requisito: e un bonus opzionale.

- Decodifica software sempre funzionante; accelerazione hardware (VAAPI su
  Linux, VideoToolbox su macOS, DXVA su Windows) solo se presente.
- Impostazione **Prestazioni: Auto / Solo CPU** in alto a destra. "Auto" usa
  l'hardware quando c'e; "Solo CPU" forza il percorso software.
- File pesanti (sopra il 1080p, o partite molto lunghe): flusso **proxy** -
  copia ridimensionata leggera per l'analisi, originale conservato per
  l'export. L'interfaccia segnala gia "proxy consigliato" quando serve.
- Rendering overlay con Canvas 2D / SVG: nessuna dipendenza da WebGL.
- Detection futura (ONNX) pensata per CPU: modello piccolo, input
  ridimensionato, salto di frame (stride) per restare intorno a 10 inferenze
  al secondo di video; la GPU, se c'e, accelera soltanto.

### Budget di prestazioni CPU (obiettivi di progetto)

| Attivita | Obiettivo su CPU comune (4 core) |
| --- | --- |
| Playback 1080p H.264 software | fluido, slow-motion inclusi |
| Step frame su proxy 720p/1080p | istantaneo (cache frame) |
| Creazione proxy da 4K | in background, analisi possibile sul proxy appena pronto |
| Detection giocatrici/palla | ~10 inferenze/s di video (stride automatico), modello piccolo |
| Memoria | cache frame limitata e configurabile, niente caricamento integrale del file |

## Fase 1 (questa): cosa funziona

- Apertura video: drag-and-drop, pulsante "Apri video" (dialogo nativo su
  desktop Tauri, selettore file sul web).
- Play/pausa (spazio), avanzamento frame per frame (frecce, Maiusc = 10 frame),
  slow-motion 0.1x / 0.25x / 0.5x / 1x / 2x.
- Timeline con scrub, timecode `HH:MM:SS.mmm`, numero di frame corrente/totale.
- fps dichiarabile (25/30/50/60, default 30) per lo step frame.
- Loop A-B: punti con pulsanti o tasti I/O, regione evidenziata sulla timeline.
- Nome file, risoluzione, durata; avviso "proxy consigliato" per file pesanti.
- Video di prova sintetico in `fixtures/test-pallavolo.mp4` (1280x720, 30 fps,
  5 s, palla in movimento su campo stilizzato).

Limiti onesti della fase 1: la riproduzione usa il player HTML5 della webview,
quindi i codec supportati dipendono dalla piattaforma (WebKitGTK su Linux,
WebView2 su Windows, WKWebView su macOS; H.264 MP4 e la scelta sicura) e lo
seek e preciso quanto consente il browser, non garantito al singolo frame su
file con GOP lunghi. La fase 2 sostituisce il motore con FFmpeg/Rust dietro la
stessa interfaccia.

## Architettura

- `src/core/` - logica pura TypeScript (timecode, matematica dei frame, loop
  A-B, politica CPU-first/proxy/stride): niente React, DOM o Tauri. Testata con
  Vitest (`*.test.ts` accanto al codice).
- `src/player/` - interfaccia `VideoPlayer` e adapter HTML5 di fase 1. Il
  motore FFmpeg/Rust futuro (estrazione frame, cache, proxy, decodifica
  hardware opzionale) implementera la stessa interfaccia.
- `src/platform/` - apertura file astratta: web (File/blob) e Tauri (dialogo
  nativo, percorso assoluto pronto per FFmpeg).
- `src/App.tsx` - interfaccia in italiano, tema scuro da strumento video.
- `src-tauri/` - guscio desktop Tauri 2 (versioni allineate a volleymatchup).

## Come si avvia

Prerequisiti: Node.js 20+ e npm. Per il desktop anche Rust (rustup) e le
librerie di sistema Tauri:

- **Linux** (Debian/Ubuntu): `libwebkit2gtk-4.1-dev build-essential curl wget
  file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
- **Windows**: Microsoft C++ Build Tools + WebView2 (gia presente su Windows 11)
- **macOS**: Xcode Command Line Tools (`xcode-select --install`)

```bash
npm install
npm run dev          # web, http://localhost:5173
npm test             # test unitari del core
npm run typecheck    # controllo tipi
npm run build        # build di produzione in dist/
npm run desktop:dev  # app desktop Tauri (richiede Rust)
npm run desktop:build
```

Nota: le icone in `src-tauri/icons/` sono PNG provvisorie; per i pacchetti
Windows/macOS generare `.ico`/`.icns` con `npm run tauri icon` da un PNG
1024x1024 definitivo.

## Roadmap

1. **Fase 1 (fatta)**: scaffold multipiattaforma, player, step frame,
   slow-motion, timeline, loop A-B, politica CPU-first.
2. **Fase 2**: motore FFmpeg/Rust - estrazione frame precisa, cache frame,
   proxy automatico per file pesanti, metadati reali (fps dal file).
3. **Fase 3**: annotazioni (disegni, keyframe, misure) e calibrazione del
   campo con omografia (coordinate reali 18x9 m), overlay Canvas 2D.
4. **Fase 4**: detection ONNX su CPU (giocatrici + palla, modello piccolo,
   stride) e tracking, traiettorie su pianta 2D.
5. **Fase 5**: eventi/tocchi di palla, export CSV/JSON (verso OpenVolleyScout),
   packaging Linux/Windows/macOS.

## Licenza

Codice nuovo: AGPL-3.0-or-later. Documentazione: CC-BY-4.0.
Kinovea (GPL-2.0) e solo l'ispirazione funzionale: **nessun codice copiato**
da Kinovea. Il nome viene dal greco κινητική, la scienza del movimento.
