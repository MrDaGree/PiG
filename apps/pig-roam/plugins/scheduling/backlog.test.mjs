// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "./service.mjs";
import { scheduleClock } from "./clock.mjs";

test("a clustered restart claims bounded batches from 10,000 heartbeats", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "roam-clocks-"));
  const service = new Service("scheduling", dir, { clock: scheduleClock });
  t.after(() => {
    service.db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const insert = service.db.prepare("INSERT INTO sources VALUES(?,?,?)");
  const now = Date.now(),
    due = now - 120000;
  service.transaction(() => {
    for (let i = 0; i < 10000; i++) {
      const id = "job-" + i,
        config = {
          id,
          owner: "owner",
          signIn: "grant",
          workspace: "/project",
          prompt: "Brief",
          tools: [],
          binding: id,
          revision: 1,
          destination: "reuse",
          enabled: true,
          trigger: "heartbeat",
          anchor: due - 60000,
          minutes: 1,
        };
      insert.run(id, JSON.stringify(config), due);
    }
  });
  const before = performance.now();
  service.tick(now);
  t.diagnostic(
    "First 200 due claims took " +
      Math.round(performance.now() - before) +
      " ms",
  );
  assert.equal(
    service.db
      .prepare("SELECT count(*) AS n FROM runs WHERE status='queued'")
      .get().n,
    200,
  );
  assert.equal(
    service.db
      .prepare("SELECT count(*) AS n FROM sources WHERE due<=?")
      .get(now).n,
    9800,
  );
  assert.equal(
    JSON.parse(
      service.db.prepare("SELECT result FROM runs LIMIT 1").get().result,
    ).skipped,
    2,
  );
  assert.throws(() => service.tick(now), /Queue full/);
  service.db.prepare("UPDATE runs SET status='succeeded',payload=NULL").run();
  service.tick(now);
  assert.equal(
    service.db.prepare("SELECT count(DISTINCT source) AS n FROM runs").get().n,
    400,
  );
});
