// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { createHmac } from "node:crypto";
import { receive, options } from "./ingress.mjs";
import { Service } from "./service.mjs";

test("acceptance authenticates bytes, filters projections and pins the first destination", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hook-"));
  const service = new Service("webhooks", dir, options);
  t.after(() => {
    service.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const source = {
    id: "release",
    workspace: "/project",
    prompt: "Report",
    destination: "reuse",
    event: "push",
    projection: ["repo.name"],
    filterPath: "branch",
    filterValue: "main",
  };
  const save = (edit) =>
    service.action({
      owner: "alice",
      signIn: "local",
      request: { action: "save", ...source, ...edit },
    });
  save({});
  const raw = JSON.stringify({
    repo: { name: "roam" },
    branch: "main",
    ignored: "omit",
  });
  const send = (
    body = raw,
    id = "abc",
    sign = body,
    secret = "fixture",
    event = "push",
  ) => {
    const req = Readable.from([Buffer.from(body)]);
    Object.assign(req, {
      method: "POST",
      url: "/webhooks/release",
      headers: {
        "x-hub-signature-256":
          "sha256=" + createHmac("sha256", secret).update(sign).digest("hex"),
        "x-github-delivery": id,
        "x-github-event": event,
      },
    });
    return receive(service, req, async () => "fixture");
  };
  assert.equal((await send(raw + " ", "first", raw))[0], 404);
  assert.equal((await send(raw, "first", raw, "rotated"))[0], 404);
  assert.equal((await send(raw, ""))[0], 400);
  assert.equal((await send("{"))[0], 400);
  assert.equal((await send("x".repeat(256 * 1024 + 1)))[0], 413);
  assert.deepEqual(await send(raw.replace("main", "other")), [
    200,
    { status: "ignored" },
  ]);
  const [a, b] = await Promise.all([send(), send()]);
  assert.deepEqual([a[0], b[0]].sort(), [200, 202]);
  assert.equal(a[1].receipt, b[1].receipt);
  assert.equal((await send(raw + " "))[0], 409);
  assert.equal((await send(raw, "redelivery"))[0], 200);
  assert.equal((await send(raw + " ", "redelivery"))[0], 409);
  const queued = () =>
    service.db.prepare("SELECT payload FROM runs").get().payload;
  const original = JSON.parse(queued());
  assert.match(original.prompt, /roam/);
  assert.doesNotMatch(original.prompt, /omit/);
  save({ destination: "fresh", filterValue: "staging" });
  assert.deepEqual(await send(), [200, { receipt: a[1].receipt }]);
  assert.equal(queued(), JSON.stringify(original));
  service.action({
    owner: "alice",
    signIn: "local",
    request: { id: "release", action: "pause" },
  });
  assert.equal(queued(), null);
  assert.equal((await send())[0], 404);
});

test("capture accepts unknown formats without admitting a turn; generic routes verify the configured credential", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "capture-"));
  const service = new Service("webhooks", dir, options);
  const { Captures } = await import("./ingress.mjs");
  service.captures = new Captures();
  t.after(() => {
    service.captures.close();
    service.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = "me",
    secret = "secret-long-enough-for-a-URL-fixture";
  const { path } = service.captures.action(owner, "capture-start");
  const send = (url, headers = {}, body = "<event/>", method = "POST") => {
    const req = Readable.from([Buffer.from(body)]);
    return receive(
      service,
      Object.assign(req, {
        url,
        headers,
        method,
        rawHeaders: Object.entries(headers).flat(),
      }),
      async () => secret,
    );
  };
  assert.equal(
    (
      await send(path + "?token=hidden", {
        "content-type": "application/xml",
        authorization: "private",
        "x-delivery-type": "billing",
      })
    )[0],
    200,
  );
  const [sample] = service.captures.action(owner, "capture-read").deliveries;
  assert.equal(sample.body, "<event/>");
  assert.deepEqual(sample.queryKeys, ["token"]);
  assert.deepEqual(sample.headers, [
    ["content-type", "application/xml"],
    ["authorization", "[redacted]"],
    ["x-delivery-type", "billing"],
  ]);
  assert.deepEqual(
    service.captures.action("other", "capture-read").deliveries,
    [],
  );
  assert.equal(service.db.prepare("SELECT count(*) AS n FROM runs").get().n, 0);
  service.captures.action(owner, "capture-clear");
  assert.equal((await send(path))[0], 404);
  for (const [auth, headers] of [
    ["bearer", { authorization: "Bearer " + secret }],
    ["header", { "x-vendor-key": secret }],
    ["url", {}],
  ]) {
    service.action({
      owner,
      signIn: "local",
      request: {
        action: "save",
        id: auth,
        auth,
        keyHeader: "X-Vendor-Key",
        workspace: "/project",
        prompt: "Report",
        projection: ["state"],
      },
    });
    const url = "/webhooks/" + auth + (auth === "url" ? "/" + secret : "");
    assert.equal(
      (await send("/webhooks/" + auth, {}, '{"state":"ok"}'))[0],
      404,
    );
    const [status, result] = await send(url, headers, '{"state":"ok"}');
    assert.equal(status, 202);
    assert.deepEqual(await send(url, headers, '{"state":"ok"}'), [
      200,
      { receipt: result.receipt },
    ]);
  }
  for (const [format, body, projection] of [
    ["form", "state=some+value", ["state"]],
    ["text", "<update>some value</update>", []],
  ]) {
    service.action({
      owner,
      signIn: "local",
      request: {
        action: "save",
        id: format,
        auth: "bearer",
        format,
        workspace: "/project",
        prompt: "Report",
        projection,
      },
    });
    const [status, { receipt }] = await send(
      "/webhooks/" + format,
      { authorization: "Bearer " + secret },
      body,
    );
    assert.equal(status, 202);
    const row = service.db
      .prepare("SELECT payload FROM runs WHERE id=?")
      .get(receipt);
    assert.match(JSON.parse(row.payload).prompt, /some value/);
  }
});
