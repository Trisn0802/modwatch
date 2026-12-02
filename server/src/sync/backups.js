import path from "node:path";

import { createRemote } from "./remote.js";
import { syncConnectionById, syncTargetById } from "./index.js";

function backupDir(target) {
  return path.posix.join(path.posix.dirname(target.mods_path || "mods"), "mods_backup");
}

export function backupDirFor(target, jobId) {
  return path.posix.join(backupDir(target), String(jobId));
}

export function backupsToPrune(names, keep) {
  const folders = names
    .filter((name) => /^\d+$/.test(String(name)))
    .map(Number)
    .sort((a, b) => b - a);
  const limit = Math.max(1, Number(keep) || 1);
  return folders.slice(limit).map(String);
}

async function treeStats(remote, dir) {
  const entries = await remote.files.listDir(dir).catch(() => []);
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (entry.type === "d") {
      const nested = await treeStats(remote, entry.path || path.posix.join(dir, entry.name));
      files += nested.files;
      bytes += nested.bytes;
    } else {
      files += 1;
      bytes += Number(entry.size) || 0;
    }
  }
  return { files, bytes };
}

async function withRemote(targetId, work) {
  const target = await syncTargetById(targetId);
  if (!target) throw new Error("Sync target not found.");
  const connection = await syncConnectionById(target.connection_id);
  if (!connection) throw new Error("Sync connection not found.");
  const remote = await createRemote(connection, target);
  try {
    return await work(target, remote);
  } finally {
    await remote.close().catch(() => {});
  }
}

export async function deleteBackupFolders(targetId) {
  return withRemote(targetId, async (target, remote) => {
    const dir = backupDir(target);
    const entries = await remote.files.listDir(dir).catch(() => []);
    const folders = entries.filter((entry) => entry.type === "d");
    let files = 0;
    let bytes = 0;
    for (const folder of folders) {
      const stats = await treeStats(remote, folder.path || path.posix.join(dir, folder.name));
      files += stats.files;
      bytes += stats.bytes;
      await remote.files.removeTree(folder.path || path.posix.join(dir, folder.name));
    }
    return { dir, folders: folders.length, files, bytes };
  });
}

export async function pruneBackupFoldersOn(remote, target, keep) {
  const dir = backupDir(target);
  const entries = await remote.files.listDir(dir).catch(() => []);
  const folders = entries.filter((entry) => entry.type === "d");
  const stale = new Set(backupsToPrune(folders.map((entry) => entry.name), keep));
  let removed = 0;
  for (const folder of folders) {
    if (!stale.has(folder.name)) continue;
    await remote.files.removeTree(folder.path || path.posix.join(dir, folder.name)).catch(() => {});
    removed += 1;
  }
  return { dir, removed, kept: folders.length - removed };
}

export async function pruneBackupFolders(targetId, keep) {
  return withRemote(targetId, (target, remote) => pruneBackupFoldersOn(remote, target, keep));
}
