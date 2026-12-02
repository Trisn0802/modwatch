import { query } from "../db.js";
import { scanTarget } from "./index.js";

async function appendLog(jobId, lines, line) {
  if (line) lines.push(`[${new Date().toISOString()}] ${line}`);
  await query("UPDATE sync_jobs SET log = $2 WHERE id = $1", [jobId, lines.join("\n")]).catch(() => {});
}

export async function runScanJob(targetId, { jobId, onProgress } = {}) {
  const report = (event) => { try { onProgress?.(event); } catch {} };
  const { rows } = await query("SELECT * FROM sync_jobs WHERE id = $1", [jobId]);
  const job = rows[0];
  if (!job || job.target_id !== targetId) throw new Error("The scan job no longer exists.");
  const logLines = [];
  await query("UPDATE sync_jobs SET status = 'running', started_at = COALESCE(started_at, now()) WHERE id = $1", [jobId]);
  await appendLog(jobId, logLines, `Scan job ${jobId} started.`);
  try {
    const result = await scanTarget(targetId, { onProgress: report });
    const summary = {
      counts: result.plan.counts,
      observed: result.observed.length,
      desired: result.desired.length,
      changes: result.plan.counts.add + result.plan.counts.replace,
      scanned_at: result.summary.scanned_at,
    };
    await appendLog(jobId, logLines, `Scanned ${summary.observed} jars; ${summary.changes} change(s).`);
    await query(
      "UPDATE sync_jobs SET status = 'succeeded', result = $2::jsonb, finished_at = now() WHERE id = $1",
      [jobId, JSON.stringify(summary)]
    );
    return { ok: true, job, summary };
  } catch (err) {
    await appendLog(jobId, logLines, `ERROR ${err.message}`);
    await query(
      "UPDATE sync_jobs SET status = 'failed', result = $2::jsonb, finished_at = now() WHERE id = $1",
      [jobId, JSON.stringify({ error: err.message })]
    );
    return { ok: false, job, error: err.message };
  }
}
