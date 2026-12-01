#!/usr/bin/env node
import path from "node:path";
import { parseArgs, requireOption, integerOption, booleanOption } from "./core/args.js";
import { importLegacyBha } from "./importers/legacy-bha.js";
import { scrapeBha } from "./sources/bha-browser.js";
import { backfillBhaApi } from "./sources/bha-api.js";
import { enrichWeather } from "./sources/open-meteo.js";
import { validateDataset } from "./core/validate.js";

const HELP = `
UK racing historical data collector

Commands:
  import-legacy --input DIR --output DIR
  scrape-bha --from YYYY-MM-DD --to YYYY-MM-DD --output DIR --confirm-authorised-use [--max-meetings N] [--crawl-delay-ms N]
  backfill-bha --from YYYY-MM-DD --to YYYY-MM-DD --output DIR --confirm-authorised-use [--max-meetings N] [--api-delay-ms N]
  enrich-weather --input FILE --output FILE --coordinates FILE [--root DIR]
  validate --input FILE [--report FILE]

The BHA scraper will not run without --confirm-authorised-use. Read rebuild/README.md before using it.
`;

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (!command || command === "help" || command === "--help" || booleanOption(options, "help")) {
    console.log(HELP.trim());
    return;
  }

  if (command === "import-legacy") {
    const result = await importLegacyBha({
      inputDirectory: path.resolve(requireOption(options, "input")),
      outputRoot: path.resolve(requireOption(options, "output"))
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "scrape-bha") {
    if (!booleanOption(options, "confirm-authorised-use")) {
      throw new Error("Refusing BHA collection without --confirm-authorised-use. Review the current source terms first.");
    }
    const crawlDelayMs = options["crawl-delay-ms"] ? integerOption(options, "crawl-delay-ms") : 10_000;
    if (crawlDelayMs < 10_000) {
      throw new Error("--crawl-delay-ms cannot be below 10000 because the current BHA robots.txt requests a ten-second delay.");
    }
    const result = await scrapeBha({
      from: requireOption(options, "from"),
      to: requireOption(options, "to"),
      outputRoot: path.resolve(requireOption(options, "output")),
      maxMeetings: options["max-meetings"] ? integerOption(options, "max-meetings") : undefined,
      crawlDelayMs,
      headless: !booleanOption(options, "headed")
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "backfill-bha") {
    if (!booleanOption(options, "confirm-authorised-use")) {
      throw new Error("Refusing BHA collection without --confirm-authorised-use. Review the current source terms first.");
    }
    const result = await backfillBhaApi({
      from: requireOption(options, "from"),
      to: requireOption(options, "to"),
      outputRoot: path.resolve(requireOption(options, "output")),
      maxMeetings: options["max-meetings"] ? integerOption(options, "max-meetings") : undefined,
      apiDelayMs: options["api-delay-ms"] ? integerOption(options, "api-delay-ms") : 1_000,
      headless: !booleanOption(options, "headed")
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "enrich-weather") {
    const outputPath = path.resolve(requireOption(options, "output"));
    const result = await enrichWeather({
      inputPath: path.resolve(requireOption(options, "input")),
      outputPath,
      coordinatesPath: path.resolve(requireOption(options, "coordinates")),
      outputRoot: path.resolve(options.root ?? path.dirname(path.dirname(outputPath)))
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "validate") {
    const inputPath = path.resolve(requireOption(options, "input"));
    const reportPath = path.resolve(options.report ?? path.join(path.dirname(path.dirname(inputPath)), "manifests", "validation.json"));
    const result = await validateDataset(inputPath, reportPath);
    console.log(JSON.stringify(result, null, 2));
    if (!result.valid) process.exitCode = 1;
    return;
  }

  throw new Error(`Unknown command: ${command}\n\n${HELP}`);
}

main().catch((error) => {
  console.error(error.stack ?? error.message);
  process.exitCode = 1;
});
