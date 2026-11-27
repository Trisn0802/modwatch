import fs from "node:fs";
import path from "node:path";

import { config } from "./config.js";
import { query } from "./db.js";
import { buildExport } from "./export.js";

const API = "https://api.modrinth.com/v2";
const USER_AGENT = "ModWatch/1.0 (+self-hosted)";
const PUBLISH_LOADERS = new Set(["forge", "fabric", "neoforge", "quilt"]);

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function parseProjectInput(raw) {
  const value = String(raw || "").trim();
  if (!value) return { id: null, slug: null };
  const match = value.match(/modrinth\.com\/modpack\/([^/?#]+)/i);
  const slug = match ? decodeURIComponent(match[1]).trim() : null;
  return {
    id: (slug || value).replace(/^\/+|\/+$/g, "").slice(0, 128) || null,
    slug,
  };
}

export function defaultVersionNumber(instance, now = new Date()) {
  const stamp = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = String(instance.pack_version || "").trim();
  const last = String(instance.modrinth_version_number || "").trim();
  if (!base) return stamp;
  const lastBase = last.replace(/-\d{4}$/, "");
  if (!last || base !== lastBase) return base;
  return `${base}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

export function snapshotMods(mods) {
  return mods.map((mod) => ({
    id: mod.id,
    name: mod.name,
    version: mod.installed_version || "",
    file_name: mod.file_name || "",
    sha1: mod.file_sha1 || "",
    source: mod.source || "",
    disabled: Boolean(mod.disabled),
  }));
}

export function changelogFromSnapshot(snapshot, mods) {
  const previous = new Map((Array.isArray(snapshot) ? snapshot : []).map((item) => [item.id, item]));
  const current = new Map(mods.map((mod) => [mod.id, mod]));
  const lines = [];

  for (const mod of mods) {
    const old = previous.get(mod.id);
    if (!old) {
      lines.push(`Added ${mod.name}${mod.installed_version ? ` ${mod.installed_version}` : ""}`);
      continue;
    }
    if (old.version !== (mod.installed_version || "") || old.sha1 !== (mod.file_sha1 || "")) {
      lines.push(`Updated ${mod.name} ${old.version || "?"} -> ${mod.installed_version || "?"}`);
    }
    if (Boolean(old.disabled) !== Boolean(mod.disabled)) {
      lines.push(`${mod.disabled ? "Disabled" : "Enabled"} ${mod.name}`);
    }
  }

  for (const old of Array.isArray(snapshot) ? snapshot : []) {
    if (!current.has(old.id)) lines.push(`Removed ${old.name}`);
  }

  if (!lines.length) {
    return snapshot?.length
      ? "No tracked project changes since the last publish."
      : `First publish with ${mods.length} tracked project${mods.length === 1 ? "" : "s"}.`;
  }
  if (lines.length > 40) {
    return `${lines.slice(0, 40).join("\n")}\nand ${lines.length - 40} more`;
  }
  return lines.join("\n");
}

export function buildVersionPayload(instance, { projectId, versionNumber, changelog }) {
  return {
    name: `${instance.pack_name || instance.name} ${versionNumber}`.trim(),
    version_number: versionNumber,
    changelog: changelog || "",
    dependencies: [],
    game_versions: [instance.mc_version],
    loaders: [instance.loader],
    version_type: "release",
    status: "listed",
    featured: false,
    project_id: projectId,
    file_parts: ["file"],
    primary_file: "file",
  };
}

async function instanceMods(instanceId) {
  const { rows } = await query(
    `SELECT id, name, source, kind, installed_version, file_name, file_sha1, disabled, status
       FROM mods WHERE instance_id = $1 AND status <> 'ignored' ORDER BY name`,
    [instanceId]
  );
  return rows;
}

function externalFor(mods) {
  return mods.filter((mod) => mod.source !== "modrinth" || mod.disabled);
}

export async function getPublishPreview(instance) {
  const mods = await instanceMods(instance.id);
  const external = externalFor(mods);
  const projectRef = instance.modrinth_project_id || "";
  const projectSlug = instance.modrinth_project_slug || "";
  const projectPath = encodeURIComponent(projectSlug || projectRef);
  const credentialsReady = config.modrinthReady;
  const loaderReady = PUBLISH_LOADERS.has(instance.loader);
  const versionReady = Boolean(String(instance.loader_version || "").trim());
  const warnings = [];

  if (!credentialsReady) warnings.push("Set MODRINTH_TOKEN in .env before publishing.");
  if (!projectRef) warnings.push("Add a Modrinth project ID or slug in Edit instance.");
  if (!loaderReady) warnings.push("Only Forge, Fabric, NeoForge and Quilt instances can be published.");
  if (!versionReady) warnings.push("Set the loader version on this instance before publishing.");
  if (external.length) {
    const names = external.slice(0, 5).map((mod) => mod.name).join(", ");
    const more = external.length > 5 ? ` and ${external.length - 5} more` : "";
    warnings.push(
      `${external.length} file${external.length === 1 ? "" : "s"} will be bundled as overrides: ${names}${more}. Modrinth holds the version until their permissions are confirmed.`
    );
  }

  const notes = [];
  if (instance.config_public) {
    notes.push("Config files will be included because public config downloads are on.");
  } else {
    notes.push("Config files are not included. Turn on public config downloads in Edit instance to include them.");
  }

  return {
    ready: Boolean(credentialsReady && projectRef && loaderReady && versionReady),
    projectRef,
    projectSlug,
    projectUrl: projectRef ? `https://modrinth.com/modpack/${projectPath}` : "",
    lastVersion: instance.modrinth_version_number || "",
    lastVersionUrl: instance.modrinth_version_number && projectRef
      ? `https://modrinth.com/modpack/${projectPath}/versions`
      : "",
    publishedAt: instance.modrinth_published_at || null,
    suggestedVersion: defaultVersionNumber(instance),
    changelog: changelogFromSnapshot(instance.modrinth_snapshot, mods),
    modCount: mods.length,
    external,
    externalNames: external.map((mod) => mod.name),
    warnings,
    notes,
    canIncludeFiles: instance.config_public === true,
    includeFiles: instance.config_public === true,
  };
}

async function resolveProject(ref) {
  const response = await fetch(`${API}/project/${encodeURIComponent(ref)}`, {
    headers: { accept: "application/json", "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) {
    throw new Error("The Modrinth project was not found. Check the project ID or slug.");
  }
  if (!response.ok) {
    throw new Error(`Modrinth project lookup failed with ${response.status}.`);
  }
  const project = await response.json();
  if (project.project_type !== "modpack") {
    throw new Error("That Modrinth project is not a modpack project.");
  }
  return project;
}

function apiError(status, body) {
  if (status === 401) return "Modrinth rejected the token. Check MODRINTH_TOKEN and its VERSION_CREATE scope.";
  if (status === 403) return "This Modrinth token cannot publish to that project.";
  if (status === 429) return "Modrinth rate limit reached. Try again in a few minutes.";
  return body?.description || body?.error || `Modrinth returned ${status}.`;
}

export function isValidVersionNumber(value) {
  return /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(String(value || "").trim());
}

export function publishBlockedReason(instance) {
  if (!config.modrinthReady) return "Set MODRINTH_TOKEN in .env before publishing.";
  if (!instance.modrinth_project_id) return "Add a Modrinth project ID or slug in Edit instance.";
  if (!PUBLISH_LOADERS.has(instance.loader)) return "Only Forge, Fabric, NeoForge and Quilt instances can be published.";
  if (!String(instance.loader_version || "").trim()) return "Set the loader version on this instance before publishing.";
  return "";
}

export async function publishToModrinth(instance, { versionNumber, changelog, includeFiles, userId = null, onProgress = () => {} }) {
  const blocked = publishBlockedReason(instance);
  if (blocked) throw new Error(blocked);

  const version = String(versionNumber || "").trim();
  if (!version) throw new Error("Enter a version number.");
  if (!isValidVersionNumber(version)) {
    throw new Error("Use a version number with letters, numbers, dots, dashes or plus signs.");
  }
  if (version === instance.modrinth_version_number) {
    throw new Error("That version number is already the last published version. Use a new one.");
  }

  onProgress({ stage: "project", message: "Checking the Modrinth project", percent: 5 });
  const project = await resolveProject(instance.modrinth_project_id);

  onProgress({ stage: "build", message: "Building the .mrpack", percent: 15 });
  const withFiles = Boolean(includeFiles && instance.config_public);
  const record = await buildExport(instance, { userId, includeFiles: withFiles });
  const absolute = path.join(process.cwd(), "uploads", record.file_path);
  const buffer = await fs.promises.readFile(absolute);

  onProgress({ stage: "upload", message: `Uploading ${formatSize(buffer.length)} to Modrinth`, percent: 45 });
  const payload = buildVersionPayload(instance, { projectId: project.id, versionNumber: version, changelog });
  const form = new FormData();
  form.append("data", JSON.stringify(payload));
  form.append(
    "file",
    new Blob([buffer], { type: "application/x-modrinth-modpack+zip" }),
    `${project.slug}-${version}.mrpack`
  );

  const response = await fetch(`${API}/version`, {
    method: "POST",
    headers: {
      Authorization: config.modrinthToken,
      "user-agent": USER_AGENT,
    },
    body: form,
    signal: AbortSignal.timeout(180_000),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) throw new Error(apiError(response.status, body));
  if (!body?.id) throw new Error("Modrinth accepted the upload but returned no version ID.");

  onProgress({ stage: "record", message: "Saving the published version", percent: 90 });
  const mods = await instanceMods(instance.id);
  await query(
    `UPDATE instances
        SET modrinth_project_id = $2, modrinth_project_slug = $3,
            modrinth_version_id = $4, modrinth_version_number = $5,
            modrinth_published_at = now(), modrinth_snapshot = $6::jsonb
      WHERE id = $1`,
    [
      instance.id,
      project.id,
      project.slug || instance.modrinth_project_slug || null,
      body.id,
      body.version_number || version,
      JSON.stringify(snapshotMods(mods)),
    ]
  );

  const projectUrl = `https://modrinth.com/modpack/${project.slug || project.id}`;
  const versionsUrl = `${projectUrl}/versions`;
  onProgress({
    stage: "done",
    message: `Published ${body.version_number || version} to Modrinth.`,
    percent: 100,
    url: versionsUrl,
    projectUrl,
  });

  return { project, version: body, projectUrl, versionsUrl, counts: record.counts };
}
