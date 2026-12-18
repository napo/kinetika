// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  classify,
  detectArch,
  findBundleDirs,
  outputName,
  planCollection,
  versionFromName,
} from "./collect-desktop.mjs";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "collect-desktop.mjs");

test("classify recognizes installers, updater archives and signatures", () => {
  assert.deepEqual(classify("Kinetika_0.9.0_x64-setup.exe"), {
    kind: "installer",
    signedKind: null,
    platform: "windows-x86_64",
    arch: "x86_64",
    signature: false,
  });
  assert.equal(classify("Kinetika_0.9.0_x64_en-US.msi").kind, "installer");
  assert.equal(classify("Kinetika_0.9.0_aarch64.dmg").platform, "darwin-aarch64");
  assert.equal(classify("kinetika_0.9.0_amd64.deb").platform, "linux-x86_64");
  assert.equal(classify("Kinetika-0.9.0-1.x86_64.rpm").kind, "installer");
  assert.equal(classify("kinetika_0.9.0_amd64.AppImage").kind, "installer");

  const appArchive = classify("Kinetika.app.tar.gz");
  assert.equal(appArchive.kind, "updater");
  assert.equal(appArchive.platform, null); // Tauri's name carries no arch

  const sig = classify("Kinetika.app.tar.gz.sig");
  assert.equal(sig.kind, "signature");
  assert.equal(sig.signedKind, "updater");
  assert.equal(sig.signature, true);

  assert.equal(classify("Kinetika_0.9.0_x64-setup.nsis.zip").kind, "updater");
  assert.equal(classify("notes.txt").kind, "unknown");
});

test("detectArch normalizes architecture tokens", () => {
  assert.equal(detectArch("aarch64-apple-darwin"), "aarch64");
  assert.equal(detectArch("arm64"), "aarch64");
  assert.equal(detectArch("x86_64-pc-windows-msvc"), "x86_64");
  assert.equal(detectArch("amd64"), "x86_64");
  assert.equal(detectArch("Kinetika.app.tar.gz"), null);
});

test("versionFromName extracts the embedded version", () => {
  assert.equal(versionFromName("Kinetika_0.9.0_x64-setup.exe"), "0.9.0");
  assert.equal(versionFromName("Kinetika.app.tar.gz"), null);
});

test("outputName renames updater archives unambiguously per platform", () => {
  // Architecture from the target-triple path.
  assert.equal(
    outputName("Kinetika.app.tar.gz", {
      version: "0.9.0",
      sourcePath: "target/aarch64-apple-darwin/release/bundle/macos/Kinetika.app.tar.gz",
    }),
    "Kinetika_0.9.0_aarch64.app.tar.gz",
  );
  // Architecture from the --platform hint, signature follows its archive.
  assert.equal(
    outputName("Kinetika.app.tar.gz.sig", { version: "0.9.0", platform: "darwin-x86_64" }),
    "Kinetika_0.9.0_x86_64.app.tar.gz.sig",
  );
  assert.equal(
    outputName("kinetika_0.9.0_amd64.AppImage.tar.gz", {}),
    "Kinetika_0.9.0_x86_64.AppImage.tar.gz",
  );
  // Installers keep their original names.
  assert.equal(outputName("Kinetika_0.9.0_aarch64.dmg", { version: "0.9.0" }), "Kinetika_0.9.0_aarch64.dmg");
  assert.equal(
    outputName("Kinetika_0.9.0_x64-setup.exe.sig", { version: "0.9.0" }),
    "Kinetika_0.9.0_x64-setup.exe.sig",
  );
});

test("planCollection skips unknowns and duplicates deterministically", () => {
  const { entries, skipped } = planCollection(
    [
      "target/release/bundle/deb/kinetika_0.9.0_amd64.deb",
      "target/x86_64-unknown-linux-gnu/release/bundle/deb/kinetika_0.9.0_amd64.deb",
      "target/release/bundle/deb/README.txt",
      "target/release/bundle/appimage/kinetika_0.9.0_amd64.AppImage",
      "target/release/bundle/appimage/kinetika_0.9.0_amd64.AppImage.sig",
    ],
    { version: "0.9.0", platform: "linux-x86_64" },
  );
  assert.deepEqual(
    entries.map((entry) => entry.name),
    [
      "kinetika_0.9.0_amd64.AppImage",
      "kinetika_0.9.0_amd64.AppImage.sig",
      "kinetika_0.9.0_amd64.deb",
    ],
  );
  assert.equal(skipped.length, 2);
  assert.match(skipped.map((skip) => skip.reason).join("\n"), /duplicate output name/);
});

test("findBundleDirs finds native and per-target bundle dirs, ignores debug", () => {
  const root = mkdtempSync(join(tmpdir(), "kinetika-collect-"));
  const target = join(root, "src-tauri", "target");
  for (const dir of [
    join(target, "release", "bundle"),
    join(target, "aarch64-apple-darwin", "release", "bundle"),
    join(target, "debug", "bundle"),
    join(target, "x86_64-apple-darwin", "debug", "bundle"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  assert.deepEqual(findBundleDirs(target), [
    join(target, "aarch64-apple-darwin", "release", "bundle"),
    join(target, "release", "bundle"),
  ]);
});

test("CLI collects a fake bundle tree into a flat directory", () => {
  const root = mkdtempSync(join(tmpdir(), "kinetika-collect-cli-"));
  const bundle = join(root, "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle");
  mkdirSync(join(bundle, "dmg"), { recursive: true });
  mkdirSync(join(bundle, "macos"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
  writeFileSync(join(bundle, "dmg", "Kinetika_0.9.0_aarch64.dmg"), "dmg");
  writeFileSync(join(bundle, "macos", "Kinetika.app.tar.gz"), "archive");
  writeFileSync(join(bundle, "macos", "Kinetika.app.tar.gz.sig"), "signature");

  const outDir = join(root, "dist-release");
  const output = execFileSync(
    "node",
    [scriptPath, outDir, "--root", root, "--platform", "darwin-aarch64"],
    { encoding: "utf8" },
  );
  assert.match(output, /collect-desktop: 3 file\(s\)/);
  assert.deepEqual(readdirSync(outDir).sort(), [
    "Kinetika_0.9.0_aarch64.app.tar.gz",
    "Kinetika_0.9.0_aarch64.app.tar.gz.sig",
    "Kinetika_0.9.0_aarch64.dmg",
  ]);
  assert.equal(existsSync(join(outDir, "Kinetika_0.9.0_aarch64.app.tar.gz.sig")), true);
});
