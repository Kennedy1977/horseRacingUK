import path from "node:path";
import { readJson, readJsonl, safeName, writeJsonAtomic, writeJsonlAtomic } from "../core/files.js";
import { courseKey } from "../core/normalize.js";

const HOURLY_FIELDS = [
  "temperature_2m",
  "relative_humidity_2m",
  "precipitation",
  "rain",
  "weather_code",
  "surface_pressure",
  "wind_speed_10m",
  "wind_gusts_10m",
  "soil_moisture_0_to_7cm"
];

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function scheduledHour(value) {
  if (!value) return null;
  const match = String(value).match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3]?.toLowerCase() === "pm" && hour !== 12) hour += 12;
  if (match[3]?.toLowerCase() === "am" && hour === 12) hour = 0;
  return hour;
}

function nearestObservation(payload, date, hour) {
  const times = payload.hourly?.time ?? [];
  if (!times.length) return null;
  const targetHour = hour ?? 14;
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  times.forEach((time, index) => {
    const observedHour = Number(time.slice(11, 13));
    const distance = Math.abs(observedHour - targetHour);
    if (time.startsWith(date) && distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });

  const values = {};
  for (const field of HOURLY_FIELDS) values[field] = payload.hourly?.[field]?.[bestIndex] ?? null;
  return { observed_at_local: times[bestIndex], ...values };
}

async function fetchWeather({ date, coordinates, cachePath }) {
  try {
    return await readJson(cachePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const url = new URL("https://archive-api.open-meteo.com/v1/archive");
  url.searchParams.set("latitude", coordinates.latitude);
  url.searchParams.set("longitude", coordinates.longitude);
  url.searchParams.set("start_date", date);
  url.searchParams.set("end_date", date);
  url.searchParams.set("hourly", HOURLY_FIELDS.join(","));
  url.searchParams.set("timezone", "Europe/London");

  const response = await fetch(url, {
    headers: { "user-agent": "uk-racing-history-rebuild/0.1 (historical research)" }
  });
  if (!response.ok) throw new Error(`Open-Meteo returned ${response.status} for ${date}`);
  const payload = await response.json();
  await writeJsonAtomic(cachePath, payload);
  return payload;
}

export async function enrichWeather({ inputPath, outputPath, coordinatesPath, outputRoot, delayMs = 1000 }) {
  const records = await readJsonl(inputPath);
  const coordinates = await readJson(coordinatesPath);
  const cache = new Map();
  let fetched = 0;
  let missingCoordinates = 0;

  for (const record of records) {
    const key = courseKey(record.meeting.course);
    const location = coordinates[key];
    if (!location) {
      record.weather = { status: "missing_course_coordinates", provider: "open-meteo", course_key: key };
      missingCoordinates += 1;
      continue;
    }

    const date = record.meeting.date;
    const cacheKey = `${key}:${date}`;
    if (!cache.has(cacheKey)) {
      const cachePath = path.join(outputRoot, "cache", "weather", `${date}-${safeName(key)}.json`);
      cache.set(cacheKey, await fetchWeather({ date, coordinates: location, cachePath }));
      fetched += 1;
      if (delayMs) await sleep(delayMs);
    }

    const payload = cache.get(cacheKey);
    record.weather = {
      status: "ok",
      provider: "open-meteo",
      model: payload.generationtime_ms === undefined ? null : "historical-reanalysis",
      latitude: payload.latitude,
      longitude: payload.longitude,
      elevation_metres: payload.elevation,
      timezone: payload.timezone,
      observation: nearestObservation(payload, date, scheduledHour(record.race.scheduled_time))
    };
  }

  await writeJsonlAtomic(outputPath, records);
  return { records: records.length, weather_requests: fetched, missing_course_coordinates: missingCoordinates, output_path: outputPath };
}
