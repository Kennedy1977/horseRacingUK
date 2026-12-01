import path from "node:path";
import { access } from "node:fs/promises";
import { saveRawCapture, stableId, upsertJsonl, writeJsonAtomic } from "../core/files.js";
import { cleanText, parseDistanceMetres, parseFractionalOdds, parsePosition, parseWeightLbs } from "../core/normalize.js";

const BHA_BASE_URL = "https://www.britishhorseracing.com";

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

function monthStarts(from, to) {
  const cursor = new Date(`${from}T00:00:00Z`);
  cursor.setUTCDate(1);
  const end = new Date(`${to}T00:00:00Z`);
  const values = [];
  while (cursor <= end) {
    values.push({ year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1 });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return values;
}

function validateDate(value, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error(`${name} must be a valid YYYY-MM-DD date`);
  }
}

function dateFromText(value, yearHint) {
  const text = cleanText(value);
  if (!text) return null;
  const parsed = new Date(`${text} ${yearHint ?? ""} 12:00:00 GMT`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function field(details, ...names) {
  for (const name of names) {
    const match = Object.entries(details).find(([key]) => key.replace(/:$/, "").toLowerCase() === name.toLowerCase());
    if (match) return cleanText(match[1]);
  }
  return null;
}

function participant(value) {
  const text = cleanText(value);
  const country = text?.match(/\(([A-Z]{2,3})\)\s*$/)?.[1] ?? null;
  return { name: text?.replace(/\s*\([A-Z]{2,3}\)\s*$/, "") ?? null, country_code: country };
}

function normalizeBhaRace(raw, sourceRef, normalizedAt) {
  const recordId = stableId("bha-browser", sourceRef);
  const details = raw.details ?? {};
  return {
    schema_version: "1.0.0",
    record_type: "race_result",
    record_id: recordId,
    jurisdiction: "GB",
    source: {
      name: "bha_browser",
      source_ref: sourceRef,
      source_file: raw.raw_path,
      collected_at: raw.collected_at,
      normalized_at: normalizedAt
    },
    meeting: {
      meeting_id: stableId("bha-meeting", raw.date, raw.course),
      date: raw.date,
      course: cleanText(raw.course),
      country_code: "GB",
      fixture_type: cleanText(raw.fixture_type),
      session: cleanText(raw.session),
      abandoned: false
    },
    race: {
      scheduled_time: cleanText(raw.time),
      name: cleanText(raw.name),
      distance: {
        display: field(details, "Race Distance", "Distance"),
        metres: parseDistanceMetres(field(details, "Race Distance", "Distance"))
      },
      going: field(details, "Race Going", "Going"),
      surface: field(details, "Surface"),
      race_class: cleanText(raw.name)?.match(/\(CLASS\s+([^)]+)\)/i)?.[1] ?? field(details, "Race Class", "Class"),
      race_type: field(details, "Horse Type", "Race Type"),
      handicap: /handicap/i.test(raw.name ?? "") || Boolean(field(details, "Rating")),
      rating_band: field(details, "Rating"),
      age_restriction: field(details, "Horse Age", "Age"),
      rider_type: field(details, "Rider Type"),
      minimum_weight_lbs: parseWeightLbs(field(details, "Min Weight", "Minimum Weight")),
      prize_money: field(details, "Prize Money", "Total Prize Fund"),
      declared_runners: Number.parseInt(field(details, "Runners")?.match(/\d+/)?.[0] ?? "", 10) || null,
      winner: raw.runners?.find((runner) => parsePosition(runner.position).number === 1)?.horse ?? null,
      winning_time: raw.runners?.find((runner) => parsePosition(runner.position).number === 1)?.finish_time ?? null
    },
    runners: (raw.runners ?? []).map((runner, index) => ({
      runner_id: stableId(recordId, runner.horse, index),
      cloth_number: cleanText(runner.cloth_number),
      draw: Number.parseInt(cleanText(runner.draw)?.match(/\d+/)?.[0] ?? "", 10) || null,
      horse: participant(runner.horse),
      jockey: participant(runner.jockey),
      trainer: participant(runner.trainer),
      owner: participant(runner.owner),
      age: Number.parseInt(runner.age, 10) || null,
      sex: cleanText(runner.sex),
      weight_lbs: parseWeightLbs(runner.weight),
      official_rating: Number.parseInt(runner.official_rating, 10) || null,
      handicap_code: null,
      performance_figure: Number.parseInt(runner.performance_figure, 10) || null,
      headgear: cleanText(runner.headgear),
      position: parsePosition(runner.position),
      beaten_distance: cleanText(runner.beaten_distance),
      finish_time: cleanText(runner.finish_time),
      starting_price: parseFractionalOdds(runner.starting_price),
      source_links: runner.links ?? {}
    })),
    weather: raw.weather_report ? { status: "source_report", provider: "bha", description: raw.weather_report } : null
  };
}

async function navigateWithRetry(page, url, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "networkidle2", timeout: 60_000 });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(attempt * 2_000);
    }
  }
  throw new Error(`Failed to load ${url}: ${lastError.message}`);
}

async function renderedFixtureLinks(page) {
  let previous = -1;
  for (let pass = 0; pass < 30; pass += 1) {
    const count = await page.evaluate(() => document.querySelectorAll('#results-list a[href*="/racing/results/fixture-results/"]').length);
    if (count === previous) break;
    previous = count;
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(1_000);
  }

  return page.evaluate(() => {
    const seen = new Set();
    return Array.from(document.querySelectorAll('#results-list a[href*="/racing/results/fixture-results/"]'))
      .map((anchor) => ({
        href: anchor.href,
        dateText: anchor.closest("li")?.querySelector("span.fixture-date")?.textContent?.trim() || null
      }))
      .filter(({ href }) => {
        if (!/fixture-results\/#!?\/\d{4}\/\d+\/?$/.test(href) || seen.has(href)) return false;
        seen.add(href);
        return true;
      });
  });
}

async function extractFixture(page, fixtureUrl, outputRoot, crawlDelayMs, from, to, failures) {
  await navigateWithRetry(page, fixtureUrl);
  await page.waitForFunction(() => document.querySelectorAll("li.table-entry.with-child, li.table-entry").length > 0, { timeout: 45_000 });
  const html = await page.content();
  const collectedAt = new Date().toISOString();
  const fixtureMatch = fixtureUrl.match(/#!?\/(\d{4})\/(\d+)/);
  const fixtureYear = fixtureMatch?.[1];
  const fixtureId = fixtureMatch?.[2];
  const rawPath = await saveRawCapture(outputRoot, {
    source: "bha",
    kind: "fixture",
    source_ref: `${fixtureYear}-${fixtureId}`,
    url: fixtureUrl,
    fetched_at: collectedAt,
    content_type: "text/html",
    body: html
  });

  const fixture = await page.evaluate(() => {
    const text = (element) => element?.textContent?.replace(/\s+/g, " ").trim() || null;
    const course = text(document.querySelector("h2.header-wrap .header-wrap__title span, .header-wrap__title span, .page-title span"));
    const dateText = text(document.querySelector("h2.header-wrap .header-wrap__date, .header-wrap__date"));
    const raceSummaries = Array.from(document.querySelectorAll("#racecard-ui li.table-entry")).map((row) => ({
      url: row.querySelector('a[href*="result/#!/"]')?.href || null,
      time: text(row.querySelector(".time .date")),
      name: text(row.querySelector(".name .inline-field-value")),
      going: text(row.querySelector(".name .bold")),
      distance: text(row.querySelector(".race-distance .inline-field-value")),
      winner: text(row.querySelector(".winner .bold"))
    })).filter((race) => race.url);
    return { course, dateText, raceSummaries };
  });

  const date = dateFromText(fixture.dateText, fixtureYear);
  if (!fixture.course || !date || fixture.raceSummaries.length === 0) {
    throw new Error(`Fixture selectors returned incomplete data for ${fixtureUrl}; raw HTML saved at ${rawPath}`);
  }
  if (date < from || date > to) return [];

  const races = [];
  for (const summary of fixture.raceSummaries) {
    try {
      await sleep(crawlDelayMs);
      await navigateWithRetry(page, summary.url);
      await page.waitForFunction(() => document.querySelectorAll("#raceentries-ui .table-entry").length > 0, { timeout: 45_000 });
      const raceHtml = await page.content();
      const raceRef = summary.url.match(/result\/#!?\/([^?#]+)/)?.[1]?.replace(/\/$/, "") ?? stableId(summary.url);
      const raceRawPath = await saveRawCapture(outputRoot, {
        source: "bha",
        kind: "race",
        source_ref: raceRef,
        url: summary.url,
        fetched_at: new Date().toISOString(),
        content_type: "text/html",
        body: raceHtml,
        race_date: date
      });

      const extracted = await page.evaluate(() => {
        const text = (element) => element?.textContent?.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() || null;
        const link = (root, selector) => root.querySelector(selector)?.href || null;
        const details = {};
        document.querySelectorAll(".race-conditions .info-list .meta-entry").forEach((entry) => {
          const key = text(entry.querySelector(".entry-title"));
          const value = text(entry.querySelector(".entry-body, .fl.inline-field-value"));
          if (key && value) details[key] = value;
        });
        const runners = Array.from(document.querySelectorAll("#raceentries-ui .table-entry")).map((row) => {
          const horseBlock = text(row.querySelector(".table-cell.name .inline-field-value, .table-cell.w30.name .inline-field-value"));
          const trainerBlock = text(row.querySelector(".table-cell.trainer .inline-field-value, .table-cell.w20.trainer .inline-field-value"));
          const horseLines = horseBlock?.split(/\s{2,}|\n/).filter(Boolean) ?? [];
          const trainerLines = trainerBlock?.split(/\s{2,}|\n/).filter(Boolean) ?? [];
          const distanceBlock = text(row.querySelector(".table-cell.distance .inline-field-value, .table-cell.w20.distance .inline-field-value"));
          return {
            position: row.classList.contains("non-runner") ? "NR" : text(row.querySelector(".no-draw .h1, .no-draw .index")),
            cloth_number: text(row.querySelector('[title="Cloth number"]'))?.replace(/^C:/, "") || null,
            draw: text(row.querySelector('[title="Drawn"]'))?.replace(/^D:/, "") || null,
            horse: text(row.querySelector(".table-link--horse")) || horseLines[0] || horseBlock,
            jockey: text(row.querySelector(".table-link--jockey, .jockeyname")) || horseLines[1] || null,
            trainer: text(row.querySelector(".table-link--trainer, .trainername")) || trainerLines[0] || trainerBlock,
            owner: text(row.querySelector(".table-cell.trainer .ownerName, .table-cell.w30.trainer .ownerName")) || trainerLines.slice(1).join(" ") || null,
            age: text(row.querySelector(".age")),
            sex: null,
            weight: text(row.querySelector(".weight")),
            official_rating: text(row.querySelector(".rating")),
            performance_figure: horseBlock?.match(/BHA Performance Figure:\s*(\d+)/i)?.[1] || null,
            headgear: text(row.querySelector(".headgear")),
            beaten_distance: distanceBlock?.split(/(?=\d+m\s+\d|\d+(?:\.\d+)?s)/)[0]?.trim() || null,
            finish_time: distanceBlock?.match(/\d+m\s+\d+(?:\.\d+)?s|\d+(?:\.\d+)?s/i)?.[0] || null,
            starting_price: text(row.querySelector(".sp .inline-field-value, .table-cell.w10 .inline-field-value")),
            links: {
              horse: link(row, ".table-link--horse"),
              jockey: link(row, ".table-link--jockey"),
              trainer: link(row, ".table-link--trainer")
            }
          };
        });
        return {
          time: text(document.querySelector("#race-title-ui .title-highlight, .race-time, .header-wrap__time")),
          name: text(document.querySelector("#race-title-ui .regular, .race-title, .header-wrap__title .race-name"))?.replace(/^\//, "").trim() || null,
          weather_report: text(document.querySelector(".weather, .fixture-weather, .going .entry-body")),
          details,
          runners
        };
      });

      if (!extracted.time || extracted.time === "…" || extracted.time === "...") extracted.time = summary.time;
      extracted.name ||= summary.name;
      extracted.details["Race Distance:"] ||= summary.distance;
      extracted.details["Race Going:"] ||= summary.going;
      if (!extracted.name || extracted.runners.length === 0) {
        throw new Error(`Race selectors returned incomplete data; raw HTML saved at ${raceRawPath}`);
      }
      races.push(normalizeBhaRace({
        ...extracted,
        course: fixture.course,
        date,
        collected_at: collectedAt,
        raw_path: raceRawPath
      }, raceRef, new Date().toISOString()));
    } catch (error) {
      failures.push({ fixture_url: fixtureUrl, race_url: summary.url, error: error.message });
    }
  }
  return races;
}

export async function scrapeBha({ from, to, outputRoot, maxMeetings, crawlDelayMs = 10_000, headless = true }) {
  validateDate(from, "--from");
  validateDate(to, "--to");
  if (from > to) throw new Error("--from cannot be after --to");

  const puppeteer = await import("puppeteer-core");
  const browser = await puppeteer.default.launch({ headless, executablePath: await resolveBrowserExecutable() });
  const page = await browser.newPage();
  await page.setUserAgent("uk-racing-history-rebuild/0.1 (authorised historical research)");
  await page.setViewport({ width: 1440, height: 1100 });
  const structuredResponses = [];

  page.on("response", async (response) => {
    if (!response.url().includes("/bha/v1/") || !response.headers()["content-type"]?.includes("json")) return;
    try {
      const body = await response.text();
      structuredResponses.push({ url: response.url(), body, fetched_at: new Date().toISOString() });
    } catch {
      // A navigation can close a response before it is readable; rendered HTML remains the fallback audit record.
    }
  });

  const runStarted = new Date().toISOString();
  const failures = [];
  const fixtureLinks = new Set();
  try {
    for (const { year, month } of monthStarts(from, to)) {
      const url = `${BHA_BASE_URL}/racing/results/#!?year=${year}&month=${month}`;
      await navigateWithRetry(page, url);
      await page.waitForFunction(() => document.querySelectorAll('#results-list a[href*="/racing/results/fixture-results/"]').length > 0, { timeout: 45_000 });
      for (const link of await renderedFixtureLinks(page)) {
        const fixtureDate = dateFromText(link.dateText, year);
        if (fixtureDate && fixtureDate >= from && fixtureDate <= to) fixtureLinks.add(link.href);
      }
      await sleep(crawlDelayMs);
    }

    const selected = [...fixtureLinks].slice(0, maxMeetings ?? fixtureLinks.size);
    const records = [];
    for (const [index, fixtureUrl] of selected.entries()) {
      try {
        records.push(...await extractFixture(page, fixtureUrl, outputRoot, crawlDelayMs, from, to, failures));
      } catch (error) {
        failures.push({ fixture_url: fixtureUrl, error: error.message });
      }
      if (index < selected.length - 1) await sleep(crawlDelayMs);
    }

    for (const [index, response] of structuredResponses.entries()) {
      await saveRawCapture(outputRoot, {
        source: "bha",
        kind: "frontend-api",
        source_ref: stableId(response.url, index),
        url: response.url,
        fetched_at: response.fetched_at,
        content_type: "application/json",
        body: response.body
      });
    }

    const outputPath = path.join(outputRoot, "normalized", "races.jsonl");
    const totalRecords = await upsertJsonl(outputPath, records);
    const manifest = {
      command: "scrape-bha",
      started_at: runStarted,
      completed_at: new Date().toISOString(),
      date_range: { from, to },
      crawl_delay_ms: crawlDelayMs,
      fixture_links_discovered: fixtureLinks.size,
      fixtures_attempted: selected.length,
      races_collected: records.length,
      total_dataset_records: totalRecords,
      failures
    };
    await writeJsonAtomic(path.join(outputRoot, "manifests", `bha-scrape-${Date.now()}.json`), manifest);
    return { ...manifest, output_path: outputPath };
  } finally {
    await browser.close();
  }
}
