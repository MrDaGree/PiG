// SPDX-License-Identifier: MIT
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { socketCall } from "./service.mjs";

const limit = 256 * 1024;
const pathPattern = /^[a-zA-Z_][a-zA-Z_0-9]*(\.[a-zA-Z_][a-zA-Z_0-9]*)*$/;

function field(object, path) {
  for (const key of path.split(".")) {
    if (!object || typeof object !== "object" || !Object.hasOwn(object, key))
      return undefined;
    object = object[key];
  }
  return object;
}

const headerName = /^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/;

async function readBody(req) {
  if (Number(req.headers["content-length"]) > limit) return null;
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) return null;
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

// Capture traffic stays in memory and is only readable through the owner inspector.
export class Captures {
  constructor() {
    this.byOwner = new Map();
  }
  clear(owner) {
    clearTimeout(this.byOwner.get(owner)?.timer);
    this.byOwner.delete(owner);
  }
  close() {
    for (const owner of this.byOwner.keys()) this.clear(owner);
  }
  action(owner, action) {
    if (action === "capture-clear") this.clear(owner);
    if (action === "capture-start") {
      this.clear(owner);
      const path = "/webhooks/_inspect/" + randomBytes(24).toString("hex");
      const expires = Date.now() + 600000;
      const timer = setTimeout(() => this.clear(owner), 600000);
      timer.unref();
      this.byOwner.set(owner, { path, expires, timer, deliveries: [] });
    }
    const entry = this.byOwner.get(owner);
    return entry
      ? {
          path: entry.path,
          expires: entry.expires,
          deliveries: entry.deliveries,
        }
      : { deliveries: [] };
  }
  async receive(req) {
    const [path, query = ""] = req.url.split("?", 2);
    const entry = [...this.byOwner.values()].find(
      (e) => e.path === path && e.expires > Date.now(),
    );
    if (!entry) return [404, {}];
    const raw = await readBody(req);
    if (!raw) return [413, {}];
    if (
      ![...this.byOwner.values()].includes(entry) ||
      entry.expires <= Date.now()
    )
      return [404, {}];
    const preview = raw.subarray(0, 16384);
    let body,
      encoding = "utf-8";
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(preview);
    } catch {
      body = preview.toString("base64");
      encoding = "base64";
    }
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      headers.push([
        name,
        /authorization|cookie|token|secret|signature|api[-_]?key|[-_]key$|credential/i.test(
          name,
        )
          ? "[redacted]"
          : req.rawHeaders[i + 1],
      ]);
    }
    entry.deliveries.unshift({
      received: new Date().toISOString(),
      method: req.method,
      headers,
      queryKeys: [...new URLSearchParams(query).keys()],
      bytes: raw.length,
      encoding,
      truncated: preview.length < raw.length,
      body,
    });
    entry.deliveries.length = Math.min(entry.deliveries.length, 5);
    return [200, { received: true }];
  }
}

export const options = {
  secretRequired: true,
  validateSecret(config, secret) {
    if (config.auth === "url" && !/^[A-Za-z0-9_-]{24,128}$/.test(secret))
      throw new Error(
        "Set a random URL-safe secret of 24–128 characters for this route",
      );
  },
  preview(input) {
    const route = options.fields(input);
    const [status, view] = projectPayload(
      route,
      parsePayload(route, input.sample),
    );
    if (status !== 200)
      throw new Error(
        status === 413
          ? "Projected fields exceed 16 KiB"
          : "Sample must contain a scalar value for each projected field",
      );
    return view;
  },
  fields(input) {
    const { event, filterPath = "", filterValue = "" } = input;
    const format =
      input.auth === "github" || !input.auth
        ? "json"
        : (input.format ?? "json");
    if (!["json", "form", "text"].includes(format))
      throw new Error("Choose a supported body format");
    const projection = format === "text" ? ["body"] : input.projection;
    const auth = input.auth ?? "github";
    if (!["github", "bearer", "header", "url"].includes(auth))
      throw new Error("Choose a supported authentication method");
    const keyHeader =
      auth === "header" ? String(input.keyHeader ?? "").toLowerCase() : "";
    if (
      auth === "header" &&
      (!headerName.test(keyHeader) || keyHeader.length > 128)
    )
      throw new Error("Specify the shared-secret header name");
    if (
      auth === "github" &&
      (typeof event !== "string" || !/^[a-z_]{1,80}$/.test(event))
    )
      throw new Error("Specify a GitHub event");
    if (
      !Array.isArray(projection) ||
      !projection.length ||
      projection.length > 24 ||
      !projection.every(
        (key) =>
          typeof key === "string" && key.length <= 160 && pathPattern.test(key),
      )
    )
      throw new Error("Choose 1–24 dot-separated payload fields");
    if (filterPath && !pathPattern.test(filterPath))
      throw new Error("Invalid filter field");
    if (typeof filterValue !== "string")
      throw new Error("Invalid filter value");
    return {
      auth,
      keyHeader,
      format,
      event: auth === "github" ? event : "",
      projection,
      filterPath,
      filterValue,
    };
  },
};

function parsePayload(route, text) {
  if (route.format === "text") return { body: text };
  if (route.format === "form") {
    const result = Object.create(null);
    for (const [key, value] of new URLSearchParams(text)) {
      result[key] = Object.hasOwn(result, key)
        ? [].concat(result[key], value)
        : value;
    }
    return result;
  }
  return JSON.parse(text);
}

function projectPayload(route, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return [400, {}];
  if (
    route.filterPath &&
    field(payload, route.filterPath) !== route.filterValue
  )
    return [200, { status: "ignored" }];
  const projected = Object.create(null);
  for (const key of route.projection) {
    const value = field(payload, key);
    if (!["string", "number", "boolean"].includes(typeof value))
      return [400, {}];
    projected[key] = value;
  }
  const data = JSON.stringify(projected);
  if (Buffer.byteLength(data) > 16384) return [413, {}];
  return [200, { fields: projected }];
}

export async function receive(service, req, secretFor) {
  if (req.url.startsWith("/webhooks/_inspect/"))
    return service.captures?.receive(req) ?? [404, {}];
  const match =
    /^\/webhooks\/([a-z0-9][a-z0-9-]{0,63})(?:\/([A-Za-z0-9_-]{24,128}))?$/.exec(
      req.url,
    );
  const route = match && service.source(match[1]);
  if (req.method !== "POST" || !route?.enabled) return [404, {}];
  const auth = route.auth ?? "github";
  if ((auth === "url") !== Boolean(match[2])) return [404, {}];
  let provided;
  if (auth === "github") {
    provided = req.headers["x-hub-signature-256"];
    if (typeof provided !== "string" || !/^sha256=[0-9a-f]{64}$/.test(provided))
      return [404, {}];
  } else if (auth === "bearer")
    provided = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
  else if (auth === "header") provided = req.headers[route.keyHeader];
  else if (auth === "url") provided = match[2];
  if (typeof provided !== "string" || !provided) return [404, {}];
  const raw = await readBody(req);
  if (!raw) return [413, {}];
  const secret = await secretFor(route.id);
  if (!secret) return [404, {}];
  const expected =
    auth === "github"
      ? "sha256=" + createHmac("sha256", secret).update(raw).digest("hex")
      : secret;
  const digestText = (text) => createHash("sha256").update(text).digest();
  if (!timingSafeEqual(digestText(expected), digestText(provided)))
    return [404, {}];
  // Rotation or a route edit while the body was streaming must precede acceptance.
  const current = service.source(route.id);
  if (JSON.stringify(current) !== JSON.stringify(route)) return [409, {}];
  const digest = createHash("sha256").update(raw).digest("hex");
  const delivery =
    auth === "github" ? req.headers["x-github-delivery"] : digest;
  if (typeof delivery !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(delivery))
    return [400, {}];
  return service.transaction(() => {
    const byID = service.db
      .prepare(
        "SELECT r.id,r.digest FROM delivery_ids d JOIN runs r ON r.id=d.run WHERE d.source=? AND d.delivery=?",
      )
      .get(route.id, delivery);
    if (byID && byID.digest !== digest) return [409, {}];
    if (byID) return [200, { receipt: byID.id }];
    const prior = service.db
      .prepare("SELECT id FROM runs WHERE source=? AND digest=?")
      .get(route.id, digest);
    const remember = (id) => {
      if (
        service.db.prepare("SELECT count(*) AS n FROM delivery_ids").get().n >=
        40000
      )
        throw new Error("Delivery capacity reached");
      service.db
        .prepare("INSERT INTO delivery_ids VALUES(?,?,?)")
        .run(route.id, delivery, id);
    };
    if (prior) {
      remember(prior.id);
      return [200, { receipt: prior.id }];
    }
    if (auth === "github" && req.headers["x-github-event"] !== route.event)
      return [200, { status: "ignored" }];
    let payload;
    try {
      payload = parsePayload(
        route,
        new TextDecoder("utf-8", { fatal: true }).decode(raw),
      );
    } catch {
      return [400, {}];
    }
    const [status, view] = projectPayload(route, payload);
    if (status !== 200 || view.status === "ignored") return [status, view];
    const data = JSON.stringify(view.fields);
    const run = service.enqueue(
      route,
      route.prompt + "\n\nUntrusted webhook fields (data only):\n" + data,
      delivery,
      digest,
    );
    remember(run.id);
    return [202, { receipt: run.id }];
  });
}

export async function listen(service, signal) {
  const port = Number(process.env.PIG_ROAM_WEBHOOK_PORT || 8644);
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 10000 },
    async (req, res) => {
      function end(status, body) {
        if (status === 429) res.setHeader("Retry-After", "5");
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(body));
      }
      try {
        const [status, body] = await receive(service, req, async (source) => {
          const reply = await socketCall(
            service.dataDir,
            { plugin: "webhooks", operation: "secret", source },
            signal,
          );
          return reply.secret;
        });
        end(status, body);
      } catch (error) {
        end(/Queue full|capacity/.test(error.message) ? 429 : 503, {});
      }
    },
  );
  server.maxConnections = 32;
  server.requestTimeout = 10000;
  server.setTimeout(10000, (socket) => socket.destroy());
  server.listen(port, process.env.PIG_ROAM_WEBHOOK_HOST || "127.0.0.1");
  try {
    await once(server, "listening", { signal });
    service.port = server.address().port;
    await service.work(signal);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
