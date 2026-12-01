import path from "node:path";
import { access } from "node:fs/promises";
import {
  appendJsonl,
  clearFile,
  readJsonl,
  saveRawCapture,
  stableId,
  writeJsonAtomic,
  writeJsonlAtomic
} from "../core/files.js";
import { cleanText, parseDistanceMetres, parseFractionalOdds, parsePosition } from "../core/normalize.js";

const BHA_RESULTS_URL = "https://www.britishhorseracing.com/racing/results/";
const BHA_API = "https://api09.horseracing.software/bha/v1";
const API_WINDOW_MS = 5 * 60 * 1_000;
const API_WINDOW_REQUESTS = 150;
let apiWindowStartedAt = Date.now();
let apiWindowRequests = 0;

async function resolveBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next conventional location.
    }
  }
  throw new Error("Chrome/Chromium was not found. Set CHROME_PATH to a browser executable.");
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function validateDate(value, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`${name} must be a valid YYYY-MM-DD date`);
  }
}

function monthsBetween(from, to) {
  const cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${to.slice(0, 7)}-01T00:00:00Z`);
  const months = [];
  while (cursor <= end) {
    months.push({ year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1 });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return months;
}

function participant(value) {
  const text = cleanText(value);
  const country = text?.match(/\(([A-Z]{2,3})\)\s*$/)?.[1] ?? null;
  return { name: text?.replace(/\s*\([A-Z]{2,3}\)\s*$/, "") ?? null, country_code: country };
}

function apiSourceRef(year, fixtureId, raceId, divisionSequence) {
  return `result/#!/${year}/${fixtureId}/${raceId}/${divisionSequence}/`;
}

function officialRating(runner, race, fixture) {
  const name = race.raceName ?? "";
  if (/chase|steeple/i.test(name)) return runner.ratingChase ?? null;
  if (/hurdle/i.test(name)) return runner.ratingHurdle ?? null;
  if (fixture.racingTrackType === "ALL_WEATHER") return runner.ratingAwt ?? runner.ratingFlat ?? null;
  return runner.ratingFlat ?? runner.ratingAwt ?? null;
}

function findLegacyRunner(existing, horseName) {
  const target = participant(horseName).name?.toLowerCase();
  return existing?.runners?.find((runner) => runner.horse?.name?.toLowerCase() === target) ?? null;
}

export function normalizeApiRace({ fixture, race, results, rawPath, collectedAt, existing }) {
  const sourceRef = apiSourceRef(race.yearOfRace, fixture.fixtureId, race.raceId, race.divisionSequence);
  const recordId = stableId("bha-legacy", sourceRef);
  const runners = results.map((runner, index) => {
    const prior = findLegacyRunner(existing, runner.racehorseName);
    const status = runner.status === "Non Runner" || runner.runner === 0 ? "NR" :
      runner.finalPosition ?? runner.resultFinishPos ?? runner.nonFinishingCode ?? runner.DNFReason;
    return {
      runner_id: stableId(recordId, participant(runner.racehorseName).name, runner.animalId ?? index),
      cloth_number: runner.clothNumber == null ? null : String(runner.clothNumber),
      draw: Number.isInteger(runner.drawnStall) ? runner.drawnStall : null,
      horse: participant(runner.racehorseName),
      jockey: participant(runner.jockeyName),
      trainer: participant(runner.trainerName),
      owner: participant(runner.ownerName),
      age: Number.isInteger(runner.age) ? runner.age : null,
      sex: cleanText(runner.sex),
      weight_lbs: prior?.weight_lbs ?? null,
      official_rating: officialRating(runner, race, fixture) ?? prior?.official_rating ?? null,
      handicap_code: prior?.handicap_code ?? null,
      performance_figure: runner.performanceFigure ?? prior?.performance_figure ?? null,
      headgear: cleanText(runner.headGearWearingCode),
      position: parsePosition(status),
      beaten_distance: cleanText(runner.resultBtnDistancePFO ?? runner.resultBtnDistance),
      finish_time: cleanText(runner.finishTime ?? runner.positionFinishTimePFO),
      starting_price: parseFractionalOdds(runner.bettingRatio),
      source_ids: {
        horse: runner.animalId ?? null,
        jockey: runner.jockeyId ?? null,
        trainer: runner.trainerId ?? null,
        owner: runner.ownerId ?? null
      }
    };
  });
  const winner = runners.find((runner) => runner.position.number === 1);

  return {
    schema_version: "1.0.0",
    record_type: "race_result",
    record_id: recordId,
    jurisdiction: "GB",
    source: {
      name: "bha_api",
      source_ref: sourceRef,
      source_file: rawPath,
      collected_at: collectedAt,
      normalized_at: new Date().toISOString()
    },
    meeting: {
      meeting_id: stableId("bha-meeting", race.raceDate, fixture.courseName),
      date: race.raceDate,
      course: cleanText(fixture.courseName),
      country_code: "GB",
      fixture_type: cleanText(fixture.fixtureType),
      session: cleanText(fixture.fixtureSession),
      abandoned: Boolean(fixture.abandonedReasonCode)
    },
    race: {
      scheduled_time: cleanText(race.raceTime)?.slice(0, 5) ?? null,
      name: cleanText(race.raceName),
      distance: {
        display: cleanText(race.distanceText ?? race.rawDistanceText),
        metres: parseDistanceMetres(race.distanceText ?? race.rawDistanceText)
      },
      going: cleanText(race.goingText ?? fixture.goingText ?? fixture.going),
      surface: cleanText(fixture.racingTrackType),
      race_class: race.raceClass == null ? null : String(race.raceClass),
      race_type: cleanText(race.raceCriteriaRaceType ?? race.animalType),
      handicap: /handicap/i.test(race.raceName ?? "") || Boolean(cleanText(race.ratingBand)),
      rating_band: cleanText(race.ratingBand),
      age_restriction: cleanText(race.ageLimit),
      rider_type: cleanText(race.riderType),
      minimum_weight_lbs: race.raceCriteriaMinimumWeight || existing?.race?.minimum_weight_lbs || null,
      prize_money: race.prizeAmount == null ? existing?.race?.prize_money ?? null : `${race.prizeCurrency ?? "GBP"} ${race.prizeAmount}`,
      declared_runners: Number.isInteger(race.runners) ? race.runners : results.filter((runner) => runner.runner !== 0).length,
      winner: winner?.horse?.name ?? cleanText(race.winnersDetails?.[0]?.racehorseName) ?? null,
      winning_time: cleanText(race.winTime ?? winner?.finish_time)
    },
    runners,
    weather: cleanText(fixture.weatherText ?? fixture.weather)
      ? { status: "source_report", provider: "bha", description: cleanText(fixture.weatherText ?? fixture.weather) }
      : existing?.weather ?? null
  };
}

async function paceApiWindow() {
  const elapsed = Date.now() - apiWindowStartedAt;
  if (elapsed >= API_WINDOW_MS) {
    apiWindowStartedAt = Date.now();
    apiWindowRequests = 0;
  }
  if (apiWindowRequests >= API_WINDOW_REQUESTS) {
    const waitMs = Math.max(1_000, API_WINDOW_MS - elapsed);
    console.log(`[BHA] planned quota cooldown for ${Math.ceil(waitMs / 1_000)}s`);
    await sleep(waitMs);
    apiWindowStartedAt = Date.now();
    apiWindowRequests = 0;
  }
  apiWindowRequests += 1;
}

async function apiGet(page, url, apiDelayMs, attempts = 6) {
  let response;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    await paceApiWindow();
    response = await page.evaluate(async (requestUrl) => {
      const injector = window.angular?.element(document.body)?.injector();
      if (!injector) throw new Error("BHA Angular client is not available");
      const http = injector.get("$http");
      try {
        const result = await http.get(requestUrl);
        return { status: result.status, data: result.data };
      } catch (error) {
        return {
          status: error.status,
          data: error.data,
          message: error.message,
          retryAfter: typeof error.headers === "function" ? error.headers("retry-after") : null
        };
      }
    }, url);

    if (response.status === 200 && response.data?.success !== false) {
      await sleep(apiDelayMs);
      return response.data;
    }

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === attempts) break;
    const retryAfterMs = Number.parseInt(response.retryAfter, 10) * 1_000;
    const backoffMs = response.status === 429
      ? Math.max(Number.isFinite(retryAfterMs) ? retryAfterMs : 0, API_WINDOW_MS)
      : Math.min(60_000, 10_000 * (2 ** (attempt - 1)));
    console.warn(`[BHA] API ${response.status}; retrying in ${Math.round(backoffMs / 1_000)}s (${attempt}/${attempts})`);
    await sleep(backoffMs);
    if (response.status === 429) {
      apiWindowStartedAt = Date.now();
      apiWindowRequests = 0;
    }
  }

  throw new Error(`BHA API ${response?.status} for ${url}: ${response?.data?.error ?? response?.message ?? "request failed"}`);
}

async function listMonthFixtures(page, year, month, apiDelayMs) {
  // The API includes fixtureYear and fixtureId automatically; explicitly requesting them returns 422.
  const fields = "courseId,courseName,fixtureDate,fixtureType,fixtureSession,abandonedReasonCode,highlightTitle";
  const fixtures = [];
  let pageNumber = 1;
  while (true) {
    const url = `${BHA_API}/fixtures/?fields=${fields}&month=${month}&order=asc&page=${pageNumber}&per_page=100&resultsAvailable=1&year=${year}`;
    const response = await apiGet(page, url, apiDelayMs);
    fixtures.push(...(response.data ?? []));
    if (fixtures.length >= response.total || !(response.data?.length)) return { fixtures, url };
    pageNumber += 1;
  }
}

export async function backfillBhaApi({ from, to, outputRoot, apiDelayMs = 1_000, headless = true, maxMeetings }) {
  validateDate(from, "--from");
  validateDate(to, "--to");
  if (from > to) throw new Error("--from cannot be after --to");
  if (apiDelayMs < 1_000) throw new Error("--api-delay-ms cannot be below 1000; sustained faster runs trigger the source rate limit");

  const outputPath = path.join(outputRoot, "normalized", "races.jsonl");
  const journalPath = path.join(outputRoot, "checkpoints", "bha-api.jsonl");
  const records = new Map((await readJsonl(outputPath)).map((record) => [record.record_id, record]));
  for (const record of await readJsonl(journalPath)) records.set(record.record_id, record);
  const completedRefs = new Set([...records.values()]
    .filter((record) => record.source?.name === "bha_api")
    .map((record) => record.source.source_ref));

  const puppeteer = await import("puppeteer-core");
  const browser = await puppeteer.default.launch({ headless, executablePath: await resolveBrowserExecutable() });
  const page = await browser.newPage();
  await page.setUserAgent("uk-racing-history-rebuild/0.2 (authorised non-commercial historical research)");
  await page.setViewport({ width: 1440, height: 1100 });

  const startedAt = new Date().toISOString();
  const stats = { months_completed: 0, fixtures_attempted: 0, fixtures_completed: 0, races_collected: 0, races_skipped_existing: 0 };
  const failures = [];
  let stop = false;
  try {
    await page.goto(`${BHA_RESULTS_URL}#!?year=${from.slice(0, 4)}&month=${Number(from.slice(5, 7))}`, {
      waitUntil: "networkidle2",
      timeout: 60_000
    });
    await page.waitForFunction(() => Boolean(window.angular?.element(document.body)?.injector()), { timeout: 45_000 });

    for (const { year, month } of monthsBetween(from, to)) {
      if (stop) break;
      console.log(`[BHA] ${year}-${String(month).padStart(2, "0")}: discovering fixtures`);
      let monthListing;
      try {
        monthListing = await listMonthFixtures(page, year, month, apiDelayMs);
      } catch (error) {
        failures.push({ year, month, error: error.message });
        continue;
      }
      const fixtures = monthListing.fixtures.filter((fixture) => fixture.fixtureDate >= from && fixture.fixtureDate <= to);
      await saveRawCapture(outputRoot, {
        source: "bha-api",
        kind: "month-fixtures",
        source_ref: `${year}-${String(month).padStart(2, "0")}`,
        url: monthListing.url,
        fetched_at: new Date().toISOString(),
        content_type: "application/json",
        body: JSON.stringify({ total: fixtures.length, data: fixtures })
      });

      for (const fixtureSummary of fixtures) {
        if (maxMeetings != null && stats.fixtures_attempted >= maxMeetings) {
          stop = true;
          break;
        }
        stats.fixtures_attempted += 1;
        const { fixtureYear, fixtureId } = fixtureSummary;
        try {
          const racesResponse = await apiGet(page, `${BHA_API}/fixtures/${fixtureYear}/${fixtureId}/races`, apiDelayMs);
          const races = racesResponse.data ?? [];
          const missing = races.filter((race) => !completedRefs.has(apiSourceRef(race.yearOfRace, fixtureId, race.raceId, race.divisionSequence)));
          stats.races_skipped_existing += races.length - missing.length;
          if (!missing.length) {
            stats.fixtures_completed += 1;
            continue;
          }

          const fixture = fixtureSummary;
          const raw = { fixture, races, results: {} };
          const collectedAt = new Date().toISOString();
          for (const race of missing) {
            const resultResponse = await apiGet(page, `${BHA_API}/races/${race.yearOfRace}/${race.raceId}/${race.divisionSequence}/results`, apiDelayMs);
            raw.results[`${race.raceId}-${race.divisionSequence}`] = resultResponse.data ?? [];
          }
          const rawPath = await saveRawCapture(outputRoot, {
            source: "bha-api",
            kind: "fixture-results",
            source_ref: `${fixtureYear}-${fixtureId}`,
            url: `${BHA_API}/fixtures/${fixtureYear}/${fixtureId}`,
            fetched_at: collectedAt,
            content_type: "application/json",
            body: JSON.stringify(raw),
            race_date: fixture.fixtureDate
          });
          const normalized = missing.map((race) => {
            const ref = apiSourceRef(race.yearOfRace, fixtureId, race.raceId, race.divisionSequence);
            const id = stableId("bha-legacy", ref);
            return normalizeApiRace({
              fixture,
              race,
              results: raw.results[`${race.raceId}-${race.divisionSequence}`],
              rawPath,
              collectedAt,
              existing: records.get(id)
            });
          });
          await appendJsonl(journalPath, normalized);
          for (const record of normalized) {
            records.set(record.record_id, record);
            completedRefs.add(record.source.source_ref);
          }
          stats.races_collected += normalized.length;
          stats.fixtures_completed += 1;
          if (stats.fixtures_completed % 10 === 0) {
            console.log(`[BHA] fixtures ${stats.fixtures_completed}, races ${stats.races_collected}, failures ${failures.length}`);
          }
        } catch (error) {
          failures.push({ fixture_year: fixtureYear, fixture_id: fixtureId, date: fixtureSummary.fixtureDate, error: error.message });
        }
      }

      await writeJsonlAtomic(outputPath, records.values());
      await clearFile(journalPath);
      stats.months_completed += 1;
      const checkpoint = {
        command: "backfill-bha-api",
        started_at: startedAt,
        checkpointed_at: new Date().toISOString(),
        date_range: { from, to },
        last_month: `${year}-${String(month).padStart(2, "0")}`,
        api_delay_ms: apiDelayMs,
        total_dataset_records: records.size,
        ...stats,
        failures
      };
      await writeJsonAtomic(path.join(outputRoot, "manifests", "bha-api-checkpoint.json"), checkpoint);
    }

    const manifest = {
      command: "backfill-bha-api",
      started_at: startedAt,
      completed_at: new Date().toISOString(),
      date_range: { from, to },
      api_delay_ms: apiDelayMs,
      total_dataset_records: records.size,
      ...stats,
      failures
    };
    await writeJsonAtomic(path.join(outputRoot, "manifests", `bha-api-${Date.now()}.json`), manifest);
    return { ...manifest, output_path: outputPath };
  } finally {
    await browser.close();
  }
}
