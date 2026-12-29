// SPDX-License-Identifier: MIT
const minute = 60_000;
const day = 1440 * minute;

function field(source, min, max) {
  const values = new Set();
  for (const part of source.split(",")) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error("Invalid cron field: " + part);
    const [first, last] = match[1].split("-").map(Number);
    const from = match[1] === "*" ? min : first;
    const to =
      match[1] === "*" || (match[2] && last === undefined)
        ? max
        : (last ?? first);
    const step = Number(match[2] ?? 1);
    if (
      from < min ||
      to > max ||
      from > to ||
      !Number.isSafeInteger(step) ||
      step < 1
    )
      throw new Error("Cron field out of range");
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

export function scheduleClock(config) {
  if (config.trigger === "heartbeat") {
    const interval = config.minutes * minute;
    if (
      !Number.isSafeInteger(config.minutes) ||
      config.minutes < 1 ||
      !Number.isSafeInteger(interval) ||
      !Number.isSafeInteger(config.anchor)
    )
      throw new Error("Invalid heartbeat");
    const next = (after) =>
      config.anchor +
      Math.max(1, Math.floor((after - config.anchor) / interval) + 1) *
        interval;
    next.due = (first, now) => {
      const skipped = Math.floor((now - first) / interval);
      return { scheduled: first + skipped * interval, skipped };
    };
    return next;
  }
  if (
    config.trigger !== "cron" ||
    typeof config.cron !== "string" ||
    !config.zone
  )
    throw new Error("Specify a cron expression and time zone");
  const parts = config.cron.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("Expected five cron fields");
  const [minutes, hours, dates, months, weekdays] = parts.map((part, i) =>
    field(part, [0, 0, 1, 1, 0][i], [59, 23, 31, 12, 7][i]),
  );
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: config.zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  function wall(instant) {
    const p = Object.fromEntries(
      formatter.formatToParts(instant).map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  function matchesDay(date) {
    const d = new Date(date);
    if (!months.includes(d.getUTCMonth() + 1)) return false;
    const dom = dates.includes(d.getUTCDate());
    const dow =
      weekdays.includes(d.getUTCDay()) ||
      (d.getUTCDay() === 0 && weekdays.includes(7));
    return parts[2].startsWith("*") || parts[4].startsWith("*")
      ? dom && dow
      : dom || dow;
  }
  const slots = hours.flatMap((hour) =>
    minutes.map((m) => (hour * 60 + m) * minute),
  );
  const midnight = (instant) => Math.floor(wall(instant) / day) * day;
  function offsetsOn(date) {
    return [
      ...new Set(
        [date - day, date, date + day, date + 2 * day].map((t) => wall(t) - t),
      ),
    ];
  }
  function instantAt(target, offsets) {
    if (offsets.length === 1) return target - offsets[0];
    // Keep the first occurrence in a fold. A gap has no matching wall time.
    return Math.min(
      ...offsets
        .map((offset) => target - offset)
        .filter((t) => wall(t) === target),
    );
  }
  const next = (after) => {
    const start = midnight(after);
    for (let date = start; date <= start + day * 366 * 8; date += day) {
      if (!matchesDay(date)) continue;
      const offsets = offsetsOn(date);
      for (const slot of slots) {
        const instant = instantAt(date + slot, offsets);
        if (Number.isFinite(instant) && instant > after) return instant;
      }
    }
    throw new Error("Cron expression has no occurrence within eight years");
  };
  next.due = (first, now) => {
    if (now - first < minute) return { scheduled: first, skipped: 0 };
    let count = 0,
      scheduled = first;
    const start = midnight(first),
      end = midnight(now);
    for (let date = start; date <= end; date += day) {
      if (!matchesDay(date)) continue;
      const offsets = offsetsOn(date);
      if (date > start && date < end && offsets.length === 1) {
        count += slots.length;
        scheduled = date + slots.at(-1) - offsets[0];
        continue;
      }
      for (const slot of slots) {
        const instant = instantAt(date + slot, offsets);
        if (instant >= first && instant <= now) {
          count++;
          scheduled = instant;
        }
      }
    }
    return { scheduled, skipped: Math.max(0, count - 1) };
  };
  return next;
}
