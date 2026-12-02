import test from "node:test";
import assert from "node:assert/strict";

import { backupsToPrune, inPlaceBackupsToPrune } from "../src/sync/backups.js";

test("keeps the newest backup folders and prunes the rest", () => {
  assert.deepEqual(backupsToPrune(["1", "2", "10", "3"], 2), ["2", "1"]);
  assert.deepEqual(backupsToPrune(["1", "2", "10", "3"], 1), ["3", "2", "1"]);
  assert.deepEqual(backupsToPrune(["1", "2", "10", "3"], 5), []);
});

test("ignores entries that are not job folders", () => {
  assert.deepEqual(backupsToPrune(["manual", "7", ".DS_Store", "12"], 1), ["7"]);
});

test("never prunes below one folder", () => {
  assert.deepEqual(backupsToPrune(["4", "5"], 0), ["4"]);
});

test("keeps the newest in-place backup jobs", () => {
  const names = [
    "a.jar.modwatch-bak-1",
    "b.jar.modwatch-bak-1",
    "c.jar.modwatch-bak-10",
    "d.jar.modwatch-bak-2",
    "keep.jar",
  ];
  assert.deepEqual(inPlaceBackupsToPrune(names, 2), ["a.jar.modwatch-bak-1", "b.jar.modwatch-bak-1"]);
  assert.deepEqual(inPlaceBackupsToPrune(names, 1).sort(), ["a.jar.modwatch-bak-1", "b.jar.modwatch-bak-1", "d.jar.modwatch-bak-2"].sort());
  assert.deepEqual(inPlaceBackupsToPrune(names, 5), []);
});
