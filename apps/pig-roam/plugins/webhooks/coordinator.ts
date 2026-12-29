import { local, str, method, defineFacet } from "@pig-roam/app/v1";
import { Service } from "./service.mjs";
import { options, listen, Captures } from "./ingress.mjs";
const service = local("pig-roam.coordinator.webhooks", {
  version: 1,
  params: { dataDir: str() },
  members: { action: method(str(), str()) },
});
// pig additive (D671): serve signed deliveries for the coordinator lifetime.
export default defineFacet((host) =>
  host.serve(service, ({ dataDir }, self) => {
    let worker;
    self.onLive(async (ctx) => {
      worker = new Service("webhooks", dataDir, options);
      worker.captures = new Captures();
      try {
        await listen(worker, ctx.abortSignal);
      } finally {
        worker.captures.close();
        worker.db.close();
        worker = undefined;
      }
    });
    return {
      async action(raw) {
        if (!worker) throw new Error("Webhook listener starting");
        const envelope = JSON.parse(raw);
        if (
          ["capture-start", "capture-read", "capture-clear"].includes(
            envelope.request?.action,
          )
        )
          return JSON.stringify(
            worker.captures.action(envelope.owner, envelope.request.action),
          );
        return JSON.stringify({
          ...(await worker.manage(envelope)),
          port: worker.port,
        });
      },
    };
  }),
);
