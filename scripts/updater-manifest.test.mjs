// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assetUrl, buildManifest, cleanNotes, pickArchive } from "./updater-manifest.mjs";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "updater-manifest.mjs");

const fullAssetSet = [
  { name: "Kinetika_0.9.0_aarch64.app.tar.gz", signature: "sig-mac-arm\n" },
  { name: "Kinetika_0.9.0_x86_64.app.tar.gz", signature: "sig-mac-intel\n" },
  { name: "Kinetika_0.9.0_aarch64.dmg", signature: null },
  { name: "kinetika_0.9.0_amd64.AppImage", signature: "sig-linux\n" },
  { name: "kinetika_0.9.0_amd64.deb", signature: null },
  { name: "Kinetika_0.9.0_x64-setup.exe", signature: "sig-windows\n" },
  { name: "Kinetika_0.9.0_x64_en-US.msi", signature: "sig-msi\n" },
];

test("pickArchive maps each platform to its updater archive", () => {
  const names = fullAssetSet.map((asset) => asset.name);
  assert.equal(pickArchive("darwin-aarch64", names), "Kinetika_0.9.0_aarch64.app.tar.gz");
  assert.equal(pickArchive("darwin-x86_64", names), "Kinetika_0.9.0_x86_64.app.tar.gz");
  assert.equal(pickArchive("linux-x86_64", names), "kinetika_0.9.0_amd64.AppImage");
  // NSIS installer wins over the MSI for the Windows updater.
  assert.equal(pickArchive("windows-x86_64", names), "Kinetika_0.9.0_x64-setup.exe");
  assert.equal(pickArchive("darwin-aarch64", ["Kinetika_0.9.0_x86_64.app.tar.gz"]), null);
});

test("pickArchive accepts the zip/tar.gz updater forms as fallbacks", () => {
  assert.equal(
    pickArchive("windows-x86_64", ["Kinetika_0.9.0_x86_64-setup.nsis.zip"]),
    "Kinetika_0.9.0_x86_64-setup.nsis.zip",
  );
  assert.equal(
    pickArchive("linux-x86_64", ["Kinetika_0.9.0_x86_64.AppImage.tar.gz"]),
    "Kinetika_0.9.0_x86_64.AppImage.tar.gz",
  );
});

test("cleanNotes strips the SPDX HTML comment from release notes", () => {
  const notes = "<!--\nSPDX-License-Identifier: CC-BY-4.0\n-->\n\n# Kinetika 0.9.0\n\nBody.\n";
  assert.equal(cleanNotes(notes), "# Kinetika 0.9.0\n\nBody.");
  assert.equal(cleanNotes("Plain notes.\n"), "Plain notes.");
});

test("assetUrl builds the GitHub release download URL", () => {
  assert.equal(
    assetUrl("napo/kinetika", "v0.9.0", "Kinetika_0.9.0_aarch64.app.tar.gz"),
    "https://github.com/napo/kinetika/releases/download/v0.9.0/Kinetika_0.9.0_aarch64.app.tar.gz",
  );
});

test("buildManifest produces the Tauri updater format for all platforms", () => {
  const { manifest, included, missing, warnings } = buildManifest({
    version: "0.9.0",
    tag: "v0.9.0",
    notes: "First packaged release.",
    pubDate: "2026-12-18T12:00:00.000Z",
    assets: fullAssetSet,
  });
  assert.deepEqual(included, ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"]);
  assert.deepEqual(missing, []);
  assert.deepEqual(warnings, []);
  assert.equal(manifest.version, "0.9.0");
  assert.equal(manifest.notes, "First packaged release.");
  assert.equal(manifest.pub_date, "2026-12-18T12:00:00.000Z");
  assert.deepEqual(manifest.platforms["darwin-aarch64"], {
    signature: "sig-mac-arm",
    url: "https://github.com/napo/kinetika/releases/download/v0.9.0/Kinetika_0.9.0_aarch64.app.tar.gz",
  });
  assert.equal(manifest.platforms["windows-x86_64"].signature, "sig-windows");
});

test("buildManifest omits platforms without archive or signature, with warnings", () => {
  const { manifest, included, missing, warnings } = buildManifest({
    version: "0.9.0",
    tag: "v0.9.0",
    pubDate: "2026-12-18T12:00:00.000Z",
    assets: [
      { name: "Kinetika_0.9.0_aarch64.app.tar.gz", signature: "sig-mac-arm" },
      { name: "Kinetika_0.9.0_x64-setup.exe", signature: null },
    ],
  });
  assert.deepEqual(included, ["darwin-aarch64"]);
  assert.deepEqual(missing, ["darwin-x86_64", "linux-x86_64", "windows-x86_64"]);
  assert.equal(Object.keys(manifest.platforms).length, 1);
  assert.match(warnings.join("\n"), /windows-x86_64: .* has no \.sig signature/);
  assert.match(warnings.join("\n"), /linux-x86_64: no updater archive found/);
});

function makeReleaseDir(files) {
  const dir = mkdtempSync(join(tmpdir(), "kinetika-manifest-"));
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(dir, name), contents);
  }
  return dir;
}

test("CLI writes latest.json from a fake asset set", () => {
  const dir = makeReleaseDir({
    "Kinetika_0.9.0_aarch64.app.tar.gz": "archive",
    "Kinetika_0.9.0_aarch64.app.tar.gz.sig": "sig-mac-arm\n",
    "kinetika_0.9.0_amd64.AppImage": "appimage",
    "kinetika_0.9.0_amd64.AppImage.sig": "sig-linux\n",
    "Kinetika_0.9.0_x64-setup.exe": "installer",
    "Kinetika_0.9.0_x64-setup.exe.sig": "sig-windows\n",
  });
  const notesFile = join(dir, "notes.md");
  writeFileSync(notesFile, "Release notes here.\n");

  const result = spawnSync(
    "node",
    [scriptPath, dir, "--version", "0.9.0", "--tag", "v0.9.0", "--notes-file", notesFile],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /warning: darwin-x86_64/);

  const manifest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8"));
  assert.equal(manifest.version, "0.9.0");
  assert.equal(manifest.notes, "Release notes here.");
  assert.ok(!Number.isNaN(Date.parse(manifest.pub_date)));
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    "darwin-aarch64",
    "linux-x86_64",
    "windows-x86_64",
  ]);
  assert.equal(manifest.platforms["linux-x86_64"].signature, "sig-linux");
});

test("CLI refuses to write an empty manifest when nothing is signed", () => {
  const dir = makeReleaseDir({ "Kinetika_0.9.0_x64-setup.exe": "installer" });
  const result = spawnSync("node", [scriptPath, dir, "--version", "0.9.0"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to write an empty latest\.json/);
  assert.equal(existsSync(join(dir, "latest.json")), false);
});

test("CLI defaults the tag to v<version>", () => {
  const dir = makeReleaseDir({
    "Kinetika_0.9.0_x86_64.app.tar.gz": "archive",
    "Kinetika_0.9.0_x86_64.app.tar.gz.sig": "sig",
  });
  execFileSync("node", [scriptPath, dir, "--version", "0.9.0"], { encoding: "utf8" });
  const manifest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8"));
  assert.match(manifest.platforms["darwin-x86_64"].url, /\/download\/v0\.9\.0\//);
});
