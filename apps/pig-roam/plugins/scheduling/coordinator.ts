import { local, str, method, defineFacet } from "@pig-roam/app/v1";
import { Service } from "./service.mjs";
import { scheduleClock } from "./clock.mjs";
const service = local("pig-roam.coordinator.scheduling", {
  version: 1,
  params: { dataDir: str() },
  members: { action: method(str(), str()) },
});
const options = {
  clock: scheduleClock,
  fields(input, prior) {
    const trigger = input.trigger;
    const anchor =
      trigger === "heartbeat" &&
      prior?.trigger === trigger &&
      prior.minutes === input.minutes &&
      prior.enabled
        ? prior.anchor
        : Date.now();
    const fields = {
      trigger,
      anchor,
      minutes: input.minutes,
      zone: input.zone,
      cron: input.cron,
    };
    scheduleClock(fields)(Date.now());
    return fields;
  },
  preview(input) {
    const next = scheduleClock({ ...input, anchor: Date.now() });
    const result = [];
    let after = Date.now();
    for (let i = 0; i < 3; i++) {
      after = next(after);
      result.push(new Date(after).toISOString());
    }
    return result;
  },
};
// pig additive (D671): run an installed scheduler for the coordinator lifetime.
export default defineFacet((host) =>
  host.serve(service, ({ dataDir }, self) => {
    let worker;
    self.onLive(async (ctx) => {
      worker = new Service("scheduling", dataDir, options);
      try {
        await worker.work(ctx.abortSignal);
      } finally {
        worker.db.close();
        worker = undefined;
      }
    });
    return {
      async action(raw) {
        if (!worker) throw new Error("Scheduler starting");
        return JSON.stringify(await worker.manage(JSON.parse(raw)));
      },
    };
  }),
);
