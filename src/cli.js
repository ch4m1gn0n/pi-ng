import { readFileSync } from "node:fs";
import { buildDiagnosticPrompt, isValidTarget } from "./prompt.js";
import { runPi } from "./pi-runner.js";
import { createMockRun } from "./mock.js";
import {
  buildJsonOutput,
  extractNetworkRttMs,
  formatTextOutput,
} from "./formatter.js";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const HELP_TEXT = `pi-ng ${pkg.version}
AI-Native ICMP Diagnostic Agent. Replaces 1ms syscalls with multi-turn reasoning.

Usage:
  pi-ng <target> [options]

Options:
  -c, --count <n>          Number of probes to request (1-10, default: 1)
      --model <model>      Model passed through to Pi (e.g. sonnet, openrouter/openrouter/free)
      --provider <name>    Provider passed through to Pi (requires --model)
      --ollama <model>     Use a local Ollama model with zero API keys (e.g. qwen2.5-coder:7b)
      --ollama-url <url>   Custom Ollama base URL (default: http://localhost:11434/v1)
      --dry-run            Print the prompt & mock contrast output (zero tokens)
      --json               Emit structured JSON output
  -h, --help               Show this help message
  -v, --version            Show version

Examples:
  pi-ng 8.8.8.8 --dry-run
  pi-ng 8.8.8.8
  pi-ng 1.1.1.1 -c 3 --model openrouter/openrouter/free
  pi-ng github.com --ollama qwen2.5-coder:7b --json

Bundles @earendil-works/pi-coding-agent directly (no separate \`pi\` install needed).
Pi uses its own saved login or standard provider env vars; pi-ng never reads your keys.
`;

/**
 * Split `--flag=value` into `[flag, value]` when present.
 * @param {string} arg
 * @returns {[string, string | undefined]}
 */
function splitOptionArg(arg) {
  const eqIdx = arg.indexOf("=");
  if (eqIdx === -1) return [arg, undefined];
  return [arg.slice(0, eqIdx), arg.slice(eqIdx + 1)];
}

/**
 * Parse CLI arguments without external dependencies.
 * Supports both `--flag value` and `--flag=value` syntax.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const opts = {
    target: null,
    count: 1,
    model: undefined,
    provider: undefined,
    ollamaModel: undefined,
    ollamaUrl: undefined,
    dryRun: false,
    json: false,
    help: false,
    version: false,
    error: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const [arg, inlineVal] = raw.startsWith("-") ? splitOptionArg(raw) : [raw, undefined];

    const takeValue = () => (inlineVal !== undefined ? inlineVal : argv[++i]);

    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "-c" || arg === "--count") {
      const value = takeValue();
      const parsed = Number(value);
      if (!value || !Number.isInteger(parsed) || parsed < 1 || parsed > 10) {
        opts.error = "Option --count must be an integer between 1 and 10 (protecting your wallet).";
        return opts;
      }
      opts.count = parsed;
    } else if (arg === "--model") {
      const value = takeValue();
      if (!value) {
        opts.error = "Option --model requires a value.";
        return opts;
      }
      opts.model = value;
    } else if (arg === "--provider") {
      const value = takeValue();
      if (!value) {
        opts.error = "Option --provider requires a value.";
        return opts;
      }
      opts.provider = value;
    } else if (arg === "--ollama") {
      const value = takeValue();
      if (!value) {
        opts.error = "Option --ollama requires a local model name (e.g. --ollama qwen2.5-coder:7b).";
        return opts;
      }
      opts.ollamaModel = value;
    } else if (arg === "--ollama-url") {
      const value = takeValue();
      if (!value) {
        opts.error = "Option --ollama-url requires a URL (e.g. http://localhost:11434/v1).";
        return opts;
      }
      opts.ollamaUrl = value;
    } else if (arg.startsWith("-")) {
      opts.error = `Unknown option: ${raw}`;
      return opts;
    } else if (!opts.target) {
      opts.target = raw;
    } else {
      opts.error = `Unexpected positional argument: ${raw}`;
      return opts;
    }
  }

  if (opts.ollamaModel && (opts.provider || opts.model)) {
    opts.error = "Option --ollama cannot be combined with --provider or --model.";
    return opts;
  }

  if (opts.provider && !opts.model) {
    opts.error = "Option --provider requires --model (or pass --model provider/model-id directly).";
    return opts;
  }

  return opts;
}

/**
 * Detect Pi's standard unauthenticated / no-model stderr response.
 * @param {string} stderrText
 * @returns {boolean}
 */
function isMissingAuthMessage(stderrText) {
  if (!stderrText) return false;
  return /No API key found|No models available/i.test(stderrText);
}

/**
 * Format a concise, privacy-friendly authentication guide when Pi reports no credentials.
 * @returns {string}
 */
function formatAuthGuidance() {
  return [
    "No model credentials are configured for Pi yet (pi-ng never reads or scans your API keys).",
    "",
    "Quickest ways to run live (including free tiers):",
    "  1. Local & free (Ollama)  : pi-ng 8.8.8.8 --ollama qwen2.5-coder:7b",
    "  2. OpenRouter free tier   : set OPENROUTER_API_KEY, then run:",
    "                              pi-ng 8.8.8.8 --model openrouter/openrouter/free",
    "  3. Google Gemini free tier: set GEMINI_API_KEY, then run:",
    "                              pi-ng 8.8.8.8 --model google/gemini-2.5-flash",
    "  4. Interactive Pi login   : npx pi auth login <provider>",
    "",
    "Or preview without any model: pi-ng 8.8.8.8 --dry-run",
    "",
  ].join("\n");
}

/**
 * Run the PI-NG CLI.
 * @param {string[]} argv
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, piRunner?: typeof runPi }} [io]
 * @returns {Promise<number>}
 */
export async function runCli(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const piRunner = io.piRunner || runPi;

  const opts = parseArgs(argv);

  if (opts.help) {
    stdout.write(HELP_TEXT);
    return 0;
  }

  if (opts.version) {
    stdout.write(`${pkg.version}\n`);
    return 0;
  }

  if (opts.error) {
    stderr.write(`Error: ${opts.error}\nRun \`pi-ng --help\` for usage.\n`);
    return 2;
  }

  if (!opts.target) {
    stderr.write("Error: Missing <target> (hostname or IP).\nRun `pi-ng --help` for usage.\n");
    return 2;
  }

  if (!isValidTarget(opts.target)) {
    stderr.write(
      `Error: Invalid target "${opts.target}". Expected a plain hostname, IPv4, or IPv6 address.\n`,
    );
    return 2;
  }

  const prompt = buildDiagnosticPrompt(opts.target, opts.count);

  let runResult;
  if (opts.dryRun) {
    runResult = createMockRun({
      target: opts.target,
      count: opts.count,
      provider: opts.ollamaModel ? "ollama" : opts.provider,
      model: opts.ollamaModel || opts.model,
    });
  } else {
    try {
      runResult = await piRunner({
        prompt,
        provider: opts.provider,
        model: opts.model,
        ollamaModel: opts.ollamaModel,
        ollamaUrl: opts.ollamaUrl,
      });
    } catch (err) {
      if (err && err.code === "ENOENT") {
        stderr.write(
          [
            "Error: Could not find the Pi runtime executable.",
            "Reinstall dependencies (`npm install --ignore-scripts`) or run with --dry-run to preview without a model.",
            "",
          ].join("\n"),
        );
        return 127;
      }
      stderr.write(`Error: Failed to execute pi: ${err?.message || String(err)}\n`);
      return 1;
    }

    if (runResult.error) {
      stderr.write(`Pi error: ${runResult.error}\n`);
    }
    if (runResult.exitCode !== 0 && !runResult.text) {
      if (isMissingAuthMessage(runResult.rawStderr)) {
        stderr.write(formatAuthGuidance());
      } else {
        if (runResult.rawStderr) {
          stderr.write(`${runResult.rawStderr}\n`);
        }
        stderr.write(`Pi exited with code ${runResult.exitCode}.\n`);
      }
      return runResult.exitCode || 1;
    }
  }

  const formatted = {
    target: opts.target,
    count: opts.count,
    dryRun: opts.dryRun,
    prompt,
    diagnosis: runResult.text,
    networkRttMs: extractNetworkRttMs(runResult.text),
    aiElapsedMs: runResult.elapsedMs,
    turns: runResult.turns,
    usageReported: runResult.usageReported,
    usage: runResult.usage,
    costUsd: runResult.costUsd,
    model: runResult.model || opts.ollamaModel || opts.model || null,
    provider: runResult.provider || (opts.ollamaModel ? "ollama" : opts.provider) || null,
  };

  if (opts.json) {
    stdout.write(`${JSON.stringify(buildJsonOutput(formatted), null, 2)}\n`);
  } else {
    stdout.write(`${formatTextOutput(formatted)}\n`);
  }

  return runResult.exitCode === 0 ? 0 : runResult.exitCode || 1;
}
