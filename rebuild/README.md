# UK Racing Historical Data Rebuild

This directory contains the data-first replacement for the original scraper. It preserves raw source material, writes a versioned normalized dataset, and keeps weather enrichment separate from race-result collection.

## Source policy

- **BHA results:** the collector is disabled unless the operator explicitly confirms that the run is authorised or non-commercial. BHA terms prohibit automated extraction for commercial purposes. Review the current terms before every sustained collection run: <https://www.britishhorseracing.com/terms-conditions/>.
- **Sporting Life:** deliberately unsupported because its current terms expressly prohibit screen scraping and automated data capture.
- **Open-Meteo:** used for historical weather enrichment. Check the usage licence that applies to your deployment: <https://open-meteo.com/en/docs/historical-weather-api>.
- Respect `robots.txt`. The BHA currently specifies a ten-second crawl delay, which is the default here.

Publicly viewable data is not automatically open-licensed data. Do not republish or commercialise collected records without confirming that the relevant rights permit it.

## Dataset layout

```text
var/
  raw/<source>/<date>/         immutable HTML and JSON captures
  normalized/races.jsonl      one canonical record per race
  manifests/                  run metadata and validation reports
  cache/weather/              cached Open-Meteo responses
```

Each normalized race stores source provenance, a stable record ID, meeting/course information, race conditions, runners, participants, handicap information, starting price and result fields. Raw captures remain the audit trail if normalization rules change.

## Install and test

```bash
cd rebuild
npm install
npm test
```

## Import the existing archive

This is the safest first step and does not access the internet:

```bash
npm run import:legacy
npm run validate
```

The importer is idempotent: rerunning it replaces records with the same stable ID rather than duplicating them.

## Collect BHA results

Only run this when the intended use satisfies the current BHA terms or you have permission:

```bash
node src/cli.js scrape-bha \
  --from 2024-04-01 \
  --to 2024-04-30 \
  --output ./var \
  --max-meetings 2 \
  --confirm-authorised-use
```

Remove `--max-meetings` only after checking the raw and normalized output from a small run. The collector reuses one browser, retries transient navigation failures, saves the rendered HTML and captures structured BHA frontend responses without embedding the site's frontend credential.

For a sustained historical update, use the resumable structured-feed collector. It obtains the public frontend session through the BHA results page, preserves a raw JSON bundle per fixture, and journals every completed fixture before updating the canonical file at each month boundary:

```bash
node src/cli.js backfill-bha \
  --from 2012-01-01 \
  --to 2026-11-30 \
  --output ./var \
  --confirm-authorised-use
```

Reruns skip records already collected by this command. Records that originated in the legacy archive keep the same stable IDs and are upgraded in place, with legacy-only fields retained when the current feed does not expose an equivalent.
The structured-feed collector spaces requests by at least one second. If the source reports its sustained rate limit, the command stops cleanly after compacting its recovery journal. Rerun the same command after the source quota resets; already completed races are skipped.

## Add historical weather

Course coordinates are deliberately configuration data so every location can be reviewed. Extend `config/course-coordinates.json`, then run:

```bash
node src/cli.js enrich-weather \
  --input ./var/normalized/races.jsonl \
  --output ./var/normalized/races-weather.jsonl \
  --coordinates ./config/course-coordinates.json
```

Weather is fetched once per course/date and cached. If a course has no coordinates, the race is preserved and receives a `weather.status = "missing_course_coordinates"` marker.

## Commands

```text
import-legacy   Normalize the repository's existing `_completed_data` archive
scrape-bha      Collect rendered BHA result pages and normalize runners
backfill-bha    Resumably collect the structured BHA historical results feed
enrich-weather Add historical Open-Meteo observations
validate        Validate a normalized JSONL dataset and write a report
```

Use `node src/cli.js <command> --help` for command options.
