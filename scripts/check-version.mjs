// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Verify that the release version is identical in package.json,
// src-tauri/tauri.conf.json and src-tauri/Cargo.toml, and (when a tag is
// given) that the tag is exactly "v<version>".
//
// Usage:
//   node scripts/check-version.mjs [vX.Y.Z] [--root <dir>]
//
// Exit code 0 when everything agrees, 1 with a clear message otherwise.
// The release workflow runs this before building anything, so a tag that
// does not match the packaged version can never produce a release.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** True when `value` looks like a semantic version (without the "v"). */
export function isVersion(value) {
  return typeof value === "string" && VERSION_PATTERN.test(value);
}

/**
 * Extract the [package] version from Cargo.toml text. Dependency versions
 * elsewhere in the file are ignored. Returns null when not found.
 */
export function parseCargoVersion(tomlText) {
  let section = "";
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }
    if (section === "package") {
      const versionMatch = line.match(/^version\s*=\s*"([^"]+)"/);
      if (versionMatch) return versionMatch[1];
    }
  }
  return null;
}

/**
 * Pure validation. `versions` maps a human-readable source name to the
 * version found there (or null/undefined when missing). `tag` is optional.
 * Returns { ok, version, errors } where `version` is the agreed version
 * (null when the sources disagree or are invalid).
 */
export function validateVersions(versions, tag) {
  const errors = [];
  const entries = Object.entries(versions);

  for (const [source, version] of entries) {
    if (!version) {
      errors.push(`${source}: no version found`);
    } else if (!isVersion(version)) {
      errors.push(`${source}: "${version}" is not a valid version (expected X.Y.Z)`);
    }
  }

  const distinct = [...new Set(entries.map(([, version]) => version).filter(Boolean))];
  let version = null;
  if (distinct.length === 1 && isVersion(distinct[0])) {
    version = distinct[0];
  } else if (distinct.length > 1) {
    const detail = entries.map(([source, v]) => `${source}=${v ?? "(missing)"}`).join(", ");
    errors.push(`version mismatch: ${detail} — all three files must carry the same version`);
  }

  if (tag !== undefined && tag !== null && tag !== "") {
    if (!/^v/.test(tag) || !isVersion(tag.slice(1))) {
      errors.push(`tag "${tag}" is not of the form vX.Y.Z`);
    } else if (version !== null && tag !== `v${version}`) {
      errors.push(
        `tag "${tag}" does not match version ${version} (expected "v${version}"); ` +
          `bump the version in package.json, src-tauri/tauri.conf.json and ` +
          `src-tauri/Cargo.toml, or retag`,
      );
    }
  }

  return { ok: errors.length === 0, version, errors };
}

/** Read the three version sources under `root`. Throws on unreadable files. */
export function readVersions(root) {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const tauriConf = JSON.parse(
    readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"),
  );
  const cargoToml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
  return {
    "package.json": packageJson.version ?? null,
    "src-tauri/tauri.conf.json": tauriConf.version ?? null,
    "src-tauri/Cargo.toml": parseCargoVersion(cargoToml),
  };
}

export function parseArgs(argv) {
  let tag = null;
  let root = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      i += 1;
      if (!argv[i]) throw new Error("--root needs a directory argument");
      root = argv[i];
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (tag === null) {
      tag = arg;
    } else {
      throw new Error(`unexpected extra argument: ${arg}`);
    }
  }
  return { tag, root };
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`check-version: ${error.message}`);
    console.error("usage: node scripts/check-version.mjs [vX.Y.Z] [--root <dir>]");
    return 1;
  }

  let versions;
  try {
    versions = readVersions(args.root);
  } catch (error) {
    console.error(`check-version: cannot read version files under ${args.root}: ${error.message}`);
    return 1;
  }

  const { ok, version, errors } = validateVersions(versions, args.tag);
  if (!ok) {
    for (const error of errors) console.error(`check-version: ${error}`);
    return 1;
  }
  console.log(
    `check-version: OK — version ${version} in package.json, ` +
      `src-tauri/tauri.conf.json and src-tauri/Cargo.toml` +
      (args.tag ? `, tag ${args.tag} matches` : ""),
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
