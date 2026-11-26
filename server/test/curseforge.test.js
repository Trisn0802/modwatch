import test from "node:test";
import assert from "node:assert/strict";

import { normalizeFile } from "../src/sources/curseforge.js";

const file = {
  id: 9825552,
  displayName: "God Wand 1.7.0 - Neoforge 26.3",
  fileName: "godwand-neoforge-26.3-1.7.0.jar",
  fileDate: "2026-11-01T00:00:00Z",
  fileLength: 1234,
  releaseType: 1,
  gameVersions: ["Client", "NeoForge", "Server", "26.3"],
  hashes: [
    { value: "4746dba6718111f0f2d0d54b220cb85bb93f1bc7", algo: 1 },
    { value: "eeba6ddab175a2ca21c06d4097988f86", algo: 2 },
  ],
  downloadUrl: "https://edge.forgecdn.net/files/9825/52/godwand-neoforge-26.3-1.7.0.jar",
};

test("maps the official CurseForge download URL and SHA-1 hash", () => {
  const row = normalizeFile(file, "1760928", "mod");
  assert.equal(row.download_url, file.downloadUrl);
  assert.equal(row.file_sha1, "4746dba6718111f0f2d0d54b220cb85bb93f1bc7");
  assert.equal(row.file_sha512, null);
  assert.equal(row.file_name, file.fileName);
  assert.equal(row.version, "1.7.0");
  assert.deepEqual(row.mc_versions, ["26.3"]);
  assert.deepEqual(row.loaders, ["neoforge"]);
});

test("keeps the download empty when CurseForge disables distribution", () => {
  const row = normalizeFile({ ...file, downloadUrl: null }, "1760928");
  assert.equal(row.download_url, "");
});
