import { local, str, method, defineFacet } from "@pig-roam/app/v1";
import { Memory } from "./store.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
const service = local("pig-roam.coordinator.memory", {
  version: 1,
  params: { dataDir: str() },
  members: { action: method(str(), str()) },
});
export default defineFacet((host) =>
  host.serve(service, ({ dataDir }) => ({
    async action(raw) {
      const { owner, request, workspace, event, conversation } =
        JSON.parse(raw);
      const directory = join(dataDir, "plugin-data", "memory");
      if (event === "conversation-deleted") {
        if (existsSync(join(directory, "memory.sqlite")))
          Memory.dropSnapshot(directory, conversation);
        return "{}";
      }
      const store = new Memory(directory, {
        owner,
        workspace: workspace || "user",
        conversation: "management",
      });
      try {
        switch (request.action) {
          case "list":
            return JSON.stringify(store.read(request.target));
          case "clear":
            return JSON.stringify(
              store.clear(request.target, request.revision),
            );
          case "edit":
            if (!Number.isInteger(request.revision))
              throw new Error("Missing expected revision");
            return JSON.stringify(
              store.edit(request.target, request.operations, request.revision),
            );
          default:
            throw new Error("Unknown memory action");
        }
      } finally {
        store.close();
      }
    },
  })),
);
