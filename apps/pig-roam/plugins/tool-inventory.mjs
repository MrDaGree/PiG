// Report registrations from the same PiG process that runs the turn. Reading
// Settings must never start a second extension host or execute workspace code.
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { randomUUID } from "node:crypto";

export default function toolInventory(pi) {
  const file = process.env.PIG_ROAM_TOOL_INVENTORY;
  if (!file) return;
  pi.on("session_start", () => {
    const tools = [];
    for (const {name, sourceInfo, description, exposure} of pi.getAllTools()) {
      const path = sourceInfo?.path;
      if (!path || path.startsWith("builtin:") || name.startsWith("mcp__")) continue;
      const entry = basename(path, extname(path));
      tools.push({
        name, exposure,
        source: (entry === "index" ? basename(dirname(path)) : entry).slice(0, 100),
        description: (description || "").slice(0, 320),
      });
    }
    // PiG omits excluded registrations. Carry their last metadata through
    // this snapshot so a re-enabled switch survives an immediate reload.
    const excluded = new Set(process.env.PIG_ROAM_EXCLUDED_TOOLS?.split(","));
    if (excluded.size) {
      try {
        for (const previous of JSON.parse(readFileSync(file, "utf8"))) {
          if (excluded.has(previous.name)) tools.push(previous);
        }
      } catch (error) {
        if (error.code !== "ENOENT") console.error("Could not read previous tool inventory:", error.message);
      }
    }
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(tools), {mode: 0o600, flag: "wx"});
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, {force: true});
      console.error("Could not publish PiG tool inventory:", error.message);
    }
  });
}
