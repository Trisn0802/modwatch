import test from "node:test";
import assert from "node:assert/strict";

import {
  buildVersionPayload,
  changelogFromSnapshot,
  defaultVersionNumber,
  isValidVersionNumber,
  parseProjectInput,
  snapshotMods,
} from "../src/modrinth-publish.js";

test("parses a Modrinth project URL or a bare ID", () => {
  assert.deepEqual(parseProjectInput("https://modrinth.com/modpack/gugu-gaga"), { id: "gugu-gaga", slug: "gugu-gaga" });
  assert.deepEqual(parseProjectInput("AABBCCDD"), { id: "AABBCCDD", slug: null });
  assert.deepEqual(parseProjectInput(""), { id: null, slug: null });
});

test("rejects a version number with spaces or slashes", () => {
  assert.equal(isValidVersionNumber("1.4.0"), true);
  assert.equal(isValidVersionNumber("1.4.0-rc1+build"), true);
  assert.equal(isValidVersionNumber("1.4.0 test"), false);
  assert.equal(isValidVersionNumber("../1.4.0"), false);
});

test("suggests the pack version once, then adds a time suffix", () => {
  const now = new Date("2026-11-27T01:45:00");
  assert.equal(defaultVersionNumber({ pack_version: "1.4.0", modrinth_version_number: "" }, now), "1.4.0");
  assert.equal(
    defaultVersionNumber({ pack_version: "1.4.0", modrinth_version_number: "1.4.0" }, now),
    "1.4.0-0145"
  );
  assert.equal(
    defaultVersionNumber({ pack_version: "1.5.0", modrinth_version_number: "1.4.0-0145" }, now),
    "1.5.0"
  );
  assert.equal(defaultVersionNumber({ pack_version: "" }, now), "2026.11.27-0145");
});

test("builds a modpack version payload for the Modrinth API", () => {
  const payload = buildVersionPayload(
    { name: "Gugu Gaga", pack_name: "Gugu Gaga", mc_version: "1.20.1", loader: "forge" },
    { projectId: "abc123", versionNumber: "1.4.0", changelog: "Updated JEI" }
  );
  assert.equal(payload.project_id, "abc123");
  assert.equal(payload.version_number, "1.4.0");
  assert.deepEqual(payload.game_versions, ["1.20.1"]);
  assert.deepEqual(payload.loaders, ["forge"]);
  assert.deepEqual(payload.dependencies, []);
  assert.deepEqual(payload.file_parts, ["file"]);
  assert.equal(payload.primary_file, "file");
  assert.equal(payload.status, "listed");
});

test("writes a changelog from the last published snapshot", () => {
  const mods = [
    { id: 1, name: "JEI", installed_version: "15.2.0", file_sha1: "b", disabled: false },
    { id: 2, name: "Create", installed_version: "6.0.8", file_sha1: "c", disabled: false },
    { id: 3, name: "Sodium", installed_version: "0.6.0", file_sha1: "d", disabled: false },
  ];
  const snapshot = [
    { id: 1, name: "JEI", version: "15.1.0", sha1: "a", disabled: false },
    { id: 2, name: "Create", version: "6.0.8", sha1: "c", disabled: false },
    { id: 4, name: "Old Mod", version: "1.0", sha1: "e", disabled: false },
  ];
  const log = changelogFromSnapshot(snapshot, mods);
  assert.match(log, /Updated JEI 15\.1\.0 -> 15\.2\.0/);
  assert.match(log, /Added Sodium 0\.6\.0/);
  assert.match(log, /Removed Old Mod/);
  assert.doesNotMatch(log, /Updated Create/);
});

test("snapshots only the fields needed to detect the next change", () => {
  const rows = snapshotMods([
    {
      id: 1, name: "JEI", installed_version: "15.2.0", file_name: "jei.jar",
      file_sha1: "abc", source: "modrinth", disabled: false,
    },
  ]);
  assert.deepEqual(rows, [{
    id: 1, name: "JEI", version: "15.2.0", file_name: "jei.jar",
    sha1: "abc", source: "modrinth", disabled: false,
  }]);
});
