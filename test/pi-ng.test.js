import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { buildDiagnosticPrompt, isValidTarget } from "../src/prompt.js";
import {
  buildPiArgs,
  createEphemeralOllamaAgentDir,
  normalizeOllamaBaseUrl,
  parsePiJsonl,
  resolveBundledPiCli,
} from "../src/pi-runner.js";
import {
  extractNetworkRttMs,
  formatCost,
  formatTextOutput,
} from "../src/formatter.js";
import { parseArgs, runCli } from "../src/cli.js";

function makeBufferStream() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  return {
    stream,
    read: () => Buffer.concat(chunks).toString("utf8"),
  };
}

test("resolveBundledPiCli locates the bundled Pi CLI script", () => {
  const cliPath = resolveBundledPiCli();
  assert.equal(existsSync(cliPath), true);
  assert.match(cliPath, /pi-coding-agent.*cli\.js$/i);
});

test("isValidTarget accepts hostnames, IPv4, IPv6 and rejects shell metacharacters", () => {
  assert.equal(isValidTarget("8.8.8.8"), true);
  assert.equal(isValidTarget("github.com"), true);
  assert.equal(isValidTarget("2001:4860:4860::8888"), true);
  assert.equal(isValidTarget("sub-domain.example.org"), true);

  assert.equal(isValidTarget(""), false);
  assert.equal(isValidTarget("-h"), false);
  assert.equal(isValidTarget("8.8.8.8; rm -rf /"), false);
  assert.equal(isValidTarget("$(whoami)"), false);
  assert.equal(isValidTarget("github.com && echo hi"), false);
});

test("buildDiagnosticPrompt enforces read-only bounded diagnostics", () => {
  const prompt = buildDiagnosticPrompt("8.8.8.8", 3);
  assert.match(prompt, /8\.8\.8\.8/);
  assert.match(prompt, /3 packets/);
  assert.match(prompt, /Read-only diagnostics only/);
  assert.match(prompt, /Do NOT run port scans/);
});

test("buildPiArgs emits hardened headless Pi flags and excludes write tools", () => {
  const args = buildPiArgs({
    prompt: "ping it",
    provider: "anthropic",
    model: "sonnet",
    agentDir: "/tmp/custom-agent",
  });
  assert.deepEqual(args, [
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
    "--agent-dir",
    "/tmp/custom-agent",
    "--provider",
    "anthropic",
    "--model",
    "sonnet",
    "--",
    "ping it",
  ]);
});

test("normalizeOllamaBaseUrl and createEphemeralOllamaAgentDir work cleanly", () => {
  assert.equal(normalizeOllamaBaseUrl(), "http://localhost:11434/v1");
  assert.equal(normalizeOllamaBaseUrl("http://127.0.0.1:11434/"), "http://127.0.0.1:11434/v1");
  assert.equal(normalizeOllamaBaseUrl("http://127.0.0.1:11434/v1/"), "http://127.0.0.1:11434/v1");

  const temp = createEphemeralOllamaAgentDir("qwen2.5-coder:7b", "http://127.0.0.1:11434");
  try {
    const modelsJson = JSON.parse(readFileSync(join(temp.dir, "models.json"), "utf8"));
    assert.equal(modelsJson.providers.ollama.baseUrl, "http://127.0.0.1:11434/v1");
    assert.equal(modelsJson.providers.ollama.api, "openai-completions");
    assert.deepEqual(modelsJson.providers.ollama.models, [{ id: "qwen2.5-coder:7b" }]);
  } finally {
    temp.cleanup();
  }
  assert.equal(existsSync(temp.dir), false);
});

test("parseArgs supports --flag=value and validates option combinations", () => {
  const ok = parseArgs(["8.8.8.8", "--count=3", "--model=openrouter/openrouter/free", "--json"]);
  assert.equal(ok.error, null);
  assert.equal(ok.target, "8.8.8.8");
  assert.equal(ok.count, 3);
  assert.equal(ok.model, "openrouter/openrouter/free");
  assert.equal(ok.json, true);

  const missingModel = parseArgs(["8.8.8.8", "--provider", "anthropic"]);
  assert.match(missingModel.error, /--provider requires --model/);

  const conflictOllama = parseArgs(["8.8.8.8", "--ollama", "qwen2.5:7b", "--model", "sonnet"]);
  assert.match(conflictOllama.error, /--ollama cannot be combined/);
});

test("parsePiJsonl parses session, text, turns, usage, and cost", () => {
  const jsonl = [
    JSON.stringify({ type: "session", version: 3, id: "sess-123", cwd: "/tmp" }),
    JSON.stringify({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Target " },
    }),
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        content: [{ type: "text", text: "Target 8.8.8.8 is reachable at 12.4 ms." }],
        usage: {
          input: 1200,
          output: 80,
          cacheRead: 200,
          cacheWrite: 0,
          totalTokens: 1480,
          cost: { input: 0.0036, output: 0.0012, cacheRead: 0.0001, cacheWrite: 0, total: 0.0049 },
        },
      },
    }),
    JSON.stringify({ type: "turn_end", toolResults: [] }),
  ].join("\n");

  const parsed = parsePiJsonl(jsonl);
  assert.equal(parsed.sessionId, "sess-123");
  assert.equal(parsed.text, "Target 8.8.8.8 is reachable at 12.4 ms.");
  assert.equal(parsed.turns, 1);
  assert.equal(parsed.usageReported, true);
  assert.equal(parsed.usage.totalTokens, 1480);
  assert.equal(parsed.usage.cacheRead, 200);
  assert.equal(parsed.costUsd, 0.0049);
  assert.equal(parsed.provider, "anthropic");
  assert.equal(parsed.model, "claude-sonnet-4-5");
});

test("parsePiJsonl falls back gracefully when backend omits usage/cost or reports error", () => {
  const jsonl = [
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "rate limited",
        content: [],
      },
    }),
  ].join("\n");

  const parsed = parsePiJsonl(jsonl);
  assert.equal(parsed.usageReported, false);
  assert.equal(parsed.costUsd, null);
  assert.equal(parsed.error, "rate limited");
  assert.equal(formatCost(parsed.costUsd), "n/a (not reported by backend)");
  assert.equal(formatCost(1.5), "$1.50");
  assert.equal(formatCost(0.000042), "$0.000042");
});

test("formatTextOutput displays cache tokens when non-zero", () => {
  const out = formatTextOutput({
    target: "8.8.8.8",
    count: 1,
    dryRun: false,
    prompt: "",
    diagnosis: "Reachable at 10.0 ms.",
    networkRttMs: 10,
    aiElapsedMs: 3000,
    turns: 2,
    usageReported: true,
    usage: { input: 500, output: 100, cacheRead: 400, cacheWrite: 0, totalTokens: 1000 },
    costUsd: 0.002,
    provider: "anthropic",
    model: "sonnet",
  });
  assert.match(out, /1,000 \(500 in \/ 100 out \/ 400 cache\)/);
});

test("extractNetworkRttMs parses common latency strings", () => {
  assert.equal(extractNetworkRttMs("Measured RTT was 14.2 ms."), 14.2);
  assert.equal(extractNetworkRttMs("64 bytes from 8.8.8.8: icmp_seq=1 time=3.75 ms"), 3.75);
  assert.equal(extractNetworkRttMs("Host is unreachable."), null);
});

test("CLI --dry-run prints prompt and contrast footer", async () => {
  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(["8.8.8.8", "--dry-run", "-c", "2"], {
    stdout: out.stream,
    stderr: err.stream,
  });

  assert.equal(code, 0);
  assert.equal(err.read(), "");
  const text = out.read();
  assert.match(text, /\[dry-run\] Prompt that would be sent to Pi:/);
  assert.match(text, /pi-ng reality check/);
  assert.match(text, /syscall replaced successfully/);
  assert.match(text, /2 probes requested/);
});

test("CLI --dry-run --json emits valid JSON", async () => {
  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(["github.com", "--dry-run", "--ollama=qwen2.5-coder:7b", "--json"], {
    stdout: out.stream,
    stderr: err.stream,
  });

  assert.equal(code, 0);
  const payload = JSON.parse(out.read());
  assert.equal(payload.tool, "pi-ng");
  assert.equal(payload.target, "github.com");
  assert.equal(payload.dryRun, true);
  assert.equal(payload.backend.provider, "ollama");
  assert.equal(payload.backend.model, "qwen2.5-coder:7b");
  assert.equal(payload.metrics.networkRttMs, 14.2);
  assert.ok(payload.metrics.overheadMultiplier > 1);
});

test("CLI rejects invalid target cleanly", async () => {
  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(["8.8.8.8;id"], {
    stdout: out.stream,
    stderr: err.stream,
  });

  assert.equal(code, 2);
  assert.match(err.read(), /Invalid target/);
});

test("CLI prints helpful privacy-friendly auth guide when Pi reports missing credentials", async () => {
  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(["8.8.8.8"], {
    stdout: out.stream,
    stderr: err.stream,
    piRunner: async () => ({
      exitCode: 1,
      elapsedMs: 420,
      rawStderr: "Warning: No models available. No API key found for the selected model.",
      sessionId: "s1",
      text: "",
      turns: 0,
      usageReported: false,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      costUsd: null,
      model: null,
      provider: null,
      error: null,
    }),
  });

  assert.equal(code, 1);
  const stderr = err.read();
  assert.match(stderr, /never reads or scans your API keys/i);
  assert.match(stderr, /--ollama/);
  assert.match(stderr, /openrouter\/openrouter\/free/);
  assert.match(stderr, /--dry-run/);
});
