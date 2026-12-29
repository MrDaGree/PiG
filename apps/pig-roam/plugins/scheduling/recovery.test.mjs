// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { once } from "node:events";
import { Service } from "./service.mjs";
import { scheduleClock } from "./clock.mjs";

test("uncertain submissions query admission before replay and recheck later edits", async (t) => {
  const dir = mkdtempSync(
    join(process.platform === "darwin" ? "/tmp" : tmpdir(), "queue-"),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const replies = new Map();
  const server = createServer((socket) => {
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (part) => {
      text += part;
      if (!text.includes("\n")) return;
      const req = JSON.parse(text);
      calls.push([req.trigger, req.operation]);
      socket.end(
        JSON.stringify(
          replies.get(req.trigger) || { error: "unknown admission" },
        ) + "\n",
      );
    });
  });
  server.listen(join(dir, "server.sock"));
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const options = {
    clock: scheduleClock,
    fields: () => ({ trigger: "heartbeat", minutes: 30, anchor: Date.now() }),
  };
  let store = new Service("scheduling", dir, options);
  const action = (request) =>
    store.action({ owner: "test-owner", signIn: "test-sign-in", request });
  function queued(id) {
    action({
      action: "save",
      id,
      workspace: "/project",
      prompt: "Report",
      destination: "reuse",
    });
    return action({ action: "run", id }).id;
  }
  const complete = queued("complete"),
    pending = queued("pending"),
    eligible = queued("eligible");
  store.db.exec("UPDATE runs SET status='submitting'");
  store.db.close();
  store = new Service("scheduling", dir, options);
  t.after(() => store.db.close());
  action({ action: "pause", id: "pending" });
  replies.set(complete, {
    status: "succeeded",
    conversation: "5",
    run: "previous",
  });
  await store.drain(t.signal);
  assert.deepEqual(
    calls.map((row) => row[1]),
    ["status", "status", "status"],
  );
  replies.set(eligible, {
    status: "succeeded",
    conversation: "6",
    run: "admitted-once",
  });
  await store.drain(t.signal);
  assert.deepEqual(
    calls.filter((row) => row[1] === "submit"),
    [[eligible, "submit"]],
  );
  const runs = action({ action: "list" }).runs;
  assert.equal(runs.find((r) => r.id === pending).status, "cancelled");
  assert.equal(runs.find((r) => r.id === complete).run, "previous");
  assert.equal(runs.find((r) => r.id === eligible).run, "admitted-once");
});
