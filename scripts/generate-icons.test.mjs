// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  converterPlan,
  DEFAULT_ICONS,
  iconsComplete,
  pngSize,
  requiredIcons,
} from "./generate-icons.mjs";

test("requiredIcons reads tauri.conf.json and falls back to defaults", () => {
  assert.deepEqual(requiredIcons({ bundle: { icon: ["icons/icon.png"] } }), ["icons/icon.png"]);
  assert.deepEqual(requiredIcons({ bundle: {} }), DEFAULT_ICONS);
  assert.deepEqual(requiredIcons(null), DEFAULT_ICONS);
});

test("pngSize parses the IHDR dimensions", () => {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(1024, 16);
  buffer.writeUInt32BE(1024, 20);
  assert.deepEqual(pngSize(buffer), { width: 1024, height: 1024 });
  assert.equal(pngSize(Buffer.from("not a png at all, really")), null);
  assert.equal(pngSize(Buffer.alloc(4)), null);
});

test("iconsComplete requires every icon to exist and be non-empty", () => {
  const root = mkdtempSync(join(tmpdir(), "kinetika-icons-"));
  mkdirSync(join(root, "src-tauri", "icons"), { recursive: true });
  writeFileSync(join(root, "src-tauri", "icons", "icon.png"), "png");
  assert.equal(iconsComplete(root, ["icons/icon.png"]), true);
  assert.equal(iconsComplete(root, ["icons/icon.png", "icons/icon.ico"]), false);
  writeFileSync(join(root, "src-tauri", "icons", "icon.ico"), "");
  assert.equal(iconsComplete(root, ["icons/icon.png", "icons/icon.ico"]), false);
});

test("converterPlan tries ffmpeg first and adds sips only on macOS", () => {
  const linuxLabels = converterPlan("linux").map(([label]) => label);
  assert.equal(linuxLabels[0], "ffmpeg");
  assert.equal(linuxLabels.includes("sips"), false);
  const macLabels = converterPlan("darwin").map(([label]) => label);
  assert.equal(macLabels.includes("sips"), true);
  // Argument builders produce input/output in the right places.
  const [, , ffmpegArgs] = converterPlan("linux")[0];
  assert.deepEqual(ffmpegArgs("in.webp", "out.png"), ["-y", "-i", "in.webp", "out.png"]);
});
