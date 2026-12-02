import express from "express";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";

import { config } from "../../config.js";
import { flash, csrfValid } from "../../middleware.js";
import { instanceById } from "../../queries.js";
import { finishProgress, failProgress, isProgressOp, publishProgress } from "../../progress.js";
import {
  buildClientUpdateZip,
  compareClientPack,
  loadClientCheck,
  parseClientPack,
  saveClientCheck,
} from "../../client-check.js";

export const clientCheckRouter = express.Router();

const tmpDir = path.join(process.cwd(), "uploads", "tmp");
fs.mkdirSync(tmpDir, { recursive: true });

const upload = multer({
  dest: tmpDir,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    if (!/\.(mrpack|zip)$/i.test(file.originalname)) {
      cb(new Error("Choose a .mrpack or .zip file."));
      return;
    }
    cb(null, true);
  },
}).single("pack");

function receive(req, res) {
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

function intParam(value, fallback = 0) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function renderUpload(res, instance, { error = null, status = 200 } = {}) {
  return res.status(status).render("app/client-check-upload.njk", {
    page: "instances",
    title: `Check client pack · ${instance.name}`,
    instance,
    maxUploadMb: config.maxUploadMb,
    error,
  });
}

async function findInstance(req) {
  return instanceById(intParam(req.params.id)).catch(() => null);
}

clientCheckRouter.get("/instances/:id/client-check", async (req, res, next) => {
  try {
    const instance = await findInstance(req);
    if (!instance) return next();
    renderUpload(res, instance);
  } catch (err) {
    next(err);
  }
});

clientCheckRouter.post("/instances/:id/client-check", async (req, res, next) => {
  let op = "";
  let received = null;
  try {
    await receive(req, res);
    received = req.file;
    op = isProgressOp(req.body?.progress_op) ? req.body.progress_op : "";
    if (!csrfValid(req)) {
      if (received) await fs.promises.rm(received.path, { force: true });
      failProgress(op, "Your form session expired.");
      return res.status(403).render("app/403.njk", {
        page: "",
        title: "Request expired",
        message: "Your form session expired. Reload the page and try again.",
      });
    }
    const instance = await findInstance(req);
    if (!instance) {
      if (received) await fs.promises.rm(received.path, { force: true });
      return next();
    }
    if (!received) {
      failProgress(op, "Choose a .mrpack or .zip file to check.");
      return renderUpload(res, instance, { error: "Choose a .mrpack or .zip file to check.", status: 400 });
    }
    const handle = await fs.promises.open(received.path, "r");
    const magic = Buffer.alloc(4);
    await handle.read(magic, 0, 4, 0);
    await handle.close();
    if (magic.toString("binary") !== "PK\u0003\u0004") {
      await fs.promises.rm(received.path, { force: true });
      failProgress(op, "That file is not a zip archive.");
      return renderUpload(res, instance, { error: "That file is not a zip archive. Choose a .mrpack or a .zip.", status: 400 });
    }

    publishProgress(op, { stage: "read", message: "Reading the client pack", percent: 10 });
    const inventory = await parseClientPack(received.path, received.originalname, {
      onProgress: (event) => publishProgress(op, event),
    });
    publishProgress(op, { stage: "compare", message: "Comparing with the instance", percent: 55 });
    const report = await compareClientPack(instance, inventory);
    const token = await saveClientCheck(report);
    await fs.promises.rm(received.path, { force: true });
    received = null;
    finishProgress(op, "Check complete");
    const difference = report.totals.missing + report.totals.version + report.totals.extra + report.totals.disabled;
    flash(req, "ok", difference ? `Client pack checked. ${difference} project${difference === 1 ? "" : "s"} need attention.` : "Client pack checked. Every project matches the instance.");
    res.redirect(`/instances/${instance.id}/client-check/${token}`);
  } catch (err) {
    if (received) await fs.promises.rm(received.path, { force: true }).catch(() => {});
    const instance = await findInstance(req).catch(() => null);
    const message = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE"
      ? `The pack is larger than the ${config.maxUploadMb} MB limit.`
      : err.message || "The pack could not be read.";
    failProgress(op, message);
    if (!instance) return next(err);
    renderUpload(res, instance, { error: message, status: 400 });
  }
});

clientCheckRouter.get("/instances/:id/client-check/:token", async (req, res, next) => {
  try {
    const instance = await findInstance(req);
    if (!instance) return next();
    const report = await loadClientCheck(req.params.token, instance.id);
    if (!report) {
      flash(req, "error", "That client check has expired. Upload the pack again.");
      return res.redirect(`/instances/${instance.id}/client-check`);
    }
    const differences = report.rows.filter((row) => row.status !== "ok");
    const downloadCount = report.rows.filter((row) => ["missing", "version", "disabled"].includes(row.status)).length;
    res.render("app/client-check.njk", {
      page: "instances",
      title: `Client check · ${instance.name}`,
      instance,
      report,
      differences,
      downloadCount,
    });
  } catch (err) {
    next(err);
  }
});

clientCheckRouter.get("/instances/:id/client-check/:token/download", async (req, res, next) => {
  try {
    const instance = await findInstance(req);
    if (!instance) return next();
    const report = await loadClientCheck(req.params.token, instance.id);
    if (!report) {
      flash(req, "error", "That client check has expired. Upload the pack again.");
      return res.redirect(`/instances/${instance.id}/client-check`);
    }
    const downloadable = report.rows.filter((row) => ["missing", "version", "disabled"].includes(row.status));
    if (!downloadable.length) {
      flash(req, "ok", "No files need updating from this check.");
      return res.redirect(`/instances/${instance.id}/client-check/${report.token}`);
    }
    const { zip, filename } = await buildClientUpdateZip(report);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    zip.outputStream.on("error", next);
    zip.outputStream.pipe(res);
  } catch (err) {
    next(err);
  }
});
