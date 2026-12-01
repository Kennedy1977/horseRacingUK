import { readJsonl, writeJsonAtomic } from "./files.js";

export function validateRaceRecord(record) {
  const errors = [];
  const warnings = [];
  const required = [
    ["record_id", record.record_id],
    ["schema_version", record.schema_version],
    ["meeting.date", record.meeting?.date],
    ["meeting.course", record.meeting?.course],
    ["race.name", record.race?.name]
  ];

  for (const [field, value] of required) {
    if (!value) errors.push(`${field} is required`);
  }
  if (record.jurisdiction !== "GB") errors.push("jurisdiction must be GB");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(record.meeting?.date ?? "")) errors.push("meeting.date must be YYYY-MM-DD");
  if (!Array.isArray(record.runners)) errors.push("runners must be an array");
  if (Array.isArray(record.runners) && record.runners.length === 0) warnings.push("race has no runners");

  for (const [index, runner] of (record.runners ?? []).entries()) {
    if (!runner.horse?.name) errors.push(`runners[${index}].horse.name is required`);
    if (!runner.jockey?.name && runner.position?.status !== "non_runner") warnings.push(`runners[${index}] has no jockey`);
    if (!runner.trainer?.name) warnings.push(`runners[${index}] has no trainer`);
  }

  return { valid: errors.length === 0, errors, warnings };
}

export async function validateDataset(inputPath, reportPath) {
  const records = await readJsonl(inputPath);
  const seen = new Set();
  const results = [];
  let errors = 0;
  let warnings = 0;

  for (const record of records) {
    const result = validateRaceRecord(record);
    if (seen.has(record.record_id)) result.errors.push("duplicate record_id");
    seen.add(record.record_id);
    result.valid = result.errors.length === 0;
    errors += result.errors.length;
    warnings += result.warnings.length;
    if (!result.valid || result.warnings.length) {
      results.push({ record_id: record.record_id, ...result });
    }
  }

  const report = {
    generated_at: new Date().toISOString(),
    input: inputPath,
    records: records.length,
    errors,
    warnings,
    valid: errors === 0,
    findings: results
  };
  if (reportPath) await writeJsonAtomic(reportPath, report);
  return report;
}
