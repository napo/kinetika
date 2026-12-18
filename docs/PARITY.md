<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Kinovea parity matrix

Audited 2026-12-18 against the actual Kinetika code (not roadmap
claims) and Kinovea's feature set / source tree structure. Kinovea
is functional inspiration only; no Kinovea code is copied.
Statuses: **done**, **partial**, **missing**, **out of scope**
(with reason). CPU-first and multiplatform rules apply throughout:
nothing below may require a GPU or a single operating system.

## Playback and observation

| Kinovea feature | Status | Notes |
| --- | --- | --- |
| Slow motion / speed control | done | 0.1x-2x, baked into video export |
| Frame-by-frame stepping | done | frame-accurate FFmpeg stills on desktop |
| A-B loop | done | |
| Deinterlace | done | yadif in stills/proxy/export (desktop); web declared |
| Zoom / pan / minimap | done | per pane, exact pointer mapping |
| Mirror / rotate | done | 90-degree steps |
| Brightness / contrast | done | display-only, declared |
| Magnifier tool | partial | zoom-at-cursor covers the use; no separate magnifier lens drawing |
| Aspect-ratio override | done | native/4:3/16:9/1:1/9:16 display aspect; measurements keep native coordinates |
| Video filters (other) | partial | deinterlace + image adjust; no filter chain |
| Audio waveform / scrubbing | done | local decode, timeline peaks lane, onset sync markers click-to-seek |

## Drawings and annotation

| Kinovea feature | Status | Notes |
| --- | --- | --- |
| Line, arrow, cross, marker | done | |
| Angle (goniometer) | done | + angle to horizontal/vertical core readout |
| Circle/ellipse, rectangle, polygon | done | measured dimensions |
| Pencil / freehand, polyline | done | freehand; polygon for closed shapes |
| Text / labels on drawings | done | label per annotation, rendered in exports |
| Grid drawing | done | reference grid rectangle (this pass) |
| Spotlight | done | dim outside ellipse (this pass) |
| Stopwatch / chronometer | done | start/stop, calibration factor in model |
| Counter | done | +/- shortcuts |
| Number sequence | partial | counter covers counting; no auto-incrementing sequence stamps |
| Cadence / metronome | done | beat overlay + optional click, BPM manual or from dominant frequency |
| Coordinate system drawing | partial | calibration plane + top-down view instead |
| Custom tools (generic posture) | done | points/segments/angles as a unit, static placement |
| Bitmap / SVG drawing import | done | image overlay position/scale/opacity, persisted, rendered in exports |
| Drawing fade in/out | done | model + rendering + UI fade/stopwatch-factor controls |
| Key images with comments | done | thumbnails, timeline lane, slideshow, PDF |
| Style presets | done | persisted, JSON export/import |

## Calibration and measurement

| Kinovea feature | Status | Notes |
| --- | --- | --- |
| Line calibration | done | coexists with plane mode |
| Plane calibration / perspective grid | done | homography, projected grid, residuals, quality warnings |
| Regulation field markings + anchors | done | beyond Kinovea: internal lines per sport preset |
| Off-frame / rotated calibration | done | corners outside frame, 90-degree court rotation |
| Lens distortion calibration | done | radial k1/k2 manual line-straightening grid, calibration undistorted, export frames undistorted; no checkerboard auto-calibration |
| Camera-motion compensation | done | background reference track shifts overlay/trajectories; pixels not warped, rotation/zoom not compensated |
| Rolling-shutter correction | partial | not corrected; declared here (was missing in the 13-function list, remains the one partial) |
| Manual point tracking | done | |
| Semi-automatic tracking | done | color NCC native-res, prediction, re-acquisition, backward |
| Circle (Hough) tracker | done | CPU radial edge search around seed, per-sample confidence |
| Trajectories + labels | done | speed-colored trail, track names |
| Linear kinematics | done | plane metres, airborne/off-plane declared invalid |
| Angular kinematics | done | tracked angles, angular vel/acc, angle-angle diagram |
| Segment model / center of mass | done | de Leva estimate, labeled |
| Data smoothing / filtering | done | window control on kinematics/charts |
| FFT / frequency analysis | partial | dominant frequency (cadence) readout; no spectrum plot |
| Charts | done | multi-series, playhead sync, data table, CSV |

## Comparison, library, import/export

| Kinovea feature | Status | Notes |
| --- | --- | --- |
| Dual screen + synchronization | done | anchor sync, rate ratio, overlay/difference |
| Side-by-side composite export | done | both panes + annotations synchronized, MP4 desktop / WebM web |
| File explorer / recents / favorites | done | library home, favorite folders, thumbnails |
| Workspaces | done | named workspaces save/load/delete (mode, layout, focus, Measure steps), persisted |
| Auto-save / recovery | done | autosave + analysis snapshots per recent |
| KVA import | done | read-only best-effort with report |
| CSV track import | done | time,x,y, pixel normalization (this pass) |
| SRT import | done | cues become key images (this pass) |
| TRC / OpenPose import | done | format import only: TRC markers + OpenPose keypoints/skeleton as tracks/segments; no detection |
| Annotated video export | done | MP4 desktop / WebM web, keyframe pauses + captions |
| Image / sequence / slideshow export | done | PNG/JPEG, ZIP sequence, contact sheet, PDF |
| Spreadsheet export | done | CSV + XLSX, validity declared |
| Project file | done | JSON, single source of truth |
| GIF export | done | hand-written GIF89a encoder, A-B loop, bounded frames/width, destination first |
| Shortcut customization | done | remappable transport/focus keys, conflict detection, persisted, reset |
| Language packs | partial | EN/IT dictionaries, flag dropdown; adding a language is a dictionary file |

## Capture

| Kinovea feature | Status | Notes |
| --- | --- | --- |
| Webcam / USB camera capture | done | getUserMedia, device + resolution choice (phase 10) |
| Recording to file | done | MediaRecorder, negotiated mime, open-in-analysis |
| Delayed replay | done | 0-30 s ring buffer, bounded memory |
| Dual capture | done | two getUserMedia streams, synchronized record, delayed replay both; software sync declared |
| Capture triggers (audio/motion) | done | motion/audio/manual triggers, threshold, hysteresis auto-stop, pre-roll ZIP from delay buffer |
| Machine-vision cameras (Basler, IDS, Baumer, Daheng, GenICam, HTTP/IP) | out of scope | maintainer decision 2026-12-18: no camera drivers/SDKs now; standard OS/browser cameras only |
| High-speed camera control | out of scope | follows from driver decision; files from such cameras open normally |

## Summary

68 features audited: **59 done, 7 partial, 0 missing, 2 out of
scope** (each table row counted once; recount after the parity
completion pass that closed the 13 missing functions). Partials:
magnifier (zoom-at-cursor), video filters, number sequence,
coordinate-system drawing, FFT spectrum plot, language packs,
rolling-shutter correction. Automatic player/ball detection
starts only after this parity base, per maintainer direction.
