import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export async function ensureDirectory(directory) {
  await mkdir(directory, { recursive: true });
}

export function stableId(...parts) {
  const value = parts.map((part) => String(part ?? "").trim().toLowerCase()).join("|");
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export function safeName(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "unknown";
}

export async function writeJsonAtomic(filePath, value) {
  await ensureDirectory(path.dirname(filePath));
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tempPath, filePath);
}

export async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

export async function readJsonl(filePath) {
  try {
    const body = await readFile(filePath, "utf8");
    return body
      .split("\n")
      .filter(Boolean)
      .map((line, index) => {
        try {
          return JSON.parse(line);
        } catch (error) {
          throw new Error(`${filePath}:${index + 1}: ${error.message}`);
        }
      });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export async function writeJsonlAtomic(filePath, records) {
  await ensureDirectory(path.dirname(filePath));
  const ordered = [...records].sort((a, b) => a.record_id.localeCompare(b.record_id));
  const tempPath = `${filePath}.${process.pid}.tmp`;
  const body = ordered.map((record) => JSON.stringify(record)).join("\n");
  await writeFile(tempPath, body ? `${body}\n` : "", "utf8");
  await rename(tempPath, filePath);
}

export async function appendJsonl(filePath, records) {
  if (!records.length) return;
  await ensureDirectory(path.dirname(filePath));
  await appendFile(filePath, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
}

export async function clearFile(filePath) {
  await ensureDirectory(path.dirname(filePath));
  await writeFile(filePath, "", "utf8");
}

export async function upsertJsonl(filePath, incoming) {
  const records = new Map((await readJsonl(filePath)).map((record) => [record.record_id, record]));
  for (const record of incoming) records.set(record.record_id, record);
  await writeJsonlAtomic(filePath, records.values());
  return records.size;
}

export async function saveRawCapture(root, capture) {
  const date = capture.race_date || capture.fetched_at.slice(0, 10);
  const directory = path.join(root, "raw", safeName(capture.source), date);
  const stem = `${safeName(capture.kind)}-${safeName(capture.source_ref || stableId(capture.url))}`;
  await ensureDirectory(directory);

  const extension = capture.content_type?.includes("json") ? "json" : "html";
  const bodyPath = path.join(directory, `${stem}.${extension}`);
  const metadataPath = path.join(directory, `${stem}.meta.json`);
  await writeFile(bodyPath, capture.body, "utf8");
  await writeJsonAtomic(metadataPath, {
    source: capture.source,
    kind: capture.kind,
    source_ref: capture.source_ref,
    url: capture.url,
    fetched_at: capture.fetched_at,
    content_type: capture.content_type,
    sha256: createHash("sha256").update(capture.body).digest("hex")
  });

  return bodyPath;
}
