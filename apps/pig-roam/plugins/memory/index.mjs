// SPDX-License-Identifier: MIT
import { join } from "node:path";
import { Memory } from "./store.mjs";

// pig additive (D671): select memory only in private human turns.
export default function memoryExtension(pi) {
  const encoded = process.env.PIG_ROAM_PRIVATE_CONTEXT;
  if (!encoded) return;
  const scope = JSON.parse(encoded);
  const store = new Memory(join(scope.dataDir, "plugin-data", "memory"), scope);
  pi.on("session_shutdown", () => store.close());
  pi.on("before_agent_start", (event) => {
    const block = store.snapshot();
    if (block)
      return {
        systemPrompt: [event.systemPrompt, block].filter(Boolean).join("\n\n"),
      };
  });
  pi.registerTool({
    name: "roam_memory",
    label: "Memory",
    description:
      "Save a requested preference (user) or project fact (memory). Patch or forget an existing entry using a unique old_text.",
    parameters: {
      type: "object",
      required: ["target", "operations"],
      properties: {
        target: { type: "string", enum: ["memory", "user"] },
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "object",
            required: ["action"],
            properties: {
              action: { type: "string", enum: ["add", "patch", "remove"] },
              content: { type: "string" },
              old_text: { type: "string" },
              id: { type: "string" },
            },
          },
        },
      },
    },
    async execute(_id, { target, operations }) {
      try {
        const details = store.edit(target, operations);
        return {
          content: [{ type: "text", text: JSON.stringify(details) }],
          details,
        };
      } catch (error) {
        throw new Error(
          [error.message, error.current && JSON.stringify(error.current)]
            .filter(Boolean)
            .join("\n"),
        );
      }
    },
  });
}
