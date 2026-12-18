<!--
SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Builds, releases and auto-update

How Kinetika is packaged, released and updated, and the exact manual
steps the maintainer has to do once (the assistant's GitHub App cannot
write `.github/workflows/`, so workflow files are prepared in the
repository working tree and committed by the maintainer personally).

## What gets built

| Channel | Trigger | Output |
| --- | --- | --- |
| Desktop release | push of a `vX.Y.Z` tag | GitHub Release with installers + `latest.json` |
| Desktop test build | manual run of the *Build apps* workflow | workflow artifacts only, no release |
| Web version | push to `main` (or manual run) | GitHub Pages: <https://napo.github.io/kinetika/> |

Desktop artifacts per release:

- **Windows x86_64**: NSIS installer (`Kinetika_<version>_x64-setup.exe`)
  and MSI (`Kinetika_<version>_x64_en-US.msi`).
- **macOS Apple Silicon**: `Kinetika_<version>_aarch64.dmg`.
- **macOS Intel**: `Kinetika_<version>_x64.dmg` (see the cross-compile
  note below).
- **Linux x86_64**: `kinetika_<version>_amd64.deb`,
  `Kinetika-<version>-1.x86_64.rpm`,
  `kinetika_<version>_amd64.AppImage`.
- **Updater artifacts** (minisign-signed, used by auto-update, not meant
  for manual download): `Kinetika_<version>_aarch64.app.tar.gz`,
  `Kinetika_<version>_x86_64.app.tar.gz`, the AppImage itself on Linux,
  the NSIS installer itself on Windows — each with a `.sig` file — plus
  `latest.json`, the updater manifest.

## The tag = version rule

The git tag, `package.json`, `src-tauri/tauri.conf.json` and
`src-tauri/Cargo.toml` must all carry the same version. The first job of
the release workflow runs `scripts/check-version.mjs <tag>` and fails
before building anything when they disagree, so a release can never be
published under a version different from the one inside the binaries
(which is also what the updater compares).

Check locally at any time:

```sh
node scripts/check-version.mjs          # the three files agree?
node scripts/check-version.mjs v0.9.0   # ... and match this tag?
```

## One-time maintainer setup

### 1. Commit the workflows, scripts, docs and icon binaries

The workflow files (`.github/workflows/build-apps.yml`,
`.github/workflows/deploy-pages.yml`), the release scripts
(`scripts/*.mjs`) and these docs have to be committed and pushed by
the maintainer. The icon/logo binaries are already in the repository
(committed 2026-12-18, `56ed170`), so CI icon generation from
`assets/logo.webp.b64` via `scripts/generate-icons.mjs` is only a
fallback and can be removed from the workflows once the committed
icons are confirmed complete on all platforms.

```sh
git add .github/workflows docs scripts
git commit -m "Add release and Pages workflows and release scripts"
git push
```

(The exact file list may grow — e.g. `src-tauri/` updater configuration
prepared alongside — commit those in the same or a following commit;
the point is that `.github/workflows/` can only be pushed by the
maintainer.)

### 2. Add the updater signing secrets

Auto-update artifacts are signed with the same minisign keypair already
used for `napo/volleyreportxls`. Add two repository secrets (Settings →
Secrets and variables → Actions), or with the GitHub CLI:

```sh
gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri-keys/<private-key-file>
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
# (the second command prompts for the key password; skip it / leave it
#  empty when the key has no password)
```

Never commit the private key. If the secret is missing, the workflow
still builds and publishes installers, but without updater artifacts
and without `latest.json`, and logs a warning — auto-update simply
does not offer that release. The public key is in
`src-tauri/tauri.conf.json` (`plugins.updater.pubkey`); the app refuses
updates whose signature does not verify against it, so the keypair
must stay the same across releases.

### 3. GitHub Pages

Already enabled by the maintainer (Settings → Pages → Source:
*GitHub Actions*). Nothing publishes until `deploy-pages.yml` is
committed (step 1); after the first push to `main` with the workflow in
place, verify <https://napo.github.io/kinetika/> loads and check the
*Deploy web build to GitHub Pages* run in the Actions tab.

## Cutting a release

1. Make sure the version is bumped consistently in `package.json`,
   `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and write
   the release notes as `docs/releases/vX.Y.Z.md` (the workflow uses
   that file as the release body and as the updater notes; without it,
   GitHub-generated notes are used). Commit and push to `main`.
2. Verify and tag:

   ```sh
   node scripts/check-version.mjs v0.9.0
   git tag v0.9.0
   git push origin v0.9.0
   ```

3. Watch the *Build apps* run in the Actions tab: version check, four
   desktop builds (Windows, macOS arm64, macOS x86_64, Linux), then
   the release job.
4. Check the published Release: all installers, the `.app.tar.gz`
   updater archives, their `.sig` files and `latest.json` are
   attached; `latest.json` lists `darwin-aarch64`, `darwin-x86_64`,
   `linux-x86_64` and `windows-x86_64` with download URLs under the
   new tag.
5. Smoke-test at least one installer and, when possible, an update
   from the previous version.

To test packaging without releasing, run the *Build apps* workflow
manually (Actions → Build apps → Run workflow): it builds the same
matrix and uploads workflow artifacts, but creates no release.

### The existing `build.yml`

The older per-push CI workflow (`build.yml`, desktop artifacts on every
push) can stay for now: it gives a build check on each push, which the
tag/manual *Build apps* workflow does not. Recommendation: keep it
until the first successful tagged release, then decide — retiring it
saves CI minutes and removes a duplicate icon-generation path, at the
cost of losing per-push desktop build checks. Either way, editing or
deleting workflow files is a maintainer-only operation (see above).

## How auto-update works

The desktop app uses the Tauri updater plugin with the endpoint

```text
https://github.com/napo/kinetika/releases/latest/download/latest.json
```

`latest.json` (built by `scripts/updater-manifest.mjs` in the release
job) maps each platform to a signed updater archive attached to the
same release. When a newer version is found, the app downloads the
archive, verifies the minisign signature against the public key in
`tauri.conf.json`, and installs it (on Windows in passive mode: a
progress window, no wizard interaction).

Per-platform notes:

- **macOS**: update from the `.app.tar.gz` archives (separate arm64 and
  x86_64 entries).
- **Windows**: update from the NSIS installer.
- **Linux**: update works **only from the AppImage**. Installations
  from `.deb`/`.rpm` update through the package manager — download the
  new package from the release (the in-app updater cannot replace a
  system package).

## Signing and platform warnings (honest status)

- **macOS**: the app is only ad-hoc signed (`APPLE_SIGNING_IDENTITY="-"`),
  not signed with an Apple Developer ID and not notarized. Gatekeeper
  will warn on first launch; users open it via right-click → *Open*
  (or System Settings → Privacy & Security → *Open Anyway*). Updates
  installed by the updater do not re-trigger the quarantine warning.
- **Windows**: installers are not Authenticode-signed, so SmartScreen
  may show "Windows protected your PC" → *More info* → *Run anyway*.
- **Updater signatures** are separate from OS code signing: they are
  minisign signatures verified by the app itself, and they are what
  makes auto-update trustworthy despite the unsigned installers.
- **macOS Intel build**: cross-compiled on an Apple Silicon runner
  (`macos-latest` with the `x86_64-apple-darwin` target) because
  GitHub's Intel image (`macos-13`) is being retired and Intel runners
  are scarce. The binary and DMG are genuine x86_64, but CI never runs
  them on Intel hardware; if an Intel-specific problem is ever
  suspected, test on real hardware or temporarily switch that matrix
  job to an Intel runner while one is still available.

Proper Developer ID signing + notarization and an Authenticode
certificate are future packaging polish, not prerequisites.

## Linux codec dependencies (GStreamer)

Native playback on Linux goes through WebKitGTK, which decodes video
with GStreamer. The `.deb` and `.rpm` packages declare dependencies on
the GStreamer codec packages (`gstreamer1.0-libav`,
`gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad` on
Debian/Ubuntu; Fedora equivalents in the rpm) and on `ffmpeg`, so a
fresh install can play H.264 without a proxy and has the desktop
engine available. The **AppImage bundles the GStreamer media
framework** (`bundleMediaFramework`), so it should also play out of
the box; if videos still do not play on a minimal system, installing
the same codec packages from the distribution is the first thing to
try (e.g. on Debian/Ubuntu: `sudo apt install gstreamer1.0-libav
gstreamer1.0-plugins-good gstreamer1.0-plugins-bad`). When playback is
unavailable, the proxy workflow (desktop FFmpeg) remains the fallback.

## Local builds

```sh
npm ci
npm run desktop:build   # installers for the current platform
npm run build:web       # web version into dist/ (relative base path)
```

Local desktop builds produce updater artifacts only when
`TAURI_SIGNING_PRIVATE_KEY` (and password, if any) are set in the
environment; without them, add
`-- --config '{"bundle":{"createUpdaterArtifacts":false}}'` or export
the key. The release scripts can also be run by hand:

```sh
node scripts/collect-desktop.mjs dist-release --platform linux-x86_64
node scripts/updater-manifest.mjs dist-release --version 0.9.0 --tag v0.9.0 \
  --notes-file docs/releases/v0.9.0.md
node --test "scripts/*.test.mjs"   # release-script tests
```

## Why the web version does not embed ffmpeg.wasm

Evaluated and deliberately **not** integrated. The desktop engine
features (frame-accurate stills, proxies, annotated export) rely on a
system FFmpeg; the web build works through the HTML5 player instead.
Embedding ffmpeg.wasm would change that trade-off poorly:

- **Size**: the ffmpeg core is on the order of 30 MB of WebAssembly
  (plus worker glue) to download before the first engine operation —
  heavy for a page that currently loads fast and works offline as a
  PWA.
- **CPU**: the single-threaded core transcodes far slower than native
  FFmpeg. Creating a proxy from, or exporting, a long match file
  (tens of minutes of HD video) would take an impractical amount of
  time in a browser tab, with WebAssembly memory limits on top.
- **Multithreading needs headers GitHub Pages cannot set**: the
  multithreaded core requires `SharedArrayBuffer`, which browsers only
  expose to cross-origin-isolated pages served with
  `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`
  headers. GitHub Pages does not allow custom response headers, so the
  fast core cannot run on the current hosting (service-worker header
  hacks exist but are fragile and can break embedding/caching).
- **Benefit is narrow**: playback, annotation, calibration, tracking
  and measurement already work on the web; what is missing is mainly
  frame-accurate stills and transcoding, which the desktop app covers.

If web transcoding ever becomes a priority, the realistic routes are a
self-hosted deployment that can set COOP/COEP headers, or a small
server-side helper — not the current static Pages site.
