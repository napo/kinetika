// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Build the Tauri updater manifest (latest.json) for a GitHub Release.
//
// Usage:
//   node scripts/updater-manifest.mjs [releaseDir]
//        [--version <X.Y.Z>] [--tag <vX.Y.Z>] [--notes-file <file>]
//        [--out <file>] [--repo <owner/name>] [--pub-date <ISO 8601>]
//
// Defaults: releaseDir "dist-release", version from package.json,
// tag "v<version>", notes "", out "<releaseDir>/latest.json",
// repo "napo/kinetika", pub_date now (UTC).
//
// The app is configured with the endpoint
//   https://github.com/napo/kinetika/releases/latest/download/latest.json
// so latest.json must be attached to every release that should be
// offered as an update. Each platform entry points at the updater
// archive attached to the same release and carries the contents of its
// .sig file (minisign signature produced by the Tauri bundler when
// TAURI_SIGNING_PRIVATE_KEY is set at build time).
//
// Platform mapping (file names as produced by collect-desktop.mjs):
//   darwin-aarch64  Kinetika_<version>_aarch64.app.tar.gz
//   darwin-x86_64   Kinetika_<version>_x86_64.app.tar.gz
//   linux-x86_64    *.AppImage (Tauri 2 updater artifact; the
//                   .AppImage.tar.gz form is accepted as a fallback)
//   windows-x86_64  *-setup.exe (NSIS; .nsis.zip / .msi.zip / .msi
//                   accepted as fallbacks, in that order)
//
// Only platforms whose archive AND signature are present are included;
// missing platforms are warned about on stderr. When no platform can be
// included at all the script fails and writes nothing, so a broken or
// unsigned build cannot publish an empty manifest over a working one.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_REPO = "napo/kinetika";
export const PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"];

// Candidate matchers per platform, most preferred first. Each matcher
// receives the lower-cased file name.
const CANDIDATES = {
  "darwin-aarch64": [
    (name) => name.endsWith(".app.tar.gz") && /(aarch64|arm64)/.test(name),
  ],
  "darwin-x86_64": [
    (name) => name.endsWith(".app.tar.gz") && /(x86_64|x64|intel)/.test(name),
  ],
  "linux-x86_64": [
    (name) => name.endsWith(".appimage"),
    (name) => name.endsWith(".appimage.tar.gz"),
  ],
  "windows-x86_64": [
    (name) => name.endsWith("-setup.exe"),
    (name) => name.endsWith(".nsis.zip"),
    (name) => name.endsWith(".exe"),
    (name) => name.endsWith(".msi.zip"),
    (name) => name.endsWith(".msi"),
  ],
};

/**
 * Pick the updater archive for a platform from a list of file names.
 * Signature files are never candidates. Deterministic: candidates are
 * tried in preference order, names in sorted order. Returns null when
 * nothing matches.
 */
export function pickArchive(platform, fileNames) {
  const matchers = CANDIDATES[platform] ?? [];
  const names = fileNames.filter((name) => !name.toLowerCase().endsWith(".sig")).sort();
  for (const matches of matchers) {
    const found = names.find((name) => matches(name.toLowerCase()));
    if (found) return found;
  }
  return null;
}

/** Download URL of a release asset. */
export function assetUrl(repo, tag, fileName) {
  return `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(fileName)}`;
}

/**
 * Pure manifest builder. `assets` is a list of
 * { name, signature } where signature is the .sig file contents for
 * that asset (or null/empty when missing). Returns
 * { manifest, included, missing, warnings }.
 */
export function buildManifest({ version, tag, notes = "", pubDate, repo = DEFAULT_REPO, assets }) {
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  const fileNames = assets.map((asset) => asset.name);
  const platforms = {};
  const included = [];
  const missing = [];
  const warnings = [];

  for (const platform of PLATFORMS) {
    const archive = pickArchive(platform, fileNames);
    if (!archive) {
      missing.push(platform);
      warnings.push(`${platform}: no updater archive found`);
      continue;
    }
    const signature = (byName.get(archive)?.signature ?? "").trim();
    if (!signature) {
      missing.push(platform);
      warnings.push(
        `${platform}: ${archive} has no .sig signature ` +
          `(was TAURI_SIGNING_PRIVATE_KEY set during the build?)`,
      );
      continue;
    }
    platforms[platform] = { signature, url: assetUrl(repo, tag, archive) };
    included.push(platform);
  }

  const manifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };
  return { manifest, included, missing, warnings };
}

/**
 * Clean release-notes text for the updater dialog: drop a leading HTML
 * comment (the SPDX header of docs/releases/*.md, invisible on GitHub
 * but shown verbatim by the app) and surrounding blank lines.
 */
export function cleanNotes(text) {
  return text.replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();
}

export function parseArgs(argv) {
  const args = {
    releaseDir: "dist-release",
    version: null,
    tag: null,
    notesFile: null,
    out: null,
    repo: DEFAULT_REPO,
    pubDate: null,
    root: process.cwd(),
  };
  const flags = {
    "--version": "version",
    "--tag": "tag",
    "--notes-file": "notesFile",
    "--out": "out",
    "--repo": "repo",
    "--pub-date": "pubDate",
    "--root": "root",
  };
  let positionalSeen = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg in flags) {
      i += 1;
      if (!argv[i]) throw new Error(`${arg} needs an argument`);
      args[flags[arg]] = argv[i];
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!positionalSeen) {
      args.releaseDir = arg;
      positionalSeen = true;
    } else {
      throw new Error(`unexpected extra argument: ${arg}`);
    }
  }
  return args;
}

function readPackageVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** List release assets with their signature contents (when present). */
export function readAssets(releaseDir) {
  const names = readdirSync(releaseDir).sort();
  const assets = [];
  for (const name of names) {
    if (name.toLowerCase().endsWith(".sig") || name === "latest.json") continue;
    const sigPath = join(releaseDir, `${name}.sig`);
    assets.push({
      name,
      signature: existsSync(sigPath) ? readFileSync(sigPath, "utf8") : null,
    });
  }
  return assets;
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`updater-manifest: ${error.message}`);
    console.error(
      "usage: node scripts/updater-manifest.mjs [releaseDir] [--version <X.Y.Z>] " +
        "[--tag <vX.Y.Z>] [--notes-file <file>] [--out <file>]",
    );
    return 1;
  }

  const version = args.version ?? readPackageVersion(args.root);
  if (!version) {
    console.error("updater-manifest: no --version given and package.json has no version");
    return 1;
  }
  const tag = args.tag ?? `v${version}`;

  let notes = "";
  if (args.notesFile) {
    if (!existsSync(args.notesFile)) {
      console.error(`updater-manifest: notes file not found: ${args.notesFile}`);
      return 1;
    }
    notes = cleanNotes(readFileSync(args.notesFile, "utf8"));
  }

  if (!existsSync(args.releaseDir)) {
    console.error(`updater-manifest: release directory not found: ${args.releaseDir}`);
    return 1;
  }

  const { manifest, included, warnings } = buildManifest({
    version,
    tag,
    notes,
    pubDate: args.pubDate ?? new Date().toISOString(),
    repo: args.repo,
    assets: readAssets(args.releaseDir),
  });

  for (const warning of warnings) {
    console.error(`updater-manifest: warning: ${warning}`);
  }
  if (included.length === 0) {
    console.error(
      "updater-manifest: no platform has both an updater archive and a signature; " +
        "refusing to write an empty latest.json",
    );
    return 1;
  }

  const out = args.out ?? join(args.releaseDir, "latest.json");
  writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(
    `updater-manifest: wrote ${out} for ${tag} ` +
      `(platforms: ${included.join(", ")})`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
