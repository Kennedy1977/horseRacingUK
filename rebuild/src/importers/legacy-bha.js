import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeLegacyRace, parseLegacyFileName } from "../core/normalize.js";
import { upsertJsonl, writeJsonAtomic } from "../core/files.js";

export async function importLegacyBha({ inputDirectory, outputRoot }) {
  const importedAt = new Date().toISOString();
  const fileNames = (await readdir(inputDirectory)).filter((name) => name.endsWith(".json")).sort();
  const records = [];
  const skipped = [];

  for (const fileName of fileNames) {
    const meeting = parseLegacyFileName(fileName);
    if (!meeting) {
      skipped.push({ file: fileName, reason: "unrecognised_filename" });
      continue;
    }

    const filePath = path.join(inputDirectory, fileName);
    let races;
    try {
      races = JSON.parse(await readFile(filePath, "utf8"));
    } catch (error) {
      skipped.push({ file: fileName, reason: `invalid_json: ${error.message}` });
      continue;
    }

    if (!Array.isArray(races)) {
      skipped.push({ file: fileName, reason: "root_is_not_an_array" });
      continue;
    }

    for (const race of races) {
      records.push(normalizeLegacyRace({
        meeting,
        race,
        sourceFile: path.relative(path.dirname(outputRoot), filePath),
        importedAt
      }));
    }
  }

  const outputPath = path.join(outputRoot, "normalized", "races.jsonl");
  const totalRecords = await upsertJsonl(outputPath, records);
  const manifest = {
    command: "import-legacy",
    started_at: importedAt,
    completed_at: new Date().toISOString(),
    input_directory: inputDirectory,
    files_seen: fileNames.length,
    races_imported: records.length,
    total_dataset_records: totalRecords,
    skipped
  };
  await writeJsonAtomic(path.join(outputRoot, "manifests", `legacy-import-${Date.now()}.json`), manifest);
  return { ...manifest, output_path: outputPath };
}
