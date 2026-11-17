import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import yazl from "yazl";

import { query } from "./db.js";
import { readZipEntries, readJarMetadata } from "./import.js";
import { ensureStoredJar } from "./export.js";
import { jarAbsolute } from "./uploads.js";
import { kindFolder, kindFromPackPath } from "./kinds.js";

const CHECK_DIR = path.join(process.cwd(), "uploads", "tmp", "client-checks");
const TOKEN_RE = /^[a-f0-9-]{36}$/;
const CLIENT_PATH_RE = /(?:^|\/)(mods|resourcepacks|datapacks|shaderpacks)\/([^/]+\.(?:jar|zip)(?:\.disabled)?)$/i;
const PACK_PATH_RE = /^(?:overrides\/)?(?:mods|resourcepacks|datapacks|shaderpacks)\/[^/]+\.(?:jar|zip)(?:\.disabled)?$/i;
const ROOT_JAR_RE = /^[^/]+\.(?:jar|zip)(?:\.disabled)?$/i;
const MAX_REPORT_AGE = 7 * 24 * 60 * 60 * 1000;
const STATUS_ORDER = { missing: 0, version: 1, disabled: 2, extra: 3, ok: 4 };
const LOADER_KEYS = {
  forge: "forge",
  neoforge: "neoforge",
  "fabric-loader": "fabric",
  "quilt-loader": "quilt",
};

const hash = (buffer, algorithm) => crypto.createHash(algorithm).update(buffer).digest("hex");
const cleanName = (value) => String(value || "").replace(/\\/g, "/");
const baseName = (value) => path.posix.basename(cleanName(value));
const disabledName = (value) => (/\.disabled$/i.test(value) ? value : `${value}.disabled`);
const normalizeName = (value) => baseName(value).replace(/\.disabled$/i, "").toLowerCase();
const projectFromUrl = (url) => String(url || "").match(/\/data\/([A-Za-z0-9]+)\//)?.[1] || null;

function safePath(value) {
  const clean = cleanName(value).replace(/^\/+/, "");
  if (!clean || clean.split("/").some((part) => part === "" || part === "." || part === ".." || part.includes("\0"))) return "";
  return clean;
}

function clientRow(item) {
  return {
    fileName: item.fileName,
    version: item.version || "",
    sha1: item.sha1 || null,
    sha512: item.sha512 || null,
    disabled: Boolean(item.disabled),
    kind: item.kind || "mod",
    projectId: item.projectId || null,
    name: item.name || "",
  };
}

function readPackLoader(dependencies = {}) {
  for (const [key, loader] of Object.entries(LOADER_KEYS)) {
    if (dependencies[key]) return { loader, version: String(dependencies[key]) };
  }
  return { loader: "", version: "" };
}

// Read only project files from a .mrpack index or a client .zip. The archive is
// never written back; this is an inventory for the comparison.
export async function parseClientPack(filePath, originalName, { onProgress } = {}) {
  const report = (event) => { try { onProgress?.(event); } catch {} };
  report({ stage: "read", message: "Reading the archive", percent: 8 });
  const wanted = (name) => PACK_PATH_RE.test(name) || CLIENT_PATH_RE.test(name) || ROOT_JAR_RE.test(name);
  const { found } = await readZipEntries(filePath, wanted);
  const indexEntry = found.get("modrinth.index.json");
  const items = new Map();
  let pack = {
    name: originalName.replace(/\.(mrpack|zip)$/i, ""),
    version: "",
    mcVersion: "",
    loader: "",
    loaderVersion: "",
  };
  let kind = "zip";

  if (indexEntry) {
    kind = "mrpack";
    let index;
    try {
      index = JSON.parse(indexEntry.buffer.toString("utf8"));
    } catch {
      throw new Error("The pack index is not valid JSON.");
    }
    const dependencies = index.dependencies || {};
    const loader = readPackLoader(dependencies);
    pack = {
      name: String(index.name || "").trim() || pack.name,
      version: String(index.versionId || ""),
      mcVersion: String(dependencies.minecraft || ""),
      loader: loader.loader,
      loaderVersion: loader.version,
    };
    const files = Array.isArray(index.files) ? index.files : [];
    for (const file of files) {
      const cleaned = cleanName(file.path);
      if (!PACK_PATH_RE.test(cleaned)) continue;
      const itemPath = safePath(cleaned);
      if (!itemPath) continue;
      items.set(itemPath, {
        path: itemPath,
        fileName: baseName(itemPath),
        kind: kindFromPackPath(itemPath) || "mod",
        disabled: /\.disabled$/i.test(itemPath),
        sha1: file.hashes?.sha1 || null,
        sha512: file.hashes?.sha512 || null,
        size: Number(file.fileSize) || null,
        projectId: projectFromUrl(file.downloads?.[0]),
        source: "modrinth",
        name: "",
        version: "",
        fromIndex: true,
      });
    }
    for (const [name, value] of found) {
      if (name === "modrinth.index.json") continue;
      if (!PACK_PATH_RE.test(cleanName(name))) continue;
      const itemPath = safePath(cleanName(name).replace(/^overrides\//, ""));
      if (!itemPath) continue;
      const meta = /\.jar$/i.test(itemPath) ? await readJarMetadata(value.buffer).catch(() => null) : null;
      const previous = items.get(itemPath) || {};
      items.set(itemPath, {
        ...previous,
        path: itemPath,
        fileName: baseName(itemPath),
        kind: kindFromPackPath(itemPath) || previous.kind || "mod",
        disabled: /\.disabled$/i.test(itemPath),
        sha1: hash(value.buffer, "sha1"),
        sha512: hash(value.buffer, "sha512"),
        size: value.buffer.length,
        projectId: previous.projectId || null,
        source: previous.projectId ? "modrinth" : "local",
        name: meta?.name || previous.name || "",
        version: meta?.version || previous.version || "",
        fromIndex: Boolean(previous.fromIndex),
      });
    }
  } else {
    pack = { ...pack, name: originalName.replace(/\.zip$/i, "") };
    for (const [name, value] of found) {
      const cleaned = cleanName(name);
      if (!PACK_PATH_RE.test(cleaned) && !CLIENT_PATH_RE.test(cleaned) && !ROOT_JAR_RE.test(cleaned)) continue;
      const match = cleaned.match(CLIENT_PATH_RE);
      const fileName = match ? match[2] : baseName(cleaned);
      const folder = match ? match[1].toLowerCase() : "mods";
      const itemPath = safePath(`${folder}/${fileName}`);
      if (!itemPath || items.has(itemPath)) continue;
      const meta = /\.jar$/i.test(fileName) ? await readJarMetadata(value.buffer).catch(() => null) : null;
      items.set(itemPath, {
        path: itemPath,
        fileName,
        kind: kindFromPackPath(itemPath) || "mod",
        disabled: /\.disabled$/i.test(fileName),
        sha1: hash(value.buffer, "sha1"),
        sha512: hash(value.buffer, "sha512"),
        size: value.buffer.length,
        projectId: null,
        source: "local",
        name: meta?.name || "",
        version: meta?.version || "",
        fromIndex: false,
      });
    }
  }

  if (!items.size) throw new Error("No mods, resource packs, data packs or shaders were found in this archive.");
  report({ stage: "done", message: `Read ${items.size} project file${items.size === 1 ? "" : "s"}`, percent: 35 });
  return { fileName: originalName, kind, pack, items: [...items.values()] };
}

// Compare the uploaded client inventory with the tracked instance. Hash first,
// then project id, then the file name. Missing and extra are both reported so a
// version jump with a renamed file cannot hide a project.
export async function compareClientPack(instance, inventory) {
  const { rows: mods } = await query("SELECT * FROM mods WHERE instance_id = $1 ORDER BY name", [instance.id]);
  const byProject = new Map();
  const bySha1 = new Map();
  const bySha512 = new Map();
  const byName = new Map();
  const storedCache = new Map();
  const storedHashes = (mod) => {
    if (!mod?.stored_path) return null;
    if (storedCache.has(mod.id)) return storedCache.get(mod.id);
    let value = null;
    const absolute = jarAbsolute(mod.stored_path);
    if (absolute) {
      try {
        const buffer = fs.readFileSync(absolute);
        value = { sha1: hash(buffer, "sha1"), sha512: hash(buffer, "sha512") };
      } catch {}
    }
    storedCache.set(mod.id, value);
    return value;
  };
  for (const mod of mods) {
    if (mod.project_id) byProject.set(String(mod.project_id), mod);
    if (mod.file_sha1) bySha1.set(mod.file_sha1, mod);
    if (mod.file_sha512) bySha512.set(mod.file_sha512, mod);
    const nameKey = normalizeName(mod.file_name);
    if (nameKey) {
      byName.set(nameKey, mod);
      byName.set(`${mod.kind || "mod"}|${nameKey}`, mod);
    }
  }

  const used = new Set();
  const findMod = (item) => {
    const candidates = [];
    if (item.projectId) candidates.push(byProject.get(String(item.projectId)));
    if (item.sha1) candidates.push(bySha1.get(item.sha1));
    if (item.sha512) candidates.push(bySha512.get(item.sha512));
    const nameKey = normalizeName(item.fileName);
    if (nameKey) candidates.push(byName.get(`${item.kind || "mod"}|${nameKey}`) || byName.get(nameKey));
    return candidates.find((mod) => mod && !used.has(mod.id)) || null;
  };

  const rows = [];
  for (const item of inventory.items) {
    const mod = findMod(item);
    if (!mod) {
      rows.push({ status: "extra", kind: item.kind, name: item.name || item.fileName, mod: null, client: clientRow(item) });
      continue;
    }
    used.add(mod.id);
    let hashMatch = (item.sha1 && mod.file_sha1 && item.sha1 === mod.file_sha1)
      || (item.sha512 && mod.file_sha512 && item.sha512 === mod.file_sha512);
    if (!hashMatch) {
      const stored = storedHashes(mod);
      hashMatch = Boolean(stored && (
        (item.sha1 && stored.sha1 === item.sha1)
        || (item.sha512 && stored.sha512 === item.sha512)
      ));
    }
    let status = "ok";
    if (!hashMatch) status = "version";
    else if (Boolean(item.disabled) !== Boolean(mod.disabled)) status = "disabled";
    rows.push({ status, kind: mod.kind || item.kind, name: mod.name, mod, client: clientRow(item) });
  }
  for (const mod of mods) {
    if (!used.has(mod.id)) rows.push({ status: "missing", kind: mod.kind, name: mod.name, mod, client: null });
  }

  rows.sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || a.name.localeCompare(b.name));
  const totals = { missing: 0, version: 0, extra: 0, disabled: 0, ok: 0 };
  for (const row of rows) totals[row.status] += 1;

  const warnings = [];
  if (inventory.kind === "mrpack") {
    if (inventory.pack.mcVersion && instance.mc_version && inventory.pack.mcVersion !== instance.mc_version) {
      warnings.push(`Minecraft version: client ${inventory.pack.mcVersion}, instance ${instance.mc_version}.`);
    }
    if (inventory.pack.loader && instance.loader && inventory.pack.loader !== instance.loader) {
      warnings.push(`Loader: client ${inventory.pack.loader}, instance ${instance.loader}.`);
    } else if (inventory.pack.loaderVersion && instance.loader_version && inventory.pack.loaderVersion !== instance.loader_version) {
      warnings.push(`Loader version: client ${inventory.pack.loaderVersion}, instance ${instance.loader_version}.`);
    }
  }

  return {
    instanceId: instance.id,
    instanceName: instance.name,
    fileName: inventory.fileName,
    kind: inventory.kind,
    pack: inventory.pack,
    rows,
    totals,
    warnings,
  };
}

export async function saveClientCheck(report) {
  await fs.promises.mkdir(CHECK_DIR, { recursive: true });
  const token = crypto.randomUUID();
  const data = { ...report, token, createdAt: new Date().toISOString() };
  await fs.promises.writeFile(path.join(CHECK_DIR, `${token}.json`), JSON.stringify(data));
  cleanupClientChecks().catch(() => {});
  return token;
}

export async function loadClientCheck(token, instanceId) {
  if (!TOKEN_RE.test(String(token || ""))) return null;
  const file = path.join(CHECK_DIR, `${token}.json`);
  try {
    const data = JSON.parse(await fs.promises.readFile(file, "utf8"));
    if (!data || Number(data.instanceId) !== Number(instanceId)) return null;
    if (Date.now() - Date.parse(data.createdAt) > MAX_REPORT_AGE) {
      await fs.promises.rm(file, { force: true });
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function cleanupClientChecks(maxAgeHours = 24 * 7) {
  try {
    const files = await fs.promises.readdir(CHECK_DIR);
    for (const file of files) {
      const full = path.join(CHECK_DIR, file);
      const stat = await fs.promises.stat(full);
      if (Date.now() - stat.mtimeMs > maxAgeHours * 3_600_000) await fs.promises.rm(full, { force: true });
    }
  } catch {}
}

// Build the zip for the files the client must add or replace. Extra client files
// only appear in the manifest because ModWatch cannot remove files remotely.
export async function buildClientUpdateZip(report) {
  const rows = report.rows || [];
  const updateRows = rows.filter((row) => ["missing", "version", "disabled"].includes(row.status) && row.mod?.id);
  const seen = new Set();
  const unique = [];
  for (const row of updateRows) {
    if (seen.has(row.mod.id)) continue;
    seen.add(row.mod.id);
    unique.push(row);
  }
  const ids = unique.map((row) => row.mod.id);
  const { rows: fresh } = ids.length
    ? await query("SELECT * FROM mods WHERE id = ANY($1)", [ids])
    : { rows: [] };
  const byId = new Map(fresh.map((mod) => [mod.id, mod]));

  const zip = new yazl.ZipFile();
  const entries = new Set();
  const notes = [];
  const lines = [
    `Client check for ${report.instanceName || `instance ${report.instanceId}`}`,
    `Uploaded file: ${report.fileName}`,
    `Generated: ${new Date().toISOString()}`,
    "",
    "The files in this zip are the instance versions. Add or replace them on the client.",
    "When a file name changes, remove the old client file after installing the new one.",
    "",
  ];
  if (report.warnings?.length) {
    lines.push("Warnings:");
    for (const warning of report.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  lines.push("Actions:");

  for (const row of rows) {
    if (row.status === "ok") continue;
    if (row.status === "extra") {
      const folder = kindFolder(row.client?.kind || "mod");
      lines.push(`- remove from client: ${folder}/${row.client?.fileName || "file"}`);
      continue;
    }
    const mod = byId.get(row.mod?.id) || row.mod;
    if (!mod) {
      lines.push(`- ${row.status}: ${row.name} (project no longer exists in ModWatch)`);
      continue;
    }
    let stored = mod.stored_path && jarAbsolute(mod.stored_path) ? mod.stored_path : null;
    if (!stored) stored = await ensureStoredJar(mod).catch(() => null);
    const absolute = jarAbsolute(stored);
    if (!absolute) {
      notes.push(mod.name);
      lines.push(`- ${row.status}: ${mod.name} (file unavailable, ${mod.download_url ? "download failed" : "no download URL"})`);
      continue;
    }
    const folder = kindFolder(mod.kind);
    let fileName = baseName(mod.file_name || path.basename(absolute));
    if (!fileName || fileName === "." || fileName === "..") fileName = path.basename(absolute);
    if (mod.disabled) fileName = disabledName(fileName);
    let entry = `${folder}/${fileName}`;
    let suffix = 1;
    while (entries.has(entry)) {
      const extension = path.posix.extname(fileName);
      const stem = fileName.slice(0, fileName.length - extension.length);
      entry = `${folder}/${stem}-${suffix}${extension}`;
      suffix += 1;
    }
    entries.add(entry);
    zip.addFile(absolute, entry);
    const verb = row.status === "missing" ? "add" : row.status === "disabled" ? (mod.disabled ? "disable" : "enable") : "replace";
    lines.push(`- ${verb}: ${entry} (instance ${mod.installed_version || "version unknown"})`);
  }

  lines.push("", `Up to date: ${report.totals?.ok || 0} project(s).`);
  if (notes.length) lines.push(`Files that could not be prepared: ${notes.join(", ")}.`);
  zip.addBuffer(Buffer.from(lines.join("\n"), "utf8"), "client-check.txt");
  zip.end();
  return { zip, filename: `client-check-${report.instanceId}.zip` };
}
