import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "./store.mjs";

test("fresh processes keep the conversation snapshot and commit bounded batches atomically", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "roam-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = (workspace, conversation) =>
    new Memory(dir, { owner: "me", workspace, conversation });
  let a = open("alpha", "first");
  assert.equal(a.snapshot(), "");
  a.edit("user", [{ action: "add", content: "metric" }]);
  a.edit("memory", [{ action: "add", content: "😀".repeat(2200) }]);
  assert.throws(
    () => a.edit("memory", [{ action: "add", content: "x" }]),
    /limit/,
  );
  assert.throws(
    () =>
      a.edit("user", [
        { action: "add", content: "temporary" },
        { action: "remove", old_text: "missing" },
      ]),
    /match/,
  );
  a.close();
  a = open("alpha", "first");
  t.after(() => a.close());
  assert.equal(a.snapshot(), "");
  const b = open("beta", "second");
  t.after(() => b.close());
  assert.match(b.snapshot(), /metric/);
  assert.doesNotMatch(b.snapshot(), /😀|temporary/);
  assert.throws(
    () => b.edit("user", [{ action: "remove", old_text: "metric" }], 0),
    /revision/,
  );
  a.edit("user", [{ action: "remove", old_text: "metric" }], 1);
  assert.equal(b.snapshot(), "");
});

test("independent database connections preserve concurrent edits to one owner store", async (t) => {
  const { Worker } = await import("node:worker_threads");
  const { once } = await import("node:events");
  const dir = mkdtempSync(join(tmpdir(), "roam-writers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scope = { owner: "me", workspace: "alpha", conversation: "chat" };
  const store = new Memory(dir, scope);
  t.after(() => store.close());
  const module = new URL("./store.mjs", import.meta.url).href;
  const workers = Array.from({ length: 8 }, (_, id) => {
    const src = `import { Memory } from ${JSON.stringify(module)};
      import {workerData} from "node:worker_threads";
      const store=new Memory(workerData.dir,workerData.scope);
      try {store.edit("user",[{action:"add",content:String(workerData.id)}]);} finally {store.close();}`;
    const worker = new Worker(
      new URL("data:text/javascript," + encodeURIComponent(src)),
      { workerData: { dir, scope, id } },
    );
    return once(worker, "exit").then(([code]) => assert.equal(code, 0));
  });
  await Promise.all(workers);
  const result = store.read("user");
  assert.equal(result.revision, 8);
  assert.deepEqual(result.entries.map((e) => e.text).sort(), [
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
  ]);
});
