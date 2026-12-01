import { stableId } from "./files.js";

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

export function cleanText(value) {
  return String(value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() || null;
}

export function normalizeCourseName(value) {
  return cleanText(String(value ?? "").replace(/_/g, " "))
    ?.replace(/\bpark\b/i, "Park")
    .replace(/\bdowns\b/i, "Downs") ?? null;
}

export function courseKey(value) {
  return normalizeCourseName(value)
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim() ?? "";
}

export function parseLegacyFileName(fileName) {
  const match = fileName.match(/^race-data-[a-z]{3}(\d{1,2})([a-z]{3})(\d{4})-(.+)\.json$/i);
  if (!match) return null;
  const [, day, monthName, year, course] = match;
  const month = MONTHS[monthName.toLowerCase()];
  if (!month) return null;
  return {
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    course: normalizeCourseName(course)
  };
}

export function parseDistanceMetres(value) {
  const text = cleanText(value)?.toLowerCase();
  if (!text) return null;
  const miles = Number.parseInt(text.match(/(\d+)m/)?.[1] ?? "0", 10);
  const furlongs = Number.parseInt(text.match(/(\d+)f/)?.[1] ?? "0", 10);
  const yards = Number.parseInt(text.match(/(\d+)y/)?.[1] ?? "0", 10);
  if (!miles && !furlongs && !yards) return null;
  return Math.round((miles * 1760 + furlongs * 220 + yards) * 0.9144);
}

export function parseWeightLbs(value) {
  const text = cleanText(value)?.toLowerCase();
  if (!text) return null;
  const stone = Number.parseInt(text.match(/(\d+)\s*st/)?.[1] ?? "0", 10);
  const pounds = Number.parseInt(text.match(/(\d+)\s*lb/)?.[1] ?? "0", 10);
  return stone || pounds ? stone * 14 + pounds : null;
}

export function parseFractionalOdds(value) {
  const text = cleanText(value);
  if (!text || text === "--") return null;
  if (/^(evs|evens)$/i.test(text)) {
    return { display: text, numerator: 1, denominator: 1, decimal: 2, implied_probability: 0.5 };
  }
  const match = text.match(/(\d+)\s*\/\s*(\d+)/);
  if (!match) return { display: text, numerator: null, denominator: null, decimal: null, implied_probability: null };
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (!denominator) return null;
  return {
    display: text,
    numerator,
    denominator,
    decimal: Number((1 + numerator / denominator).toFixed(4)),
    implied_probability: Number((denominator / (numerator + denominator)).toFixed(6))
  };
}

export function parsePosition(value) {
  const text = cleanText(value);
  const number = Number.parseInt(text?.match(/^\d+/)?.[0] ?? "", 10);
  return {
    display: text,
    number: Number.isInteger(number) ? number : null,
    status: Number.isInteger(number) ? "finished" : (text?.toLowerCase() === "nr" ? "non_runner" : text?.toLowerCase() ?? null)
  };
}

function splitHorseJockey(value) {
  const lines = String(value ?? "").split("\n").map(cleanText).filter(Boolean);
  const rawHorse = lines[0] ?? null;
  const countryMatch = rawHorse?.match(/\(([A-Z]{2,3})\)\s*$/);
  const horseName = rawHorse?.replace(/\s*\([A-Z]{2,3}\)\s*$/, "") ?? null;
  const handicap = lines.join(" ").match(/Handicap Ran Off:\s*(\d+)/i);
  const currentHandicap = lines.join(" ").match(/Current handicap mark:\s*([A-Z]):\s*(\d+)/i);
  const performance = lines.join(" ").match(/BHA Performance Figure:\s*(\d+)/i);
  return {
    horse: { name: horseName, country_code: countryMatch?.[1] ?? null },
    jockey: { name: lines[1] === "Non Runner" ? null : lines[1] ?? null },
    handicap_mark: handicap ? Number(handicap[1]) : currentHandicap ? Number(currentHandicap[2]) : null,
    handicap_code: currentHandicap?.[1] ?? null,
    performance_figure: performance ? Number(performance[1]) : null
  };
}

export function normalizeLegacyRace({ meeting, race, sourceFile, importedAt }) {
  const details = race.details ?? {};
  const raceSourceRef = cleanText(race.URL) ?? stableId(meeting.date, meeting.course, race.TIME, race.NAME);
  const recordId = stableId("bha-legacy", raceSourceRef);

  return {
    schema_version: "1.0.0",
    record_type: "race_result",
    record_id: recordId,
    jurisdiction: "GB",
    source: {
      name: "bha_legacy_archive",
      source_ref: raceSourceRef,
      source_file: sourceFile,
      collected_at: null,
      normalized_at: importedAt
    },
    meeting: {
      meeting_id: stableId("bha-legacy-meeting", meeting.date, meeting.course),
      date: meeting.date,
      course: meeting.course,
      country_code: "GB",
      fixture_type: null,
      session: null,
      abandoned: false
    },
    race: {
      scheduled_time: cleanText(race.TIME),
      name: cleanText(race.NAME),
      distance: {
        display: cleanText(race.DISTANCE ?? details["Race Distance:"]),
        metres: parseDistanceMetres(race.DISTANCE ?? details["Race Distance:"])
      },
      going: cleanText(details["Race Going:"]),
      surface: null,
      race_class: cleanText(race.NAME)?.match(/\(CLASS\s+([^)]+)\)/i)?.[1] ?? null,
      race_type: cleanText(details["Horse Type:"]),
      handicap: /handicap/i.test(race.NAME ?? "") || Boolean(details["Rating:"]),
      rating_band: cleanText(details["Rating:"]),
      age_restriction: cleanText(details["Horse Age:"]),
      rider_type: cleanText(details["Rider Type:"]),
      minimum_weight_lbs: parseWeightLbs(details["Min Weight:"]),
      prize_money: cleanText(details["Prize Money:"]),
      declared_runners: Number.parseInt(cleanText(details["Runners:"])?.match(/\d+/)?.[0] ?? "", 10) || null,
      winner: cleanText(race.WINNER),
      winning_time: null
    },
    runners: (race.horses ?? []).map((runner, index) => {
      const participants = splitHorseJockey(runner["HORSE/JOCKEY"]);
      const trainerOwner = String(runner["TRAINER/OWNER"] ?? "").split("\n").map(cleanText).filter(Boolean);
      const distanceTimes = String(runner["DISTANCES/TIMES"] ?? "").split("\n").map(cleanText).filter(Boolean);
      const position = parsePosition(runner.POS);
      const time = distanceTimes.find((value) => /\d+m\s+\d+(?:\.\d+)?s|\d+(?:\.\d+)?s/i.test(value)) ?? null;
      const beatenDistance = distanceTimes.find((value) => value !== time) ?? null;
      return {
        runner_id: stableId(recordId, participants.horse.name, index),
        cloth_number: null,
        draw: null,
        horse: participants.horse,
        jockey: participants.jockey,
        trainer: { name: trainerOwner[0] ?? null },
        owner: { name: trainerOwner.slice(1).join(" ") || null },
        age: null,
        sex: null,
        weight_lbs: null,
        official_rating: participants.handicap_mark,
        handicap_code: participants.handicap_code,
        performance_figure: participants.performance_figure,
        headgear: null,
        position,
        beaten_distance: beatenDistance,
        finish_time: time,
        starting_price: parseFractionalOdds(runner.SP)
      };
    }),
    weather: null
  };
}
