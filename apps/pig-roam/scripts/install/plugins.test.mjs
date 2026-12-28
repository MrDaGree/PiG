// Run inside the built coordinator with an isolated HOME and no provider credentials.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test("Roam print turns discover AST Grep and retain Ponytail per conversation", async t => {
  const requests = [];
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, {"Content-Type": "text/event-stream"});
    const delta = {role: "assistant", content: "ok"};
    const call = calls.shift();
    if (call) {
      delta.tool_calls = [{index: 0, id: "call_" + requests.length, type: "function",
        function: {name: call.name, arguments: JSON.stringify(call.args)}}];
      delete delta.content;
    }
    const choice = {index: 0, delta, finish_reason: call ? "tool_calls" : "stop"};
    res.end("data: " + JSON.stringify({choices: [choice]}) + "\n\ndata: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const home = process.env.HOME;
  const agent = join(home, ".pig/agent");
  mkdirSync(agent, {recursive: true});
  // Ordinary auto-discovered extension, with no Roam integration or manifest.
  mkdirSync(join(agent, "extensions"), {recursive: true});
  writeFileSync(join(agent, "extensions", "example.ts"), `
    export default function example(pi) {
      pi.registerTool({
        name: "sample_lookup", label: "Lookup", description: "Find a fixture",
        parameters: {type: "object", properties: {}},
        async execute() { return {content: [{type: "text", text: "fixture-found"}]}; }
      });
    }
  `, {flag: "wx"});
  const fixture = {baseUrl: "http://127.0.0.1:" + server.address().port,
    api: "openai-completions", apiKey: "fixture", models: [{id: "test"}]};
  writeFileSync(join(agent, "models.json"), JSON.stringify({providers: {fixture}}), {flag:"wx"});
  const roam = spawn("pig-roam-entrypoint", ["server", "--host", "127.0.0.1", "--port", "8799", "--cwd", home],
    {stdio: ["ignore", "pipe", "inherit"], timeout: 60000,
      env: {...process.env, PIG_ROAM_SKILLS: "", PIG_ROAM_EXTENSIONS: ""}});
  t.after(() => roam.kill());
  const lines = createInterface({input: roam.stdout});
  let owner;
  for await (const line of lines) {
    if (line.includes(". Open ")) {
      owner = new URL(line.split(". Open ")[1]);
      break;
    }
  }
  assert.ok(owner, "Roam did not issue an owner link");
  const headers = {"Content-Type": "application/json", Origin: owner.origin};
  const login = await fetch(owner, {
    method: "POST", headers, body: JSON.stringify({token: owner.hash.slice(1)}),
  });
  const {token} = await login.json();
  assert.ok(token, "Owner login failed");
  headers.Authorization = "Bearer " + token;
  async function turn(session, prompt) {
    const before = requests.length;
    const response = await fetch(owner.origin + "/api/chat/stream", {
      method: "POST", headers, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({harness: "pig", cwd: home, prompt, model: "fixture/test",
        sessionPath: join(home, session + ".jsonl")}),
    });
    const output = await response.text();
    assert.ok(response.ok && requests.length > before, output.slice(-1200));
    return requests[before];
  }
  function mode(request) {
    return JSON.stringify(request.messages).match(/PONYTAIL MODE ACTIVE — level: (\w+)/)?.[1];
  }
  async function tools(extension) {
    const response = await fetch(owner.origin + "/api/tools", {
      headers, method: extension ? "PUT" : "GET",
      body: extension ? JSON.stringify({extension}) : undefined,
    });
    assert.equal(response.status, 200);
    return (await response.json()).extensions;
  }
  const first = await turn("a", "/ponytail lite");
  assert.equal(mode(first), "lite");
  const ast = (await tools()).find(tool => tool.name === "ast_grep");
  assert.equal(ast.exposure, "codemode");
  assert.equal(ast.enabled, true);
  assert.equal(ast.source, "pi-ast-grep");
  const sample = (await tools()).find(tool => tool.name === "sample_lookup");
  assert.equal(sample.source, "example");
  assert.equal(sample.exposure, "direct");
  assert.ok(first.tools.some(tool => tool.function.name === sample.name));
  await tools({name: sample.name, enabled: false});
  const excluded = await turn("direct", "Check tools");
  assert.ok(!excluded.tools.some(tool => tool.function.name === sample.name));
  await tools({name: sample.name, enabled: true});
  assert.ok((await turn("direct", "Check again")).tools.some(tool => tool.function.name === sample.name));
  assert.equal(mode(await turn("a", "continue")), "lite");
  assert.equal(mode(await turn("b", "hello")), "full");
  assert.equal(mode(await turn("a", "/ponytail off")), undefined);
  assert.equal(mode(await turn("a", "continue")), undefined);
  const review = await turn("b", "/ponytail-review sample.ts");
  assert.ok(JSON.stringify(review.messages).includes("Review a change like the senior developer"));
  const names = first.tools.map(tool => tool.function.name);
  assert.ok(!names.includes("ast_grep"), names.join(", "));
  assert.ok(names.includes("tool_search") && names.includes("codemode"), names.join(", "));
  writeFileSync(join(home, "sample.ts"), "console.log(123456789);", {flag:"wx"});
  calls.push({name: "tool_search", args: {query: "ast_grep"}});
  const code = 'return await tools.ast_grep({pattern:"console.log($MSG)", language:"typescript", paths:["sample.ts"]})';
  calls.push({name: "codemode", args: {code}});
  await turn("c", "Find console calls");
  const results = requests.at(-1).messages.filter(m => m.role === "tool");
  assert.match(JSON.stringify(results[0] ?? null), /ast_grep/);
  assert.match(JSON.stringify(results[1] ?? null), /123456789/);

  async function search(args) {
    const code = "return await tools.ast_grep(" + JSON.stringify({...args, paths: ["sample.ts"]}) + ")";
    calls.push({name: "codemode", args: {code}});
    await turn("c", "Check sample.ts");
    return JSON.stringify(requests.at(-1).messages.filter(m => m.role === "tool").at(-1));
  }
  assert.match(await search({pattern: "console.warn($MSG)", language: "typescript"}), /found 0 matches/);
  const inlineRules = "id: log-call\nlanguage: TypeScript\nrule:\n  pattern: console.log($MSG)";
  assert.match(await search({command: "scan", inlineRules}), /log-call/);
  assert.equal(readFileSync(join(home, "sample.ts"), "utf8"), "console.log(123456789);");
  await tools({name: "ast_grep", enabled: false});
  calls.push({name: "tool_search", args: {query: "ast_grep"}});
  calls.push({name: "codemode", args: {code}});
  await turn("disabled", "Try both discovery and invocation");
  const blocked = requests.at(-1).messages.filter(m => m.role === "tool");
  assert.match(blocked[0].content, /No matching tools/);
  assert.match(blocked[1].content, /Script failed/);
  assert.doesNotMatch(blocked[1].content, /123456789/);
  assert.equal((await tools()).find(tool => tool.name === "ast_grep").enabled, false);
  await tools({name: "ast_grep", enabled: true});
  assert.equal((await tools()).find(tool => tool.name === "ast_grep")?.enabled, true);
  assert.match(await search({pattern: "console.log($MSG)", language: "typescript"}), /123456789/);
  await turn("a", "/ponytail default ultra");
  assert.equal(mode(await turn("fresh", "hello")), "ultra");
  assert.equal(mode(await turn("a", "continue")), undefined);
});
