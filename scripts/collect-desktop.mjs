// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Collect Tauri bundle outputs into one flat directory for upload as a
// GitHub Actions artifact / GitHub Release asset set.
//
// Usage:
//   node scripts/collect-desktop.mjs [outputDir]
//        [--root <dir>] [--platform <tauri-platform>] [--version <X.Y.Z>]
//
// It scans <root>/src-tauri/target/**/release/bundle (which covers both
// target/release/bundle and target/<triple>/release/bundle) and copies
// installers (exe/msi/dmg/deb/rpm/AppImage), updater archives
// (.app.tar.gz, .AppImage.tar.gz, .nsis.zip, .msi.zip) and their .sig
// signature files.
//
// Updater archives are renamed to an unambiguous per-platform name so the
// release job can build latest.json without guessing which macOS archive
// is Apple Silicon and which is Intel (Tauri's own .app.tar.gz name does
// not carry the architecture):
//
//   Kinetika_<version>_aarch64.app.tar.gz   (+ .sig)
//   Kinetika_<version>_x86_64.app.tar.gz    (+ .sig)
//   Kinetika_<version>_x86_64.AppImage.tar.gz / _x64-setup.nsis.zip ...
//
// The architecture comes from the file name or the target-triple path
// when present, otherwise from --platform (the workflow passes it per
// matrix job). Installers keep their original names, which already carry
// version and architecture. Duplicates (same output name) are skipped
// deterministically: source paths are sorted and the first one wins.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const ARCH_ALIASES = [
  [/aarch64|arm64/i, "aarch64"],
  [/x86_64|amd64|x64/i, "x86_64"],
  [/i686|i386|x86(?!_64)/i, "x86"],
];

/** Architecture token found in a file name or path, normalized, or null. */
export function detectArch(text) {
  if (!text) return null;
  for (const [pattern, arch] of ARCH_ALIASES) {
    if (pattern.test(text)) return arch;
  }
  return null;
}

/** Architecture implied by a Tauri updater platform key, or null. */
export function archForPlatform(platform) {
  if (!platform) return null;
  if (/aarch64|arm64/.test(platform)) return "aarch64";
  if (/x86_64/.test(platform)) return "x86_64";
  if (/i686/.test(platform)) return "x86";
  return null;
}

/**
 * Classify a bundle file name.
 * Returns { kind, platform, arch, signature } where kind is one of
 * "installer" | "updater" | "signature" | "unknown", platform is the
 * Tauri updater platform key when it can be derived from the name alone
 * (otherwise null), and signature is true for .sig files (kind then
 * describes the signed file via `signedKind`).
 */
export function classify(filename) {
  const name = basename(filename);
  const lower = name.toLowerCase();
  const signature = lower.endsWith(".sig");
  const base = signature ? name.slice(0, -".sig".length) : name;
  const baseLower = base.toLowerCase();
  const arch = detectArch(base);

  let kind = "unknown";
  let os = null;
  if (baseLower.endsWith(".app.tar.gz") || baseLower.endsWith(".dmg")) {
    os = "darwin";
    kind = baseLower.endsWith(".dmg") ? "installer" : "updater";
  } else if (
    baseLower.endsWith(".appimage") ||
    baseLower.endsWith(".appimage.tar.gz") ||
    baseLower.endsWith(".deb") ||
    baseLower.endsWith(".rpm")
  ) {
    os = "linux";
    kind = baseLower.endsWith(".appimage.tar.gz") ? "updater" : "installer";
  } else if (
    baseLower.endsWith(".exe") ||
    baseLower.endsWith(".msi") ||
    baseLower.endsWith(".nsis.zip") ||
    baseLower.endsWith(".msi.zip")
  ) {
    os = "windows";
    kind = baseLower.endsWith(".zip") ? "updater" : "installer";
  }

  const platform = os && arch ? `${os}-${arch}` : null;
  return {
    kind: signature ? "signature" : kind,
    signedKind: signature ? kind : null,
    platform,
    arch,
    signature,
  };
}

/** Version embedded in a bundle file name ("Kinetika_0.9.0_x64..."), or null. */
export function versionFromName(filename) {
  const match = basename(filename).match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return match ? match[1] : null;
}

/**
 * Output file name for a collected bundle file. Updater archives (and
 * their signatures) get the unambiguous Kinetika_<version>_<arch> name;
 * everything else keeps its original name. `hint` may carry
 * { platform, version, sourcePath } to resolve architecture/version.
 */
export function outputName(filename, hint = {}) {
  const name = basename(filename);
  const info = classify(name);
  const signedKind = info.signature ? info.signedKind : info.kind;
  if (signedKind !== "updater") return name;

  const base = info.signature ? name.slice(0, -".sig".length) : name;
  const lower = base.toLowerCase();
  const arch =
    info.arch ??
    detectArch(hint.sourcePath ?? "") ??
    archForPlatform(hint.platform) ??
    "unknown";
  const version = hint.version ?? versionFromName(base) ?? "0.0.0";

  let renamed;
  if (lower.endsWith(".app.tar.gz")) {
    renamed = `Kinetika_${version}_${arch}.app.tar.gz`;
  } else if (lower.endsWith(".appimage.tar.gz")) {
    renamed = `Kinetika_${version}_${arch}.AppImage.tar.gz`;
  } else if (lower.endsWith(".nsis.zip")) {
    renamed = `Kinetika_${version}_${arch}-setup.nsis.zip`;
  } else if (lower.endsWith(".msi.zip")) {
    renamed = `Kinetika_${version}_${arch}.msi.zip`;
  } else {
    renamed = base;
  }
  return info.signature ? `${renamed}.sig` : renamed;
}

/**
 * Plan a collection without touching the file system: given source paths
 * (relative or absolute), decide output names, skipping unknown files
 * and duplicates deterministically (sorted source order, first wins).
 * Returns { entries: [{source, name, kind, platform}], skipped: [...] }.
 */
export function planCollection(sourcePaths, hint = {}) {
  const entries = [];
  const skipped = [];
  const taken = new Set();
  for (const source of [...sourcePaths].sort()) {
    const info = classify(source);
    if (info.kind === "unknown" || (info.signature && info.signedKind === "unknown")) {
      skipped.push({ source, reason: "not a bundle installer/updater/signature file" });
      continue;
    }
    const name = outputName(source, { ...hint, sourcePath: source });
    if (taken.has(name)) {
      skipped.push({ source, reason: `duplicate output name ${name}` });
      continue;
    }
    taken.add(name);
    entries.push({ source, name, kind: info.kind, platform: info.platform });
  }
  return { entries, skipped };
}

/** Recursively list files under dir (empty array when dir is missing). */
export function listFiles(dir) {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/**
 * Bundle directories under src-tauri/target: target/release/bundle and
 * target/<triple>/release/bundle. Debug bundles are deliberately ignored.
 */
export function findBundleDirs(targetDir) {
  if (!existsSync(targetDir)) return [];
  const dirs = [];
  const direct = join(targetDir, "release", "bundle");
  if (existsSync(direct)) dirs.push(direct);
  for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "release" || entry.name === "debug") {
      continue;
    }
    const nested = join(targetDir, entry.name, "release", "bundle");
    if (existsSync(nested)) dirs.push(nested);
  }
  return dirs.sort();
}

export function parseArgs(argv) {
  const args = { outputDir: "dist-release", root: process.cwd(), platform: null, version: null };
  let positionalSeen = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" || arg === "--platform" || arg === "--version") {
      i += 1;
      if (!argv[i]) throw new Error(`${arg} needs an argument`);
      args[arg.slice(2)] = argv[i];
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!positionalSeen) {
      args.outputDir = arg;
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

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`collect-desktop: ${error.message}`);
    console.error(
      "usage: node scripts/collect-desktop.mjs [outputDir] " +
        "[--root <dir>] [--platform <tauri-platform>] [--version <X.Y.Z>]",
    );
    return 1;
  }

  const targetDir = join(args.root, "src-tauri", "target");
  const bundleDirs = findBundleDirs(targetDir);
  if (bundleDirs.length === 0) {
    console.error(
      `collect-desktop: no bundle directory under ${targetDir} ` +
        `(expected target/release/bundle or target/<triple>/release/bundle); ` +
        `run a Tauri build first`,
    );
    return 1;
  }

  const sources = bundleDirs.flatMap((dir) => listFiles(dir));
  const version = args.version ?? readPackageVersion(args.root);
  const { entries, skipped } = planCollection(sources, {
    platform: args.platform,
    version,
  });

  if (entries.length === 0) {
    console.error(
      `collect-desktop: no installers/updater archives found in ${bundleDirs.join(", ")}`,
    );
    return 1;
  }

  mkdirSync(args.outputDir, { recursive: true });
  for (const entry of entries) {
    copyFileSync(entry.source, join(args.outputDir, entry.name));
    const from = relative(args.root, entry.source).split(sep).join("/");
    console.log(`${entry.name}  <-  ${from}`);
  }
  for (const skip of skipped) {
    const from = relative(args.root, skip.source).split(sep).join("/");
    console.log(`skipped ${from} (${skip.reason})`);
  }
  console.log(`collect-desktop: ${entries.length} file(s) in ${args.outputDir}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
