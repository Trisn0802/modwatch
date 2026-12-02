import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { query, tryAdvisoryLock } from "../db.js";
import { ensureStoredJar } from "../export.js";
import { jarAbsolute } from "../uploads.js";
import { logActivity } from "../activity.js";
import { createNotifications, telegramSend } from "../notify.js";
import { scanTarget, syncConnectionById, syncTargetById } from "./index.js";
import { createRemote } from "./remote.js";
import { backupDirFor, pruneBackupsOn } from "./backups.js";
import { LARGE_UPLOAD_BYTES } from "./plan.js";

const APPLY_ACTIONS = new Set(["add", "replace", "remove", "disable", "enable"]);
const MAX_CHANGES = 50;
const UPLOAD_ATTEMPTS = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function localSha1(file) {
  return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
}

function isProviderLimit(err) {
  const message = String(err?.message || err || "");
  return /\b(413|504|520|521|522|523|524)\b|timeout|timed out|gateway|payload too large|ECONNRESET|ETIMEDOUT|socket hang up/i.test(message);
}

function uploadSize(item, prepared) {
  return prepared.get(item.file || item.oldFile)?.size || 0;
}

function sortApplyItems(items, prepared) {
  return [...items].sort((a, b) => {
    const fast = (item) => (["remove", "disable", "enable"].includes(item.action) ? 0 : 1);
    const rank = fast(a) - fast(b);
    if (rank) return rank;
    return uploadSize(a, prepared) - uploadSize(b, prepared);
  });
}

async function markSummaryApplied(targetId, appliedItems, prepared) {
  const { rows } = await query("SELECT last_scan_summary FROM sync_targets WHERE id = $1", [targetId]);
  const summary = rows[0]?.last_scan_summary;
  if (!summary?.items?.length) return;
  const applied = new Map();
  for (const item of appliedItems) {
    applied.set(item.file, item);
    if (item.oldFile) applied.set(item.oldFile, item);
  }
  let added = 0;
  let removed = 0;
  const items = [];
  for (const item of summary.items) {
    const done = applied.get(item.file) || (item.oldFile ? applied.get(item.oldFile) : null);
    if (!done) {
      items.push(item);
      continue;
    }
    if (done.action === "remove") {
      removed += 1;
      continue;
    }
    if (done.action === "add") added += 1;
    const file = prepared.get(done.file || done.oldFile);
    items.push({
      ...item,
      action: "keep",
      reason: "Same file",
      oldFile: done.file || item.oldFile,
      remoteSha1: file?.sha1 || item.remoteSha1,
      remoteSize: file?.size || item.remoteSize,
    });
  }
  const counts = { add: 0, replace: 0, remove: 0, enable: 0, disable: 0, keep: 0, extra: 0, blocked: 0 };
  for (const item of items) if (Object.hasOwn(counts, item.action)) counts[item.action] += 1;
  await query(
    "UPDATE sync_targets SET last_scan_at = now(), last_scan_summary = $2::jsonb WHERE id = $1",
    [
      targetId,
      JSON.stringify({
        ...summary,
        counts,
        items,
        observed: Math.max(0, Number(summary.observed || 0) + added - removed),
        scanned_at: new Date().toISOString(),
      }),
    ]
  );
}

async function waitForStatus(remote, predicate, timeoutMs, { onProgress, message, key = "wait" } = {}) {
  const started = Date.now();
  let attempt = 0;
  while (Date.now() - started < timeoutMs) {
    const state = await remote.power.status();
    if (predicate(state)) return state;
    attempt += 1;
    onProgress?.({ stage: "wait", key, message, percent: 55, attempt });
    await sleep(3000);
  }
  throw new Error(`${message || "The server"} did not reach the expected state in time.`);
}

function crashReason(text) {
  const boot = text.lastIndexOf("Starting minecraft server version");
  const tail = boot === -1 ? text : text.slice(boot);
  if (!/Failed to start the minecraft server|crash report has been saved to/i.test(tail)) return "";
  const dep = tail.lastIndexOf("Missing or unsupported mandatory dependencies:");
  if (dep !== -1) {
    const block = tail.slice(dep + "Missing or unsupported mandatory dependencies:".length).split("\n\n")[0];
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^Mod ID:/.test(line))
      .slice(0, 3);
    if (lines.length) return lines.join(" · ");
  }
  const description = tail.match(/Description:\s*(.+)/)?.[1]?.trim();
  if (description) return description;
  const fatal = tail.lastIndexOf("[FATAL]");
  if (fatal !== -1) return tail.slice(fatal, fatal + 300).split("\n")[0].replace(/^\[[^\]]+\]\s*/, "");
  return "the server log reports a startup failure";
}

async function crashNames(remote) {
  const entries = await remote.files.listDir("crash-reports").catch(() => []);
  return new Set(entries.filter((entry) => entry.type !== "d").map((entry) => entry.name));
}

async function crashSince(remote, before) {
  const entries = await remote.files.listDir("crash-reports").catch(() => []);
  const fresh = entries
    .filter((entry) => entry.type !== "d" && !before.has(entry.name))
    .sort((a, b) => String(b.modifiedAt || "").localeCompare(String(a.modifiedAt || "")));
  if (!fresh.length) return "";
  const buffer = await remote.files.read(`crash-reports/${fresh[0].name}`).catch(() => null);
  const text = buffer ? buffer.toString("utf8") : "";
  const description = text.match(/Description:\s*(.+)/)?.[1]?.trim();
  return description ? `${description} (${fresh[0].name})` : fresh[0].name;
}

async function waitForGame(remote, timeoutMs, { onProgress } = {}) {
  const started = Date.now();
  let attempt = 0;
  while (Date.now() - started < timeoutMs) {
    const state = await remote.power.status();
    if (remote.power.isStarted(state)) return state;
    const buffer = await remote.files.read("logs/latest.log").catch(() => null);
    if (buffer) {
      const reason = crashReason(buffer.toString("utf8"));
      if (reason) throw new Error(`The server failed to start: ${reason}`);
    }
    attempt += 1;
    onProgress?.({ stage: "wait", key: "game-start", message: "Waiting for the server to start", percent: 62, attempt });
    await sleep(3000);
  }
  throw new Error(`The server did not start within ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function waitReady(remote, timeoutMs, { onProgress } = {}) {
  const started = Date.now();
  let attempt = 0;
  while (Date.now() - started < timeoutMs) {
    const buffer = await remote.files.read("logs/latest.log").catch(() => null);
    if (buffer) {
      const text = buffer.toString("utf8");
      const boot = text.lastIndexOf("Starting minecraft server version");
      if (boot !== -1 && text.indexOf("Done (", boot) !== -1) return true;
      const reason = crashReason(text);
      if (reason) throw new Error(`The server failed to start: ${reason}`);
    }
    attempt += 1;
    onProgress?.({ stage: "ready", key: "world-ready", message: "Waiting for the world to finish loading", percent: 70, attempt });
    await sleep(4000);
  }
  throw new Error(`The server did not report ready within ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function appendJobLog(jobId, lines, line) {
  if (line) lines.push(`[${new Date().toISOString()}] ${line}`);
  await query("UPDATE sync_jobs SET log = $2 WHERE id = $1", [jobId, lines.join("\n")]).catch(() => {});
}

async function syncRecipients(userId) {
  if (userId) return [userId];
  const { rows } = await query("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
  return rows.map((row) => row.id);
}

export async function applyTarget(targetId, { userId = null, onProgress, jobId = null, restart = true, only = null } = {}) {
  const report = (event) => { try { onProgress?.(event); } catch {} };
  const release = await tryAdvisoryLock(907000 + targetId);
  if (!release) throw new Error("A sync job is already running for this target.");
  let job = null;
  let remote = null;
  let serverName = "The server";
  const logLines = [];
  try {
    const target = await syncTargetById(targetId);
    if (!target) throw new Error("Sync target not found.");
    const connection = await syncConnectionById(target.connection_id);
    if (!connection) throw new Error("Sync connection not found.");
    remote = await createRemote(connection, target);
    if (!remote.power.configured) {
      throw new Error("Server power is not configured on this connection.");
    }
    report({ stage: "scan", message: "Rescanning the server before apply", percent: 5 });
    const scan = await scanTarget(target.id, {
      onProgress: (event) => report({
        ...event,
        // The scan's own "done" is not the end of the apply; only the final
        // report below may close the background progress stream.
        stage: event.stage === "done" ? "scan-done" : event.stage,
        percent: Math.min(25, event.percent || 20),
      }),
    });
    let items = scan.plan.items.filter((item) => APPLY_ACTIONS.has(item.action));
    if (only) {
      items = items.filter((item) =>
        (!only.modId || Number(item.modId) === Number(only.modId)) &&
        (!only.file || item.file === only.file || item.oldFile === only.file) &&
        (!only.action || item.action === only.action)
      );
      if (!items.length) throw new Error("That file no longer needs a change.");
    }
    if (!items.length) throw new Error("There are no add, replace, remove, enable or disable items to apply.");
    if (items.length > MAX_CHANGES) throw new Error(`The plan has ${items.length} changes; the safety limit is ${MAX_CHANGES}.`);

    let state = await remote.power.status();
    const wasStarted = remote.power.isStarted(state);
    serverName = remote.kind === "pterodactyl" ? target.name : (state.name || target.name);
    if (target.require_empty_server && !remote.power.isStopped(state)) {
      const online = await remote.players();
      if (online > 0) {
        throw new Error(`${serverName} has ${online} player(s) online. Wait for an empty server or turn off “Require empty server”.`);
      }
    }

    const jobRows = jobId
      ? (await query("SELECT * FROM sync_jobs WHERE id = $1", [jobId])).rows
      : (await query(
          `INSERT INTO sync_jobs (target_id, user_id, mode, status, plan, started_at)
           VALUES ($1,$2,'apply','queued','{}'::jsonb,now()) RETURNING *`,
          [target.id, userId]
        )).rows;
    job = jobRows[0];
    if (!job) throw new Error("The sync job no longer exists.");
    const plan = { counts: scan.plan.counts, items };
    await query(
      "UPDATE sync_jobs SET status = 'running', plan = $2::jsonb, started_at = COALESCE(started_at, now()) WHERE id = $1",
      [job.id, JSON.stringify(plan)]
    );
    job = { ...job, status: "running", plan };
    for (const item of items) {
      await query(
        `INSERT INTO sync_job_items (job_id, mod_id, action, file_name, old_file_name, sha1, size)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [job.id, item.modId || null, item.action, item.file || "", item.oldFile || "", item.remoteSha1 || null, item.remoteSize || null]
      );
    }
    await appendJobLog(job.id, logLines, `Job ${job.id} started with ${items.length} change(s).`);

    // Download every new jar before the server is stopped.
    report({ stage: "prepare", message: "Preparing local jars", percent: 28 });
    const modsPath = target.mods_path || "mods";
    const prepared = new Map();
    for (const item of items) {
      if (!["add", "replace"].includes(item.action)) continue;
      if (!item.modId) throw new Error(`${item.name} has no tracked project to prepare.`);
      const { rows: modRows } = await query("SELECT * FROM mods WHERE id = $1", [item.modId]);
      const mod = modRows[0];
      if (!mod) throw new Error(`${item.name} no longer exists.`);
      const stored = await ensureStoredJar(mod);
      const absolute = jarAbsolute(stored);
      if (!absolute) throw new Error(`${item.name} has no stored jar and no download URL.`);
      prepared.set(item.file || item.oldFile, {
        local: absolute,
        sha1: localSha1(absolute),
        size: fs.statSync(absolute).size,
      });
    }

    // Keep the jars this job replaces or removes in mods_backup on the server.
    // The backup is written after the server stops, so a live server never
    // loses a jar that it might read before the new file is in place.
    const startTimeoutMs = Math.max(60, Number(target.start_timeout_seconds) || 300) * 1000;
    const stopTimeoutMs = remote.stopTimeoutMs || 180_000;
    const ordered = sortApplyItems(items, prepared);
    const panelOnly = remote.kind === "pterodactyl" && !remote.sftp;
    const backupPathFor = (fileName) => panelOnly
      ? path.posix.join(modsPath, `${fileName}.modwatch-bak-${job.id}`)
      : path.posix.join(backupDir, fileName);
    let stopped = false;
    const applied = [];
    const backedUp = [];
    const skipped = [];
    let changed = 0;
    const skippedPayload = () => skipped.map(({ item, file, size, error }) => ({
      modId: item.modId || null, name: item.name, file, size, error,
    }));
    try {
      await remote.files.mkdir(modsPath);
      if (!panelOnly && ordered.some((item) => ["replace", "remove"].includes(item.action) && item.oldFile)) {
        await remote.files.mkdir(backupDir);
      }

      report({ stage: "stop", message: `Stopping ${serverName}`, percent: 45 });
      await remote.power.stop();
      await waitForStatus(remote, (next) => remote.power.isStopped(next), stopTimeoutMs, {
        onProgress: (event) => report({ ...event, percent: 48 }),
        message: "Waiting for the server to stop",
        key: "stop-wait",
      });
      await sleep(2500);
      stopped = true;
      await appendJobLog(job.id, logLines, "Server stopped.");

      for (const item of ordered) {
        const filePath = path.posix.join(modsPath, item.file);
        const oldPath = item.oldFile ? path.posix.join(modsPath, item.oldFile) : "";
        if (item.action === "add" || item.action === "replace") {
          const file = prepared.get(item.file || item.oldFile);
          if (!file) throw new Error(`${item.name}: the prepared local file is missing.`);
          const backupPath = item.oldFile ? backupPathFor(item.oldFile) : "";
          if (item.action === "replace" && oldPath) {
            if (!(await remote.files.exists(oldPath))) {
              throw new Error(`${item.name}: the old file ${item.oldFile} is missing on the server.`);
            }
            await remote.files.move(oldPath, backupPath);
            backedUp.push(item);
            await appendJobLog(job.id, logLines, `Backed up ${item.oldFile} to ${backupPath}`);
          }
          const tmpPath = path.posix.join(modsPath, `${item.file}.modwatch-tmp`);
          let skippedItem = false;
          for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
            try {
              await remote.files.write(tmpPath, file.local);
              const uploaded = await remote.files.hash(tmpPath);
              if (uploaded.sha1 !== file.sha1) throw new Error(`${item.name}: uploaded file hash did not match.`);
              await remote.files.rename(tmpPath, filePath);
              break;
            } catch (err) {
              await remote.files.remove(tmpPath).catch(() => {});
              if (attempt < UPLOAD_ATTEMPTS) {
                report({ stage: "retry", message: `Retrying ${item.file}`, percent: 50, attempt });
                await sleep(1500);
                continue;
              }
              if (uploadSize(item, prepared) > LARGE_UPLOAD_BYTES && isProviderLimit(err)) {
                if (item.action === "replace" && backupPath && await remote.files.exists(backupPath)) {
                  await remote.files.move(backupPath, oldPath);
                  const index = backedUp.indexOf(item);
                  if (index >= 0) backedUp.splice(index, 1);
                }
                skipped.push({ item, file: item.file, size: uploadSize(item, prepared), error: err.message });
                await query(
                  "UPDATE sync_job_items SET status = 'skipped', error = $2 WHERE job_id = $1 AND file_name = $3",
                  [job.id, String(err.message).slice(0, 500), item.file]
                );
                await appendJobLog(job.id, logLines, `SKIPPED ${item.file}: ${err.message}`);
                skippedItem = true;
                break;
              }
              throw err;
            }
          }
          if (skippedItem) continue;
          changed += 1;
          applied.push(item);
          await query("UPDATE sync_job_items SET status = 'done', sha1 = $2 WHERE job_id = $1 AND file_name = $3", [job.id, file.sha1, item.file]);
          await appendJobLog(job.id, logLines, `${item.action} ${item.file}`);
        } else if (item.action === "remove") {
          if (oldPath && await remote.files.exists(oldPath)) {
            await remote.files.move(oldPath, backupPathFor(item.oldFile));
            backedUp.push(item);
            await appendJobLog(job.id, logLines, `Backed up ${item.oldFile} to ${backupPathFor(item.oldFile)}`);
            changed += 1;
          }
          await query("UPDATE sync_job_items SET status = 'done' WHERE job_id = $1 AND file_name = $2", [job.id, item.oldFile]);
          await appendJobLog(job.id, logLines, `remove ${item.oldFile}`);
        } else if (item.action === "disable" || item.action === "enable") {
          if (!oldPath || !(await remote.files.exists(oldPath))) {
            throw new Error(`${item.name}: the file to ${item.action} is missing on the server.`);
          }
          await remote.files.rename(oldPath, filePath);
          changed += 1;
          applied.push(item);
          await query("UPDATE sync_job_items SET status = 'done' WHERE job_id = $1 AND file_name = $2", [job.id, item.file]);
          await appendJobLog(job.id, logLines, `${item.action} ${item.oldFile} -> ${item.file}`);
        }
      }

      const shouldRestart = restart && (wasStarted || changed > 0);
      if (shouldRestart) {
        const crashBefore = await crashNames(remote);
        report({ stage: "start", message: `Starting ${serverName}`, percent: 60 });
        await remote.power.start();
        await waitForGame(remote, startTimeoutMs, { onProgress: report });
        await waitReady(remote, startTimeoutMs, { onProgress: report });

        report({ stage: "verify", message: "Checking that the server stays up", percent: 92 });
        await sleep(6000);
        const crash = await crashSince(remote, crashBefore);
        if (crash) throw new Error(`The server crashed after it reported ready: ${crash}`);
        const after = await remote.power.status();
        if (!remote.power.isStarted(after)) throw new Error("The server stopped after it reported ready.");
        await appendJobLog(job.id, logLines, "Server reached ready and stayed up.");
      } else if (changed) {
        await appendJobLog(job.id, logLines, `Applied ${changed} file(s); restart required.`);
      } else {
        await appendJobLog(job.id, logLines, `No files changed; ${skipped.length} skipped.`);
      }

      const skippedList = skippedPayload();
      const result = {
        changes: changed,
        skipped: skippedList,
        restart_required: Boolean(restart && !shouldRestart && changed > 0),
        was_running: wasStarted,
      };
      await query(
        "UPDATE sync_jobs SET status = 'succeeded', result = $2::jsonb, finished_at = now() WHERE id = $1",
        [job.id, JSON.stringify(result)]
      );
      await pruneBackupsOn(remote, target, target.keep_backups).catch(() => {});
      const completed = items.filter((item) => !skipped.some((entry) => entry.item === item));
      await markSummaryApplied(target.id, completed, prepared).catch(() => {});
      const skippedSuffix = skippedList.length ? `, ${skippedList.length} skipped` : "";
      const doneMessage = shouldRestart
        ? `Applied ${changed} change(s)${skippedSuffix}; server ready`
        : changed
          ? `Applied ${changed} change(s)${skippedSuffix}; restart required`
          : `No files changed${skippedSuffix}; server left stopped`;
      report({ stage: "done", message: doneMessage, percent: 100, restartRequired: result.restart_required });

      const recipients = await syncRecipients(userId);
      const skippedNote = skippedList.length
        ? ` ${skippedList.length} file${skippedList.length === 1 ? "" : "s"} skipped: ${skippedList.map((entry) => entry.file).join(", ")}.`
        : "";
      const body = shouldRestart
        ? `${changed} change(s) applied.${skippedNote} The server reached ready.`
        : changed
          ? `${changed} change(s) applied.${skippedNote} Restart the server to load them.`
          : `No files changed.${skippedNote} The server was left stopped.`;
      await createNotifications({
        kind: "sync",
        instanceId: target.instance_id,
        syncJobId: job.id,
        title: `Server sync: ${serverName}${skippedList.length ? ` (${skippedList.length} skipped)` : ""}`,
        body,
        userIds: recipients,
      });
      await telegramSend(`ModWatch · ${serverName}\n${changed} file(s) synced${result.restart_required ? "; restart required" : shouldRestart ? "; server is ready" : "; no files changed"}.${skippedNote}`);
      await logActivity({
        userId, action: "sync_applied", subjectType: "instance", subjectId: target.instance_id,
        meta: { target: target.name, changes: changed, skipped: skippedList.length, restart_required: result.restart_required },
      });
      return { job, ok: true, changes: changed, skipped: skippedList, restartRequired: result.restart_required };
    } catch (err) {
      await appendJobLog(job.id, logLines, `ERROR ${err.message}`);
      if (stopped) {
        report({ stage: "rollback", message: "Rolling back the server files", percent: 80 });
        try {
          const current = await remote.power.status();
          if (!remote.power.isStopped(current)) {
            await remote.power.stop();
            await waitForStatus(remote, (next) => remote.power.isStopped(next), stopTimeoutMs, { message: "Waiting to roll back", key: "rollback-wait", onProgress: report });
            await sleep(2500);
          }
          for (const item of [...items].reverse()) {
            const filePath = path.posix.join(modsPath, item.file);
            const oldPath = item.oldFile ? path.posix.join(modsPath, item.oldFile) : "";
            const backupPath = item.oldFile ? backupPathFor(item.oldFile) : "";
            const wasApplied = applied.includes(item);
            const wasBackedUp = backedUp.includes(item);
            if (item.action === "add") {
              if (wasApplied) await remote.files.remove(filePath);
            } else if (item.action === "replace") {
              if (wasApplied) await remote.files.remove(filePath);
              if (wasBackedUp) {
                if (!(await remote.files.exists(backupPath))) {
                  throw new Error(`The backup copy of ${item.oldFile} is missing.`);
                }
                await remote.files.move(backupPath, oldPath);
              } else if (wasApplied) {
                throw new Error(`The backup copy of ${item.oldFile} is missing.`);
              }
            } else if (item.action === "remove") {
              if (wasBackedUp) {
                if (!(await remote.files.exists(backupPath))) {
                  throw new Error(`The backup copy of ${item.oldFile} is missing.`);
                }
                await remote.files.move(backupPath, oldPath);
              }
            } else if (item.action === "disable" || item.action === "enable") {
              if (wasApplied) await remote.files.rename(filePath, oldPath);
            }
          }
          if (!panelOnly) await remote.files.removeTree(backupDir).catch(() => {});
          await query(
            "UPDATE sync_job_items SET status = 'rolled_back' WHERE job_id = $1 AND status <> 'rolled_back'",
            [job.id]
          );
          await remote.power.start();
          await waitForGame(remote, startTimeoutMs, { onProgress: report });
          const restartedReady = await waitReady(remote, Math.min(startTimeoutMs, 180_000), { onProgress: report }).then(() => true).catch(() => false);
          await appendJobLog(
            job.id,
            logLines,
            restartedReady
              ? "Server restarted after rollback and reached ready."
              : "Server restarted after rollback but did not report ready."
          );
          const restoredFiles = new Set();
          for (const item of backedUp) restoredFiles.add(item.oldFile || item.file);
          for (const item of applied) restoredFiles.add(item.file || item.oldFile);
          await appendJobLog(job.id, logLines, `Restored ${restoredFiles.size} file(s) from the server backup.`);
          await query(
            "UPDATE sync_jobs SET status = 'rolled_back', result = $2::jsonb, finished_at = now() WHERE id = $1",
            [job.id, JSON.stringify({ error: err.message, restored: restoredFiles.size, skipped: skippedPayload(), restarted_ready: restartedReady })]
          );
          const rolledSkipped = skipped.length ? ` ${skipped.length} file(s) were already skipped: ${skipped.map((entry) => entry.file).join(", ")}.` : "";
          await createNotifications({
            kind: "sync",
            instanceId: target.instance_id,
            syncJobId: job.id,
            title: `Sync rolled back: ${serverName}`,
            body: `${err.message}. The previous jars were restored and the server was restarted.${rolledSkipped}`,
            userIds: await syncRecipients(userId),
          });
          await telegramSend(`ModWatch · ${serverName}\nRolled back: ${err.message}`);
          await logActivity({
            userId, action: "sync_rolled_back", subjectType: "instance", subjectId: target.instance_id,
            meta: { target: target.name, error: err.message },
          });
          return { job, ok: false, rolledBack: true, restartedReady, skipped: skippedPayload(), error: err.message };
        } catch (rollbackErr) {
          await appendJobLog(job.id, logLines, `ROLLBACK FAILED ${rollbackErr.message}`);
          await query(
            "UPDATE sync_jobs SET status = 'failed', result = $2::jsonb, finished_at = now() WHERE id = $1",
            [job.id, JSON.stringify({ error: err.message, rollbackError: rollbackErr.message })]
          );
          await createNotifications({
            kind: "sync", instanceId: target.instance_id, syncJobId: job.id,
            title: `Rollback failed: ${serverName}`,
            body: `${err.message}. Rollback also failed: ${rollbackErr.message}`,
            userIds: await syncRecipients(userId),
          });
          return { job, ok: false, rolledBack: false, error: `${err.message}; rollback failed: ${rollbackErr.message}` };
        }
      }
      await query(
        "UPDATE sync_jobs SET status = 'failed', result = $2::jsonb, finished_at = now() WHERE id = $1",
        [job.id, JSON.stringify({ error: err.message })]
      );
      await createNotifications({
        kind: "sync", instanceId: target.instance_id, syncJobId: job.id,
        title: `Sync failed: ${serverName}`,
        body: err.message,
        userIds: await syncRecipients(userId),
      });
      await logActivity({
        userId, action: "sync_failed", subjectType: "instance", subjectId: target.instance_id,
        meta: { target: target.name, error: err.message },
      });
      return { job, ok: false, rolledBack: false, error: err.message };
    }
  } finally {
    if (remote) await remote.close().catch(() => {});
    await release();
  }
}

// Start a server that an apply-only run left stopped.
export async function restartTarget(targetId, { userId = null, onProgress, jobId = null } = {}) {
  const report = (event) => { try { onProgress?.(event); } catch {} };
  const release = await tryAdvisoryLock(907000 + targetId);
  if (!release) throw new Error("A sync job is already running for this target.");
  let remote = null;
  let job = null;
  let instanceId = null;
  let serverName = "The server";
  const logLines = [];
  try {
    const target = await syncTargetById(targetId);
    if (!target) throw new Error("Sync target not found.");
    instanceId = target.instance_id;
    serverName = target.name;
    const connection = await syncConnectionById(target.connection_id);
    if (!connection) throw new Error("Sync connection not found.");
    const jobRows = jobId
      ? (await query("SELECT * FROM sync_jobs WHERE id = $1", [jobId])).rows
      : (await query(
          `INSERT INTO sync_jobs (target_id, user_id, mode, status, plan, started_at)
           VALUES ($1,$2,'restart','queued','{}'::jsonb,now()) RETURNING *`,
          [target.id, userId]
        )).rows;
    job = jobRows[0];
    if (!job || job.target_id !== target.id) throw new Error("The sync job no longer exists.");
    await query("UPDATE sync_jobs SET status = 'running', started_at = COALESCE(started_at, now()) WHERE id = $1", [job.id]);
    await appendJobLog(job.id, logLines, `Restart job ${job.id} started.`);

    remote = await createRemote(connection, target);
    if (!remote.power.configured) throw new Error("Server power is not configured on this connection.");
    const state = await remote.power.status();
    if (remote.power.isStarted(state)) {
      await query(
        "UPDATE sync_jobs SET status = 'succeeded', result = $2::jsonb, finished_at = now() WHERE id = $1",
        [job.id, JSON.stringify({ restart: true, already_running: true })]
      );
      report({ stage: "done", message: "The server is already running", percent: 100 });
      await appendJobLog(job.id, logLines, "The server was already running.");
      return { job, ok: true, alreadyRunning: true };
    }

    const startTimeoutMs = Math.max(60, Number(target.start_timeout_seconds) || 300) * 1000;
    report({ stage: "start", message: `Starting ${serverName}`, percent: 20 });
    await remote.power.start();
    await waitForGame(remote, startTimeoutMs, { onProgress: report });
    await waitReady(remote, startTimeoutMs, { onProgress: report });
    await query(
      "UPDATE sync_jobs SET status = 'succeeded', result = $2::jsonb, finished_at = now() WHERE id = $1",
      [job.id, JSON.stringify({ restart: true })]
    );
    report({ stage: "done", message: "Server started and ready", percent: 100 });
    await appendJobLog(job.id, logLines, "Server started and reached ready.");
    await createNotifications({
      kind: "sync", instanceId, syncJobId: job.id,
      title: `Server restarted: ${serverName}`,
      body: "The server started and reached ready.",
      userIds: await syncRecipients(userId),
    });
    await logActivity({
      userId, action: "sync_restarted", subjectType: "instance", subjectId: instanceId,
      meta: { target: serverName, job: job.id },
    });
    return { job, ok: true };
  } catch (err) {
    if (job) {
      await appendJobLog(job.id, logLines, `ERROR ${err.message}`);
      await query(
        "UPDATE sync_jobs SET status = 'failed', result = $2::jsonb, finished_at = now() WHERE id = $1",
        [job.id, JSON.stringify({ error: err.message })]
      ).catch(() => {});
      await createNotifications({
        kind: "sync", instanceId, syncJobId: job.id,
        title: `Server restart failed: ${serverName}`,
        body: err.message,
        userIds: await syncRecipients(userId),
      }).catch(() => {});
    }
    return { job, ok: false, error: err.message };
  } finally {
    if (remote) await remote.close().catch(() => {});
    await release();
  }
}
