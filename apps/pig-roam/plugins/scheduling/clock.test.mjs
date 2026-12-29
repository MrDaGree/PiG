import test from "node:test";
import assert from "node:assert/strict";
import { scheduleClock } from "./clock.mjs";
test("calendar gaps, folds, leap day and restricted weekday OR semantics", () => {
  const next = (cron, after) =>
    new Date(
      scheduleClock({ trigger: "cron", zone: "America/New_York", cron })(
        Date.parse(after),
      ),
    ).toISOString();
  assert.equal(
    next("30 2 * * *", "2026-03-08T05:00Z"),
    "2026-03-09T06:30:00.000Z",
  );
  assert.equal(
    next("30 1 * * *", "2026-11-01T05:30Z"),
    "2026-11-02T06:30:00.000Z",
  );
  assert.equal(
    next("0 0 29 2 *", "2026-01-01T00:00Z"),
    "2028-02-29T05:00:00.000Z",
  );
  assert.equal(
    next("0 0 13 * 5", "2026-12-10T20:00Z"),
    "2026-12-11T05:00:00.000Z",
  );
  assert.equal(
    next("0 0 */1 * 5", "2026-12-11T05:00Z"),
    "2026-12-18T05:00:00.000Z",
  );
  assert.throws(() => next("*/0 * * * *", "2026-01-01"), /range/);
  assert.equal(
    scheduleClock({ trigger: "heartbeat", anchor: 0, minutes: 3 })(181000),
    360000,
  );
});
test("coalescing reports the latest due instant and the exact omitted count", () => {
  const clock = scheduleClock({
    trigger: "cron",
    cron: "30 1 * * *",
    zone: "America/New_York",
  });
  assert.deepEqual(
    clock.due(Date.parse("2026-10-31T05:30Z"), Date.parse("2026-11-03T06:35Z")),
    { scheduled: Date.parse("2026-11-03T06:30Z"), skipped: 3 },
  );
});
