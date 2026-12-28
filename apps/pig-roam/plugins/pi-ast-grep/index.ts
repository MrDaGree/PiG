// Read-only ast-grep structural search tool for PiG / Pi compatible agents.
// Ported from pi-ast-grep (MIT) to a self-contained Node extension with no
// dependency on Pi's TypeBox / truncation helpers. The bundled ast-grep binary
// comes from @ast-grep/cli in this package's node_modules.

import { mkdtemp, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_BYTES = 50 * 1024;
const DEFAULT_MAX_LINES = 2000;
const DEFAULT_MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const moduleDir = dirname(fileURLToPath(import.meta.url));

type Command = "run" | "scan";
type Strictness = "cst" | "smart" | "ast" | "relaxed" | "signature";
type JsonMode = "compact" | "stream";

interface AstGrepInput {
  command?: Command;
  pattern?: string;
  kind?: string;
  language?: string;
  paths?: string[];
  globs?: string[];
  config?: string;
  rule?: string;
  inlineRules?: string;
  selector?: string;
  strictness?: Strictness;
  context?: number;
  before?: number;
  after?: number;
  json?: JsonMode;
  maxResults?: number;
  timeoutMs?: number;
  includeRaw?: boolean;
}

interface NormalizedInput {
  command: Command;
  pattern?: string;
  kind?: string;
  language?: string;
  paths: string[];
  globs: string[];
  config?: string;
  rule?: string;
  inlineRules?: string;
  selector?: string;
  strictness?: Strictness;
  context?: number;
  before?: number;
  after?: number;
  json: JsonMode;
  maxResults: number;
  timeoutMs: number;
  includeRaw: boolean;
}

interface ProcessResult {
  command: string;
  args: string[];
  cwd: string;
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

interface AstGrepMatch {
  text?: string;
  file?: string;
  language?: string;
  lines?: string;
  range?: {
    start?: { line: number; column: number; index?: number };
    end?: { line: number; column: number; index?: number };
  };
  metaVariables?: {
    single?: Record<string, { text?: string }>;
    multi?: Record<string, Array<{ text?: string }>>;
  };
  ruleId?: string;
  severity?: string;
  message?: string;
  note?: string | null;
  [key: string]: unknown;
}

interface TruncationResult {
  content: string;
  truncated: boolean;
  totalLines: number;
  outputLines: number;
  totalBytes: number;
  outputBytes: number;
}

const parameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    command: {
      type: "string",
      enum: ["run", "scan"],
      description: 'The ast-grep mode. "run" for ad-hoc structural search (default), "scan" for YAML rules.',
    },
    pattern: {
      type: "string",
      description: "ast-grep pattern for command=run, for example: console.log($A)",
    },
    kind: {
      type: "string",
      description: "AST node kind for command=run, for example: call_expression. Use instead of pattern.",
    },
    language: {
      type: "string",
      description: "Optional ast-grep language, for example ts, tsx, js, python, rust, go.",
    },
    paths: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      description: "Files or directories to search. Defaults to ['.']. A leading @ is stripped.",
    },
    globs: {
      type: "array",
      items: { type: "string" },
      description: "Optional ast-grep --globs include/exclude patterns. Repeat entries are passed separately.",
    },
    config: {
      type: "string",
      description: "Optional sgconfig.yml path, passed as --config before the command.",
    },
    rule: {
      type: "string",
      description: "Rule file path for command=scan, passed as --rule. A leading @ is stripped.",
    },
    inlineRules: {
      type: "string",
      description: "Inline ast-grep rule YAML for command=scan, passed as --inline-rules.",
    },
    selector: {
      type: "string",
      description: "Optional selector AST kind for command=run.",
    },
    strictness: {
      type: "string",
      enum: ["cst", "smart", "ast", "relaxed", "signature"],
      description: "Optional ast-grep pattern strictness for command=run.",
    },
    context: {
      type: "integer",
      minimum: 0,
      maximum: 20,
      description: "Context lines around each run-mode match. Mutually exclusive with before/after.",
    },
    before: {
      type: "integer",
      minimum: 0,
      maximum: 20,
      description: "Lines before each run-mode match.",
    },
    after: {
      type: "integer",
      minimum: 0,
      maximum: 20,
      description: "Lines after each run-mode match.",
    },
    json: {
      type: "string",
      enum: ["compact", "stream"],
      description: "ast-grep JSON output mode. Defaults to compact.",
    },
    maxResults: {
      type: "integer",
      minimum: 0,
      maximum: 1000,
      description: "Maximum number of matches included in the LLM-visible summary. Defaults to 200.",
    },
    timeoutMs: {
      type: "integer",
      minimum: 1000,
      maximum: 300000,
      description: "Subprocess timeout in milliseconds. Defaults to 30000.",
    },
    includeRaw: {
      type: "boolean",
      description: "Append raw ast-grep JSON to the result. Defaults to false; output is still truncated.",
    },
  },
};

function cleanOptionalString(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} must not be empty when provided.`);
  return trimmed;
}

function cleanPathLike(value: string | undefined, field: string): string | undefined {
  const cleaned = cleanOptionalString(value, field);
  if (cleaned === undefined) return undefined;
  const stripped = cleaned.startsWith("@") ? cleaned.slice(1).trim() : cleaned;
  if (!stripped) throw new Error(`${field} must not be empty after stripping a leading @.`);
  return stripped;
}

function cleanPaths(paths: string[] | undefined): string[] {
  if (!paths || paths.length === 0) return ["."];
  return paths.map((path, index) => cleanPathLike(path, `paths[${index}]`) ?? ".");
}

function cleanGlobs(globs: string[] | undefined): string[] {
  if (!globs) return [];
  return globs.map((glob, index) => cleanOptionalString(glob, `globs[${index}]`)!);
}

function normalizeInput(params: AstGrepInput = {}): NormalizedInput {
  const command: Command = params.command ?? "run";
  const pattern = cleanOptionalString(params.pattern, "pattern");
  const kind = cleanOptionalString(params.kind, "kind");
  const language = cleanOptionalString(params.language, "language");
  const selector = cleanOptionalString(params.selector, "selector");
  const config = cleanPathLike(params.config, "config");
  const rule = cleanPathLike(params.rule, "rule");
  const inlineRules = cleanOptionalString(params.inlineRules, "inlineRules");

  if (command === "run") {
    if (!pattern && !kind) throw new Error("command=run requires either pattern or kind.");
    if (pattern && kind) throw new Error("command=run accepts pattern or kind, not both.");
    if (rule || inlineRules) throw new Error("rule and inlineRules are only valid with command=scan.");
  } else {
    if (
      pattern ||
      kind ||
      language ||
      selector ||
      params.strictness ||
      params.context !== undefined ||
      params.before !== undefined ||
      params.after !== undefined
    ) {
      throw new Error(
        "pattern, kind, language, selector, strictness, context, before, and after are only valid with command=run.",
      );
    }
  }

  if (params.context !== undefined && (params.before !== undefined || params.after !== undefined)) {
    throw new Error("context is mutually exclusive with before/after.");
  }

  return {
    command,
    pattern,
    kind,
    language,
    paths: cleanPaths(params.paths),
    globs: cleanGlobs(params.globs),
    config,
    rule,
    inlineRules,
    selector,
    strictness: params.strictness,
    context: params.context,
    before: params.before,
    after: params.after,
    json: params.json ?? "compact",
    maxResults: params.maxResults ?? 200,
    timeoutMs: params.timeoutMs ?? 30_000,
    includeRaw: params.includeRaw ?? false,
  };
}

function buildArgs(input: NormalizedInput): string[] {
  const args: string[] = [];
  if (input.config) args.push("--config", input.config);
  args.push(input.command);
  args.push(`--json=${input.json}`);
  for (const glob of input.globs) args.push("--globs", glob);

  if (input.command === "run") {
    if (input.pattern) args.push("--pattern", input.pattern);
    if (input.kind) args.push("--kind", input.kind);
    if (input.language) args.push("--lang", input.language);
    if (input.selector) args.push("--selector", input.selector);
    if (input.strictness) args.push("--strictness", input.strictness);
    if (input.context !== undefined) args.push("--context", String(input.context));
    if (input.before !== undefined) args.push("--before", String(input.before));
    if (input.after !== undefined) args.push("--after", String(input.after));
  } else {
    if (input.rule) args.push("--rule", input.rule);
    if (input.inlineRules) args.push("--inline-rules", input.inlineRules);
  }
  args.push(...input.paths);
  return args;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=@%+-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function formatCommand(command: string, args: string[]): string {
  return [command, ...args].map(shellQuote).join(" ");
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; signal?: AbortSignal; maxCaptureBytes?: number },
): Promise<ProcessResult> {
  const maxCaptureBytes = options.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES;
  return new Promise<ProcessResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let overflowed = false;
    let exited = false;
    let sigkillTimer: NodeJS.Timeout | undefined;

    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const cleanup = () => {
      clearTimeout(timeout);
      if (sigkillTimer) clearTimeout(sigkillTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const terminate = () => {
      if (exited) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore kill races
      }
      sigkillTimer = setTimeout(() => {
        if (exited) return;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore kill races
        }
      }, 1000);
      sigkillTimer.unref();
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs);
    timeout.unref();

    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes + stderrBytes > maxCaptureBytes) {
        overflowed = true;
        terminate();
        return;
      }
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderrBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes + stderrBytes > maxCaptureBytes) {
        overflowed = true;
        terminate();
        return;
      }
      stderr += chunk;
    });

    child.on("error", (error) => {
      fail(
        new Error(
          `Failed to start ast-grep. Rebuild the coordinator image to restore the bundled CLI. Cause: ${error.message}`,
        ),
      );
    });

    child.on("close", (code, signal) => {
      exited = true;
      if (settled) return;
      settled = true;
      cleanup();
      if (overflowed) {
        reject(
          new Error(
            `ast-grep output exceeded ${maxCaptureBytes} bytes; narrow the paths/globs or lower maxResults.`,
          ),
        );
        return;
      }
      resolve({
        command,
        args,
        cwd: options.cwd,
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        aborted,
      });
    });
  });
}

function parseAstGrepJson(stdout: string, mode: JsonMode): AstGrepMatch[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  if (mode === "stream") {
    return trimmed
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .flatMap((line) => normalizeParsed(JSON.parse(line)));
  }
  return normalizeParsed(JSON.parse(trimmed));
}

function normalizeParsed(parsed: unknown): AstGrepMatch[] {
  if (Array.isArray(parsed)) return parsed as AstGrepMatch[];
  if (parsed && typeof parsed === "object") return [parsed as AstGrepMatch];
  throw new Error("ast-grep JSON output was not an object or array.");
}

function truncateLine(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const suffix = "... [truncated]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let out = "";
  let bytes = 0;
  for (const ch of value) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > budget) break;
    out += ch;
    bytes += size;
  }
  return out + suffix;
}

function oneLine(value: string | undefined, maxBytes = 240): string {
  if (!value) return "";
  const compact = value.replace(/\s+/g, " ").trim();
  return truncateLine(compact, maxBytes);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function truncateHead(content: string, limits: { maxBytes: number; maxLines: number }): TruncationResult {
  const totalLines = content ? content.split(/\r?\n/).length : 0;
  const totalBytes = Buffer.byteLength(content, "utf8");
  if (totalLines <= limits.maxLines && totalBytes <= limits.maxBytes) {
    return {
      content,
      truncated: false,
      totalLines,
      outputLines: totalLines,
      totalBytes,
      outputBytes: totalBytes,
    };
  }

  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    if (kept.length >= limits.maxLines) break;
    const add = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + add > limits.maxBytes) break;
    kept.push(line);
    bytes += add;
  }
  const out = kept.join("\n");
  return {
    content: out,
    truncated: true,
    totalLines,
    outputLines: kept.length,
    totalBytes,
    outputBytes: Buffer.byteLength(out, "utf8"),
  };
}

function truncateDiagnostic(text: string | undefined): string | undefined {
  if (!text?.trim()) return undefined;
  const truncation = truncateHead(text.trim(), { maxBytes: 8 * 1024, maxLines: 200 });
  return truncation.truncated ? `${truncation.content}\n[stderr truncated]` : truncation.content;
}

function formatLocation(match: AstGrepMatch): string {
  const file = match.file ?? "<unknown>";
  const start = match.range?.start;
  if (!start) return file;
  return `${file}:${start.line + 1}:${start.column + 1}`;
}

function formatMetaVariables(match: AstGrepMatch): string[] {
  const lines: string[] = [];
  const single = match.metaVariables?.single ?? {};
  const names = Object.keys(single).sort().slice(0, 5);
  if (names.length === 0) return lines;
  const rendered = names.map((name) => `$${name}=${oneLine(single[name]?.text, 120)}`);
  const more = Object.keys(single).length > names.length ? `, +${Object.keys(single).length - names.length} more` : "";
  lines.push(`   metavars: ${rendered.join(", ")}${more}`);
  return lines;
}

function formatMatchSummary(input: NormalizedInput, matches: AstGrepMatch[]): { text: string; shownCount: number } {
  const maxResults = Math.max(0, input.maxResults);
  const shown = matches.slice(0, maxResults);
  const lines: string[] = [];
  const omitted = Math.max(0, matches.length - shown.length);
  lines.push(`ast_grep ${input.command} found ${matches.length} match${matches.length === 1 ? "" : "es"}.`);
  if (shown.length > 0) {
    lines.push(`Showing ${shown.length}${omitted ? `; ${omitted} omitted by maxResults=${maxResults}` : ""}.`);
  }
  for (let index = 0; index < shown.length; index += 1) {
    const match = shown[index]!;
    const rule = match.ruleId ? ` [${match.ruleId}${match.severity ? `/${match.severity}` : ""}]` : "";
    const language = match.language ? ` (${match.language})` : "";
    lines.push(`${index + 1}. ${formatLocation(match)}${language}${rule}`);
    if (match.message) lines.push(`   message: ${oneLine(match.message, 240)}`);
    const code = oneLine(match.lines ?? match.text, 260);
    if (code) lines.push(`   code: ${code}`);
    lines.push(...formatMetaVariables(match));
  }
  return { text: lines.join("\n"), shownCount: shown.length };
}

async function writeTempOutput(text: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-ast-grep-"));
  const file = join(dir, "output.txt");
  await writeFile(file, text, "utf8");
  return file;
}

function shouldTreatExitCodeAsSuccess(result: ProcessResult, matches: AstGrepMatch[]): boolean {
  if (result.timedOut || result.aborted) return false;
  if (result.code === 0) return true;
  const stdout = result.stdout.trim();
  return (
    result.code === 1 &&
    matches.length === 0 &&
    !result.stderr.trim() &&
    (stdout === "[]" || stdout === "")
  );
}

function buildCliFailureMessage(result: ProcessResult): string {
  if (result.aborted) return "ast-grep was cancelled.";
  if (result.timedOut) return "ast-grep timed out.";
  const stderr = truncateDiagnostic(result.stderr) ?? "<empty stderr>";
  const stdout = truncateDiagnostic(result.stdout) ?? "<empty stdout>";
  return `ast-grep failed with exit code ${result.code ?? "null"}${result.signal ? ` (${result.signal})` : ""}.\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`;
}

async function buildToolResult(
  input: NormalizedInput,
  args: string[],
  result: ProcessResult,
  matches: AstGrepMatch[],
) {
  const summary = formatMatchSummary(input, matches);
  let fullText = summary.text;
  if (input.includeRaw) {
    fullText += `\n\nRaw ast-grep JSON:\n${result.stdout.trim() || "[]"}`;
  }
  const truncation = truncateHead(fullText, { maxBytes: DEFAULT_MAX_BYTES, maxLines: DEFAULT_MAX_LINES });
  let resultText = truncation.content;
  const details: Record<string, unknown> = {
    command: input.command,
    argv: args,
    cwd: result.cwd,
    exitCode: result.code,
    exitSignal: result.signal,
    resultCount: matches.length,
    shownCount: summary.shownCount,
    jsonMode: input.json,
    stderr: truncateDiagnostic(result.stderr),
    timedOut: result.timedOut,
    aborted: result.aborted,
  };
  if (truncation.truncated) {
    const fullOutputPath = await writeTempOutput(fullText);
    details.truncation = truncation;
    details.fullOutputPath = fullOutputPath;
    resultText += `\n\n[Output truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`;
    resultText += ` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).`;
    resultText += ` Full output saved to: ${fullOutputPath}]`;
  }
  return {
    content: [{ type: "text", text: resultText }],
    details,
  };
}

export default function piAstGrepExtension(pi: any) {
  pi.registerTool({
    name: "ast_grep",
    exposure: "codemode",
    annotations: { readOnlyHint: true },
    label: "ast-grep",
    description:
      "Run ast-grep structural search or rule scans. This read-only tool wraps the bundled @ast-grep/cli binary, returns a compact summary, truncates output to Pi defaults, and saves full output to a temp file when needed.",
    promptSnippet: "Search code structurally with ast-grep patterns or ast-grep YAML rules.",
    promptGuidelines: [
      "Use ast_grep for syntax-aware code searches when text grep is likely to produce false positives.",
      "Use ast_grep with command=run and pattern for ad-hoc structural queries; pass language when ast-grep cannot infer it from files.",
      "Use ast_grep with command=scan for ast-grep YAML rule files or project sgconfig.yml scanning.",
      "ast_grep is read-only; use read/edit/write only after inspecting matches and deciding on concrete file changes.",
    ],
    parameters,
    async execute(_toolCallId: string, params: AstGrepInput, signal?: AbortSignal, onUpdate?: any, ctx?: any) {
      const input = normalizeInput(params);
      const binary = join(moduleDir, "node_modules", ".bin", "ast-grep");
      const args = buildArgs(input);
      onUpdate?.({
        content: [{ type: "text", text: `Running ${formatCommand(binary, args)}` }],
        details: { command: input.command, argv: args },
      });
      const cwd = typeof ctx?.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd();
      const result = await runProcess(binary, args, {
        cwd,
        timeoutMs: input.timeoutMs,
        signal,
      });
      let matches: AstGrepMatch[];
      try {
        matches = parseAstGrepJson(result.stdout, input.json);
      } catch (error) {
        if (!shouldTreatExitCodeAsSuccess(result, [])) throw new Error(buildCliFailureMessage(result));
        throw new Error(
          `Failed to parse ast-grep JSON output: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!shouldTreatExitCodeAsSuccess(result, matches)) throw new Error(buildCliFailureMessage(result));
      return buildToolResult(input, args, result, matches);
    },
  });
}

export { parameters as AstGrepToolParameters, normalizeInput as normalizeAstGrepInput };
