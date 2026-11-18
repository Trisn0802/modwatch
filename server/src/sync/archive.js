import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { syncArchiveRoot } from "../uploads.js";

const MAX_AGE_HOURS = 48;

function safeName(value) {
  const name = path.basename(String(value || "")) || "file.jar";
  const stem = name.replace(/[^a-zA-Z0-9._+-]/g, "_");
  const digest = crypto.createHash("sha1").update(name).digest("hex").slice(0, 8);
  return `${stem}.${digest}`;
}

export function archivePath(targetId, jobId, fileName) {
  return path.join(syncArchiveRoot, `target-${Number(targetId)}`, `job-${Number(jobId)}`, safeName(fileName));
}

export async function storeArchiveFile({ targetId, jobId, fileName, buffer }) {
  const file = archivePath(targetId, jobId, fileName);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, buffer);
  return file;
}

export async function hasArchiveFile(targetId, jobId, fileName) {
  return fs.promises.access(archivePath(targetId, jobId, fileName), fs.constants.R_OK).then(() => true).catch(() => false);
}

// The archive only exists to make rollback possible while a job runs. A job
// that finishes without a failed rollback drops its folder.
export async function discardArchive(targetId, jobId) {
  await fs.promises.rm(path.join(syncArchiveRoot, `target-${Number(targetId)}`, `job-${Number(jobId)}`), {
    recursive: true,
    force: true,
  }).catch(() => {});
}

export async function cleanupArchives(maxAgeHours = MAX_AGE_HOURS) {
  let targets = [];
  try {
    targets = await fs.promises.readdir(syncArchiveRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const target of targets) {
    if (!target.isDirectory()) continue;
    const targetDir = path.join(syncArchiveRoot, target.name);
    let jobs = [];
    try {
      jobs = await fs.promises.readdir(targetDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const job of jobs) {
      if (!job.isDirectory()) continue;
      const jobDir = path.join(targetDir, job.name);
      try {
        const stat = await fs.promises.stat(jobDir);
        if (Date.now() - stat.mtimeMs > maxAgeHours * 3_600_000) {
          await fs.promises.rm(jobDir, { recursive: true, force: true });
        }
      } catch {}
    }
    const remaining = await fs.promises.readdir(targetDir).catch(() => []);
    if (!remaining.length) await fs.promises.rmdir(targetDir).catch(() => {});
  }
}
