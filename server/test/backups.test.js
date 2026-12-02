import test from "node:test";
import assert from "node:assert/strict";

import { backupsToPrune } from "../src/sync/backups.js";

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
