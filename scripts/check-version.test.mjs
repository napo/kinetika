// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isVersion, parseCargoVersion, validateVersions } from "./check-version.mjs";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "check-version.mjs");

const agreeing = {
  "package.json": "0.9.0",
  "src-tauri/tauri.conf.json": "0.9.0",
  "src-tauri/Cargo.toml": "0.9.0",
};

test("isVersion accepts X.Y.Z and prereleases, rejects junk", () => {
  assert.equal(isVersion("0.9.0"), true);
  assert.equal(isVersion("1.0.0-rc.1"), true);
  assert.equal(isVersion("v0.9.0"), false);
  assert.equal(isVersion("0.9"), false);
  assert.equal(isVersion(""), false);
  assert.equal(isVersion(null), false);
});

test("parseCargoVersion reads [package] and ignores dependencies", () => {
  const toml = [
    "[package]",
    'name = "kinetika"',
    'version = "0.9.0"',
    "",
    "[dependencies]",
    'tauri = { version = "=2.11.6" }',
    'serde = "1"',
  ].join("\n");
  assert.equal(parseCargoVersion(toml), "0.9.0");
  assert.equal(parseCargoVersion('[dependencies]\nserde = "1"\n'), null);
});

test("validateVersions passes when all three agree and the tag matches", () => {
  const result = validateVersions(agreeing, "v0.9.0");
  assert.equal(result.ok, true);
  assert.equal(result.version, "0.9.0");
  assert.deepEqual(result.errors, []);
});

test("validateVersions passes without a tag", () => {
  assert.equal(validateVersions(agreeing, null).ok, true);
  assert.equal(validateVersions(agreeing, "").ok, true);
});

test("validateVersions fails when the files disagree", () => {
  const result = validateVersions({ ...agreeing, "src-tauri/Cargo.toml": "0.8.0" }, null);
  assert.equal(result.ok, false);
  assert.equal(result.version, null);
  assert.match(result.errors.join("\n"), /version mismatch/);
  assert.match(result.errors.join("\n"), /Cargo\.toml=0\.8\.0/);
});

test("validateVersions fails when the tag does not match the version", () => {
  const result = validateVersions(agreeing, "v0.9.1");
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /tag "v0\.9\.1" does not match version 0\.9\.0/);
});

test("validateVersions fails on a malformed tag or missing version", () => {
  assert.equal(validateVersions(agreeing, "0.9.0").ok, false);
  const missing = validateVersions({ ...agreeing, "package.json": null }, null);
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join("\n"), /package\.json: no version found/);
});

function makeProject(versions) {
  const root = mkdtempSync(join(tmpdir(), "kinetika-check-version-"));
  mkdirSync(join(root, "src-tauri"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: versions.package }));
  writeFileSync(
    join(root, "src-tauri", "tauri.conf.json"),
    JSON.stringify({ version: versions.tauri }),
  );
  writeFileSync(
    join(root, "src-tauri", "Cargo.toml"),
    `[package]\nname = "kinetika"\nversion = "${versions.cargo}"\n`,
  );
  return root;
}

test("CLI exits 0 for a matching tag", () => {
  const root = makeProject({ package: "0.9.0", tauri: "0.9.0", cargo: "0.9.0" });
  const output = execFileSync("node", [scriptPath, "v0.9.0", "--root", root], {
    encoding: "utf8",
  });
  assert.match(output, /check-version: OK/);
});

test("CLI exits 1 for a mismatched tag", () => {
  const root = makeProject({ package: "0.9.0", tauri: "0.9.0", cargo: "0.9.0" });
  const result = spawnSync("node", [scriptPath, "v1.0.0", "--root", root], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match/);
});

test("CLI exits 1 when the version files disagree", () => {
  const root = makeProject({ package: "0.9.0", tauri: "0.9.0", cargo: "0.8.1" });
  const result = spawnSync("node", [scriptPath, "--root", root], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /version mismatch/);
});
