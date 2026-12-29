// SPDX-License-Identifier: MIT
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const files = {
  memory: ["index.mjs", "store.mjs"],
  scheduling: ["clock.mjs", "service.mjs"],
  webhooks: ["ingress.mjs", "service.mjs"],
};
const source = fileURLToPath(new URL(".", import.meta.url));

// Chord resolves every import inside the installed package. Materialize shared sources as
// ordinary files on every platform, including Git checkouts with symlink support disabled.
export function installPlugin(dataDir, id) {
  if (!Object.hasOwn(files, id))
    throw new Error("Choose memory, scheduling or webhooks");
  const plugins = join(resolve(dataDir), "plugins");
  mkdirSync(plugins, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(plugins, ".install-"));
  const built = join(stage, "package"),
    backup = join(stage, "previous"),
    target = join(plugins, id);
  mkdirSync(built);
  try {
    for (const file of [
      "package.json",
      "server.ts",
      "coordinator.ts",
      "web.ts",
      "ui.ts",
      ...files[id],
    ]) {
      const from = ["ui.ts", "service.mjs"].includes(file) ? ".automation" : id;
      writeFileSync(join(built, file), readFileSync(join(source, from, file)));
    }
    if (existsSync(target)) {
      const existing = JSON.parse(
        readFileSync(join(target, "package.json"), "utf8"),
      );
      if (existing.name !== "@pig-roam/" + id)
        throw new Error("A different package owns " + target);
      renameSync(target, backup);
    }
    try {
      renameSync(built, target);
    } catch (error) {
      if (existsSync(backup)) renameSync(backup, target);
      throw error;
    }
  } finally {
    if (!existsSync(backup) || existsSync(target))
      rmSync(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [dataDir, ...ids] = process.argv.slice(2);
  if (!dataDir || !ids.length)
    throw new Error(
      "Usage: node " +
        basename(process.argv[1]) +
        " <instance-data-directory> memory|scheduling|webhooks ...",
    );
  for (const id of ids) installPlugin(dataDir, id);
  console.log("Installed " + ids.join(", ") + ". Apply plugins in PiG Roam.");
}
