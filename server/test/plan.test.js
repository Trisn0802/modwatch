import test from "node:test";
import assert from "node:assert/strict";

import { buildPlan } from "../src/sync/plan.js";

const desired = [
  {
    id: 1, name: "God Wand", file_name: "godwand-forge-1.20.1-1.5.1.jar",
    file_sha1: "current", project_id: "1760928", installed_version: "1.5.1",
    disabled: false, available: true,
  },
  {
    id: 2, name: "Create", file_name: "create-1.20.1-6.0.8.jar",
    file_sha1: "create", project_id: "LNytGWDc", installed_version: "6.0.8",
    disabled: false, available: true,
  },
  {
    id: 3, name: "Blocked", file_name: "blocked-1.0.jar",
    file_sha1: "blocked", project_id: "blocked", installed_version: "1.0",
    disabled: false, available: false,
  },
];

function observed(name, sha1, projectId = null) {
  return { name, path: `mods/${name}`, sha1, size: 100, projectId };
}

test("removes old versions of a tracked project by project id", () => {
  const plan = buildPlan(desired, [
    observed("godwand-forge-1.20.1-1.5.1.jar", "current", "1760928"),
    observed("godwand-forge-1.20.1-1.4.3.jar", "old", "1760928"),
  ], { removeOldVersions: true });
  assert.equal(plan.counts.remove, 1);
  assert.equal(plan.items.find((item) => item.action === "remove").oldFile, "godwand-forge-1.20.1-1.4.3.jar");
});

test("falls back to the file stem when the hash has no project id", () => {
  const plan = buildPlan(desired, [
    observed("godwand-forge-1.20.1-1.5.1.jar", "current"),
    observed("godwand-forge-1.20.1-1.5.0.jar", "old"),
    observed("createaddition-1.20.1-1.2.4.jar", "other"),
  ], { removeOldVersions: true });
  assert.deepEqual(
    plan.items.filter((item) => item.action === "remove").map((item) => item.oldFile),
    ["godwand-forge-1.20.1-1.5.0.jar"]
  );
  assert.equal(plan.items.find((item) => item.oldFile === "createaddition-1.20.1-1.2.4.jar").action, "extra");
});

test("keeps every extra when the target does not delete old versions", () => {
  const plan = buildPlan(desired, [
    observed("godwand-forge-1.20.1-1.5.1.jar", "current"),
    observed("godwand-forge-1.20.1-1.4.3.jar", "old"),
  ], { removeOldVersions: false });
  assert.equal(plan.counts.remove, 0);
  assert.equal(plan.counts.extra, 1);
});

test("does not remove old jars of a blocked, unavailable project", () => {
  const plan = buildPlan(desired, [
    observed("blocked-old-build.jar", "old", "other"),
  ], { removeOldVersions: true });
  assert.equal(plan.counts.remove, 0);
  assert.equal(plan.counts.extra, 1);
  assert.equal(plan.counts.blocked, 1);
});

test("matches a manually uploaded file by hash even with a different name", () => {
  const plan = buildPlan(desired, [
    observed("godwand-manual-1.5.1.jar", "current", "1760928"),
    observed("godwand-forge-1.20.1-1.4.3.jar", "old", "1760928"),
  ], { removeOldVersions: true });
  const keep = plan.items.find((item) => item.modId === 1 && item.action === "keep");
  assert.equal(keep.file, "godwand-manual-1.5.1.jar");
  assert.equal(plan.items.find((item) => item.action === "remove").oldFile, "godwand-forge-1.20.1-1.4.3.jar");
});

test("reports a manually uploaded untracked jar as extra", () => {
  const plan = buildPlan(desired, [
    observed("godwand-manual-1.5.1.jar", "current", "1760928"),
    observed("brand-new-mod-1.0.jar", "newhash", null),
  ], { removeOldVersions: true });
  assert.equal(plan.items.find((item) => item.file === "brand-new-mod-1.0.jar").action, "extra");
});

test("carries the desired file size into add and replace items", () => {
  const plan = buildPlan(
    [{ ...desired[0], file_size: 123 }],
    [observed("godwand-forge-1.20.1-1.4.3.jar", "old", "1760928")],
    { removeOldVersions: true }
  );
  assert.equal(plan.items.find((item) => item.action === "replace").fileSize, 123);
});
