import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDuration } from "../src/lib/format-duration";
import { formatPlaybackTime } from "../src/lib/lesson-playback-tracker";

test("formats minutes and seconds as m:ss", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(44), "0:44");
  assert.equal(formatDuration(184), "3:04");
  assert.equal(formatDuration(3599), "59:59");
});

test("formats hours as h:mm:ss", () => {
  assert.equal(formatDuration(3600), "1:00:00");
  assert.equal(formatDuration(3784), "1:03:04");
  assert.equal(formatDuration(36000), "10:00:00");
});

test("floors fractions and clamps negative, NaN and infinite input", () => {
  assert.equal(formatDuration(59.9), "0:59");
  assert.equal(formatDuration(-5), "0:00");
  assert.equal(formatDuration(Number.NaN), "0:00");
  assert.equal(formatDuration(Number.POSITIVE_INFINITY), "0:00");
});

test("playback time formatting stays compatible", () => {
  for (const s of [0, 44, 754, 3725, -1, Number.NaN]) {
    assert.equal(formatPlaybackTime(s), formatDuration(s));
  }
});
