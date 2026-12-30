import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OLLAMA_URL = "http://localhost:11434/v1";
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Resolve the bundled `@earendil-works/pi-coding-agent` CLI entry script so
 * `pi-ng` works out of the box without a separate global `pi` installation
 * and avoids Windows `.cmd`/`.ps1` shim quoting issues.
 *
 * Uses `import.meta.resolve` on the package's exported root and walks up to its
 * `package.json` so strict `"exports"` maps (which omit `./package.json`) work cleanly.
 *
 * @returns {string}
 */
export function resolveBundledPiCli() {
  const entryPath = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  let dir = dirname(entryPath);
  while (true) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      const pkg = JSON.parse(readFileSync(candidate, "utf8"));
      if (pkg.name === "@earendil-works/pi-coding-agent") {
        const binRel =
          typeof pkg.bin === "string"
            ? pkg.bin
            : pkg.bin?.pi || "dist/bundle/cli.js";
        return resolve(dir, binRel);
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw Object.assign(
        new Error("Could not locate bundled @earendil-works/pi-coding-agent CLI."),
        { code: "ENOENT" },
      );
    }
    dir = parent;
  }
}

/**
 * Normalize an Ollama server URL to its OpenAI-compatible `/v1` base URL.
 * @param {string} [rawUrl]
 * @returns {string}
 */
export function normalizeOllamaBaseUrl(rawUrl) {
  const trimmed = (rawUrl || DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_OLLAMA_URL;
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/**
 * Create an ephemeral Pi agent directory containing only an Ollama `models.json`
 * so `--ollama <model>` works without touching the user's `~/.pi/agent` config.
 *
 * @param {string} modelId
 * @param {string} [baseUrl]
 * @returns {{ dir: string, cleanup: () => void }}
 */
export function createEphemeralOllamaAgentDir(modelId, baseUrl) {
  const dir = mkdtempSync(join(tmpdir(), "pi-ng-ollama-"));
  const modelsConfig = {
    providers: {
      ollama: {
        baseUrl: normalizeOllamaBaseUrl(baseUrl),
        api: "openai-completions",
        apiKey: "ollama",
        models: [{ id: modelId }],
      },
    },
  };
  writeFileSync(join(dir, "models.json"), JSON.stringify(modelsConfig, null, 2), "utf8");
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Build verified headless CLI arguments for `@earendil-works/pi-coding-agent`.
 * Hard-excludes file-writing tools (`edit,write`) and disables extensions,
 * skills, themes, context files, MCP, and startup network update checks.
 *
 * @param {{ prompt: string, provider?: string, model?: string, agentDir?: string }} opts
 * @returns {string[]}
 */
export function buildPiArgs({ prompt, provider, model, agentDir }) {
  const args = [
    "--mode",
    "json",
    "--no-session",
    "--no-context-files",
    "--no-mcp",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-approve",
    "--offline",
    "--exclude-tools",
    "edit,write",
  ];
  if (agentDir) args.push("--agent-dir", agentDir);
  if (provider) args.push("--provider", provider);
  if (model) args.push("--model", model);
  args.push("--", prompt);
  return args;
}

/**
 * Extract plain text content from a Pi assistant message object.
 * @param {any} message
 * @returns {string}
 */
export function extractTextFromMessage(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content.trim();
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
    .trim();
}

/**
 * Parse a Pi `--mode json` LF-delimited JSONL event stream into structured diagnostics.
 * Handles partial/missing usage and cost fields gracefully.
 *
 * @param {string} rawJsonl
 */
export function parsePiJsonl(rawJsonl) {
  let sessionId = null;
  let lastText = "";
  let streamedText = "";
  let turns = 0;
  let model = null;
  let provider = null;
  let error = null;

  let usageReported = false;
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
  };
  let costSum = 0;
  let costReported = false;

  const lines = rawJsonl.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) continue;

    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }

    if (event.type === "session" && typeof event.id === "string") {
      sessionId = event.id;
    } else if (event.type === "turn_end") {
      turns += 1;
    } else if (
      event.type === "message_update" &&
      event.assistantMessageEvent?.type === "text_delta" &&
      typeof event.assistantMessageEvent.delta === "string"
    ) {
      streamedText += event.assistantMessageEvent.delta;
    } else if (
      event.type === "message_update" &&
      event.assistantMessageEvent?.type === "error"
    ) {
      const errObj = event.assistantMessageEvent.error;
      error =
        typeof errObj === "string"
          ? errObj
          : errObj?.errorMessage || errObj?.message || event.assistantMessageEvent.reason || "Pi stream error.";
    } else if (event.type === "message_end" && event.message) {
      const msg = event.message;
      if (msg.role === "assistant") {
        const text = extractTextFromMessage(msg);
        if (text) lastText = text;
        if (typeof msg.model === "string") model = msg.model;
        if (typeof msg.provider === "string") provider = msg.provider;
        if (msg.stopReason === "error" && typeof msg.errorMessage === "string" && msg.errorMessage) {
          error = msg.errorMessage;
        }

        if (msg.usage && typeof msg.usage === "object") {
          const u = msg.usage;
          const input = Number(u.input) || 0;
          const output = Number(u.output) || 0;
          const cacheRead = Number(u.cacheRead) || 0;
          const cacheWrite = Number(u.cacheWrite) || 0;
          const total = Number(u.totalTokens) || input + output + cacheRead + cacheWrite;

          if (total > 0 || input > 0 || output > 0) {
            usageReported = true;
            usage.input += input;
            usage.output += output;
            usage.cacheRead += cacheRead;
            usage.cacheWrite += cacheWrite;
            usage.totalTokens += total;
          }

          const totalCost = Number(u.cost?.total);
          if (Number.isFinite(totalCost) && totalCost > 0) {
            costReported = true;
            costSum += totalCost;
          }
        }
      }
    } else if (event.type === "error") {
      error =
        typeof event.error === "string"
          ? event.error
          : event.error?.message || event.reason || "Pi reported an unknown stream error.";
    }
  }

  return {
    sessionId,
    text: lastText || streamedText.trim(),
    turns: turns || (lastText || streamedText ? 1 : 0),
    usageReported,
    usage,
    costUsd: costReported ? costSum : null,
    model,
    provider,
    error,
  };
}

/**
 * Spawn the bundled Pi CLI (or an explicitly supplied binary) in headless JSON mode
 * and return parsed diagnostics plus wall-clock time.
 *
 * @param {{
 *   prompt: string,
 *   provider?: string,
 *   model?: string,
 *   ollamaModel?: string,
 *   ollamaUrl?: string,
 *   piBin?: string,
 *   timeoutMs?: number,
 * }} opts
 */
export async function runPi({
  prompt,
  provider,
  model,
  ollamaModel,
  ollamaUrl,
  piBin,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  let ollamaTemp = null;
  let effectiveProvider = provider;
  let effectiveModel = model;
  let agentDir;

  if (ollamaModel) {
    ollamaTemp = createEphemeralOllamaAgentDir(ollamaModel, ollamaUrl);
    agentDir = ollamaTemp.dir;
    effectiveProvider = "ollama";
    effectiveModel = ollamaModel;
  }

  const piArgs = buildPiArgs({
    prompt,
    provider: effectiveProvider,
    model: effectiveModel,
    agentDir,
  });

  const command = piBin || process.execPath;
  const spawnArgs = piBin ? piArgs : [resolveBundledPiCli(), ...piArgs];
  const startedAt = process.hrtime.bigint();

  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command, spawnArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      });

      const stdoutChunks = [];
      const stderrChunks = [];
      let timedOut = false;

      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              child.kill("SIGTERM");
            }, timeoutMs)
          : null;

      child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
      child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

      child.on("error", (err) => {
        if (timer) clearTimeout(timer);
        rejectPromise(err);
      });

      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
        const rawStderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        const parsed = parsePiJsonl(rawStdout);

        if (timedOut && !parsed.error) {
          parsed.error = `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Pi.`;
        }

        resolvePromise({
          exitCode: timedOut ? 124 : code ?? 1,
          elapsedMs,
          rawStderr,
          ...parsed,
        });
      });
    });
  } finally {
    ollamaTemp?.cleanup();
  }
}
