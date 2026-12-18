// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Make sure the Tauri bundle icons exist before a build.
//
// Usage:
//   node scripts/generate-icons.mjs [--root <dir>]
//
// Background: the icon binaries are not (yet) committed to the
// repository, so CI has to regenerate them. The logo source that is in
// the repository is assets/logo.webp.b64 (base64 of a 1600x1600 WebP);
// Node has no built-in WebP decoder, so converting it needs an external
// tool. This script tries, in order:
//
//   1. All icons listed in src-tauri/tauri.conf.json already exist
//      -> nothing to do (the normal case once the maintainer commits
//         src-tauri/icons/ once; see docs/builds.md).
//   2. assets/logo.png exists -> use it as the source image.
//   3. Decode assets/logo.webp.b64 to WebP and convert to PNG with the
//      first available converter: ffmpeg, Python 3 + Pillow (only when
//      its WebP support is present), macOS sips, or ImageMagick
//      (magick/convert).
//   4. Fall back to the existing src-tauri/icons/icon.png, if any.
//
// The source PNG is then handed to `npx tauri icon`, which generates
// the full RGBA PNG set (32/128/256/512/1024) plus icon.ico and
// icon.icns into src-tauri/icons/. Committing assets/logo.png (or the
// generated icons) once makes step 3 unnecessary everywhere.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_ICONS = [
  "icons/32x32.png",
  "icons/128x128.png",
  "icons/128x128@2x.png",
  "icons/icon.png",
  "icons/icon.icns",
  "icons/icon.ico",
];

/** Icon paths (relative to src-tauri/) declared in tauri.conf.json. */
export function requiredIcons(tauriConf) {
  const icons = tauriConf?.bundle?.icon;
  if (Array.isArray(icons) && icons.length > 0) return icons;
  return [...DEFAULT_ICONS];
}

/** Width/height from a PNG buffer's IHDR chunk, or null. */
export function pngSize(buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buffer || buffer.length < 24) return null;
  for (let i = 0; i < signature.length; i += 1) {
    if (buffer[i] !== signature[i]) return null;
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** True when every required icon exists and is non-empty under src-tauri/. */
export function iconsComplete(root, icons) {
  return icons.every((icon) => {
    const path = join(root, "src-tauri", icon);
    return existsSync(path) && statSync(path).size > 0;
  });
}

function commandAvailable(command, versionArgs = ["--version"]) {
  const result = spawnSync(command, versionArgs, { stdio: "ignore" });
  return !result.error && result.status === 0;
}

/**
 * Converter attempts for WebP -> PNG, in preference order. Each entry
 * is [label, command, argsFor(input, output)]. Pure, for testing.
 */
export function converterPlan(platform = process.platform) {
  const plan = [
    ["ffmpeg", "ffmpeg", (input, output) => ["-y", "-i", input, output]],
    [
      "python3 + Pillow",
      "python3",
      (input, output) => [
        "-c",
        "import sys; from PIL import Image; " +
          "Image.open(sys.argv[1]).convert('RGBA').save(sys.argv[2])",
        input,
        output,
      ],
    ],
  ];
  if (platform === "darwin") {
    plan.push(["sips", "sips", (input, output) => ["-s", "format", "png", input, "--out", output]]);
  }
  plan.push(["ImageMagick (magick)", "magick", (input, output) => [input, output]]);
  plan.push(["ImageMagick (convert)", "convert", (input, output) => [input, output]]);
  return plan;
}

/** Convert a WebP file to PNG with the first converter that succeeds. */
export function convertWebpToPng(input, output, log = console.log) {
  const failures = [];
  for (const [label, command, argsFor] of converterPlan()) {
    if (!commandAvailable(command, command === "python3" ? ["--version"] : ["-version"])) {
      // ffmpeg/ImageMagick print version for -version/--version alike;
      // a missing binary is the only case we need to distinguish here,
      // so fall through and let the real attempt report it.
      if (!commandAvailable(command)) {
        failures.push(`${label}: not installed`);
        continue;
      }
    }
    const result = spawnSync(command, argsFor(input, output), { encoding: "utf8" });
    if (!result.error && result.status === 0 && existsSync(output) && statSync(output).size > 0) {
      log(`generate-icons: converted logo with ${label}`);
      return label;
    }
    const detail = (result.stderr || result.error?.message || `exit ${result.status}`)
      .trim()
      .split("\n")
      .at(-1);
    failures.push(`${label}: ${detail}`);
  }
  throw new Error(
    `could not convert ${input} to PNG with any available tool:\n  - ${failures.join("\n  - ")}\n` +
      `Install ffmpeg, or commit assets/logo.png (or the generated src-tauri/icons/) ` +
      `so no conversion is needed; see docs/builds.md.`,
  );
}

export function parseArgs(argv) {
  const args = { root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root") {
      i += 1;
      if (!argv[i]) throw new Error("--root needs a directory argument");
      args.root = argv[i];
    } else {
      throw new Error(`unknown argument: ${argv[i]}`);
    }
  }
  return args;
}

function readTauriConf(root) {
  try {
    return JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Resolve a source PNG for `tauri icon`, generating one if needed. */
export function resolveSourcePng(root, log = console.log) {
  const logoPng = join(root, "assets", "logo.png");
  if (existsSync(logoPng)) {
    log("generate-icons: using assets/logo.png as icon source");
    return logoPng;
  }

  const logoB64 = join(root, "assets", "logo.webp.b64");
  if (existsSync(logoB64)) {
    const workDir = join(tmpdir(), `kinetika-icons-${process.pid}`);
    mkdirSync(workDir, { recursive: true });
    const webpPath = join(workDir, "logo.webp");
    const pngPath = join(workDir, "logo.png");
    const encoded = readFileSync(logoB64, "utf8").replace(/\s+/g, "");
    writeFileSync(webpPath, Buffer.from(encoded, "base64"));
    log("generate-icons: decoded assets/logo.webp.b64, converting WebP to PNG");
    convertWebpToPng(webpPath, pngPath, log);
    return pngPath;
  }

  const existingIcon = join(root, "src-tauri", "icons", "icon.png");
  if (existsSync(existingIcon)) {
    log("generate-icons: falling back to existing src-tauri/icons/icon.png as icon source");
    return existingIcon;
  }

  throw new Error(
    "no icon source found: expected assets/logo.png, assets/logo.webp.b64 " +
      "or src-tauri/icons/icon.png",
  );
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`generate-icons: ${error.message}`);
    console.error("usage: node scripts/generate-icons.mjs [--root <dir>]");
    return 1;
  }

  const icons = requiredIcons(readTauriConf(args.root));
  if (iconsComplete(args.root, icons)) {
    console.log(`generate-icons: all ${icons.length} bundle icons already present, skipping`);
    return 0;
  }

  try {
    const sourcePng = resolveSourcePng(args.root);
    const size = pngSize(readFileSync(sourcePng));
    if (size && size.width !== size.height) {
      console.error(
        `generate-icons: warning: source image is ${size.width}x${size.height}, ` +
          `Tauri icons should be square`,
      );
    }
    console.log(`generate-icons: running "npx tauri icon ${sourcePng}"`);
    // npx is npx.cmd on Windows; execFileSync with shell resolves it.
    execFileSync("npx", ["tauri", "icon", sourcePng], {
      cwd: args.root,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  } catch (error) {
    console.error(`generate-icons: ${error.message}`);
    return 1;
  }

  if (!iconsComplete(args.root, icons)) {
    console.error(
      `generate-icons: tauri icon ran but some icons are still missing: ` +
        icons.filter((icon) => !existsSync(join(args.root, "src-tauri", icon))).join(", "),
    );
    return 1;
  }
  console.log("generate-icons: bundle icons generated in src-tauri/icons/");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
