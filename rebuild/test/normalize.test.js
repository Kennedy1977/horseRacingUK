import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeLegacyRace,
  parseDistanceMetres,
  parseFractionalOdds,
  parseLegacyFileName,
  parsePosition,
  parseWeightLbs
} from "../src/core/normalize.js";
import { validateRaceRecord } from "../src/core/validate.js";
import { normalizeApiRace } from "../src/sources/bha-api.js";

test("parses legacy file names into stable dates and courses", () => {
  assert.deepEqual(parseLegacyFileName("race-data-sun31jul2016-chepstow.json"), {
    date: "2016-07-31",
    course: "chepstow"
  });
  assert.equal(parseLegacyFileName("notes.json"), null);
});

test("normalizes racing units and prices", () => {
  assert.equal(parseDistanceMetres("1m 2f 20y"), 2030);
  assert.equal(parseWeightLbs("9st 7lbs"), 133);
  assert.deepEqual(parseFractionalOdds("9/2"), {
    display: "9/2",
    numerator: 9,
    denominator: 2,
    decimal: 5.5,
    implied_probability: 0.181818
  });
  assert.equal(parsePosition("1st").number, 1);
  assert.equal(parsePosition("NR").status, "non_runner");
});

test("normalizes a legacy race without losing participant and handicap fields", () => {
  const record = normalizeLegacyRace({
    meeting: { date: "2016-07-31", course: "Chepstow" },
    sourceFile: "_completed_data/example.json",
    importedAt: "2026-12-01T12:00:00.000Z",
    race: {
      TIME: "2:30PM",
      NAME: "THE EXAMPLE HANDICAP STAKES (CLASS 4)",
      DISTANCE: "7f 16y",
      WINNER: "Example Horse",
      URL: "result/#!/2016/1450/17739/0/",
      details: {
        "Runners:": "9 RUNNERS",
        "Prize Money:": "£8,000.00",
        "Race Going:": "Good",
        "Rating:": "61-80",
        "Min Weight:": "8st 9lbs"
      },
      horses: [{
        POS: "1st",
        "HORSE/JOCKEY": "Example Horse (GB)\nJane Rider\nHandicap Ran Off:75\nBHA Performance Figure: 78",
        "TRAINER/OWNER": "Alex Trainer\nExample Owner",
        "DISTANCES/TIMES": "1m 22.51s",
        SP: "9/2"
      }]
    }
  });

  assert.equal(record.jurisdiction, "GB");
  assert.equal(record.race.handicap, true);
  assert.equal(record.race.minimum_weight_lbs, 121);
  assert.equal(record.runners[0].horse.name, "Example Horse");
  assert.equal(record.runners[0].jockey.name, "Jane Rider");
  assert.equal(record.runners[0].trainer.name, "Alex Trainer");
  assert.equal(record.runners[0].official_rating, 75);
  assert.equal(record.runners[0].performance_figure, 78);
  assert.equal(validateRaceRecord(record).valid, true);
});

test("validation rejects non-GB and incomplete records", () => {
  const result = validateRaceRecord({ jurisdiction: "IE", meeting: {}, race: {}, runners: [] });
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes("jurisdiction must be GB"));
});

test("BHA API records upgrade legacy IDs and retain legacy-only weights", () => {
  const existing = normalizeLegacyRace({
    meeting: { date: "2022-04-30", course: "Uttoxeter" },
    sourceFile: "_completed_data/example.json",
    importedAt: "2026-12-01T12:00:00.000Z",
    race: {
      TIME: "2:53PM",
      NAME: "THE EXAMPLE HANDICAP STEEPLE CHASE (CLASS 3)",
      URL: "result/#!/2022/1635/7783/0/",
      details: {},
      horses: [{
        POS: "1st",
        "HORSE/JOCKEY": "Example Horse (IRE)\nJane Rider",
        "TRAINER/OWNER": "Alex Trainer\nExample Owner",
        "DISTANCES/TIMES": "4m 12.1s",
        SP: "9/2"
      }]
    }
  });
  existing.runners[0].weight_lbs = 154;

  const record = normalizeApiRace({
    fixture: {
      fixtureId: 1635,
      fixtureDate: "2022-04-30",
      courseName: "Uttoxeter",
      fixtureType: "JUMP",
      fixtureSession: "AFTERNOON",
      racingTrackType: "TURF",
      weatherText: "Dry and bright"
    },
    race: {
      yearOfRace: "2022",
      raceId: 7783,
      divisionSequence: 0,
      raceDate: "2022-04-30",
      raceTime: "14:53:00",
      raceName: "THE EXAMPLE HANDICAP STEEPLE CHASE (CLASS 3)",
      distanceText: "2m 4f",
      goingText: "Good",
      raceClass: 3,
      ratingBand: "0-125",
      raceCriteriaRaceType: "JUMP",
      runners: 1,
      prizeAmount: 15000,
      prizeCurrency: "GBP"
    },
    results: [{
      animalId: 42,
      racehorseName: "Example Horse (IRE)",
      jockeyName: "Jane Rider",
      trainerName: "Alex Trainer",
      ownerName: "Example Owner",
      resultFinishPos: 1,
      finalPosition: 1,
      runner: 1,
      ratingChase: 121,
      bettingRatio: "9/2",
      finishTime: "4m 12.1s"
    }],
    rawPath: "raw/example.json",
    collectedAt: "2026-12-01T12:00:00.000Z",
    existing
  });

  assert.equal(record.record_id, existing.record_id);
  assert.equal(record.source.name, "bha_api");
  assert.equal(record.runners[0].horse.name, "Example Horse");
  assert.equal(record.runners[0].horse.country_code, "IRE");
  assert.equal(record.runners[0].weight_lbs, 154);
  assert.equal(record.runners[0].official_rating, 121);
  assert.equal(record.race.handicap, true);
  assert.equal(record.weather.description, "Dry and bright");
  assert.equal(validateRaceRecord(record).valid, true);
});
