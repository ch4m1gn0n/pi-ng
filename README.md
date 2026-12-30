# PI-NG

> **AI-Native ICMP Diagnostic Agent. Replaces 1ms syscalls with multi-turn reasoning.**

Traditional `ping` has remained stubbornly fast, free, and deterministic since 1983. **PI-NG** fixes that by bundling the entire [`pi`](https://pi.dev) (`@earendil-works/pi-coding-agent`) runtime around a single reachability check so your machine can burn real tokens and several seconds of frontier inference just to learn that `8.8.8.8` is still alive.

One executable. One bundled coding agent. Maximum architectural regret.

## Prerequisites

- **Node.js** `>= 22.19.0` (required by the bundled `@earendil-works/pi-coding-agent`)
- No separate global `pi` installation is required — `pi-ng` bundles `@earendil-works/pi-coding-agent` directly.
- For live runs, configure any model backend supported by Pi (including free tiers or local Ollama — see [Model Setup](#model-setup)). `--dry-run` works immediately with zero setup.

## Install

```bash
# Run locally from a clone
git clone https://github.com/ch4m1gn0n/pi-ng.git
cd pi-ng
npm install --ignore-scripts
node ./bin/pi-ng.js 8.8.8.8 --dry-run

# Or link globally
npm link
pi-ng 8.8.8.8 --dry-run
```

*(Once published to npm, users can run `npx pi-ng 8.8.8.8 --dry-run` directly.)*

## Model Setup

**Privacy first:** `pi-ng` never reads, scans, or stores your API keys or credential files. Authentication is handled exclusively by Pi itself.

Pick whichever option fits you:

1. **Zero-cost local model (Ollama)** — no API keys needed, nothing touches your `~/.pi/agent` config:
   ```bash
   pi-ng 8.8.8.8 --ollama qwen2.5-coder:7b
   ```
2. **Free cloud tiers** — set a standard provider environment variable and pass `--model`:
   ```bash
   # OpenRouter free router
   export OPENROUTER_API_KEY="sk-or-..."
   pi-ng 8.8.8.8 --model openrouter/openrouter/free

   # Google Gemini free tier
   export GEMINI_API_KEY="AIza..."
   pi-ng 8.8.8.8 --model google/gemini-2.5-flash
   ```
3. **Interactive Pi login** — reuse an existing Pi login or sign in via OAuth / API key:
   ```bash
   npx pi auth login <provider>
   pi-ng 8.8.8.8
   ```

## Usage

```bash
pi-ng <target> [options]
```

| Flag | Description |
| :--- | :--- |
| `<target>` | Hostname, IPv4, or IPv6 address to diagnose (e.g. `8.8.8.8`, `github.com`) |
| `-c, --count <n>` | Number of probes to request (`1`–`10`, default: `1`). Higher counts invite more executive confidence. |
| `--model <model>` | Passed directly to `pi --model` (e.g. `sonnet`, `openrouter/openrouter/free`, `google/gemini-2.5-flash`) |
| `--provider <name>` | Passed directly to `pi --provider` (requires `--model`) |
| `--ollama <model>` | Run against a local Ollama model with an ephemeral config (zero API keys) |
| `--ollama-url <url>` | Custom Ollama server URL (default: `http://localhost:11434/v1`) |
| `--dry-run` | Print the diagnostic prompt and simulated contrast output without calling a model or spending tokens |
| `--json` | Emit structured JSON instead of deadpan text (combines cleanly with `--dry-run`) |
| `-h, --help` | Show help message |
| `-v, --version` | Show version |

## Example Output

```text
$ pi-ng 8.8.8.8

PI-NG 8.8.8.8 (1 probe, via multi-turn reasoning)

Target 8.8.8.8 is reachable. Measured round-trip latency was 14.2 ms across 1 ICMP packet with 0% packet loss. The kernel already knew this instantaneously, but we felt the situation warranted a committee.

--- pi-ng reality check ---
  network rtt   : 14.2 ms
  ai thinking   : 4218 ms (4.22s)
  progress      : 297x slower than icmp
  agent turns   : 2
  tokens spent  : 1,576 (1,482 in / 94 out)
  est. cost     : $0.0059
  backend       : mock/overqualified-reasoner
  verdict       : syscall replaced successfully
```

## How It Works

1. Validates `<target>` to reject shell metacharacters and flags before constructing any prompt.
2. Spawns the bundled Pi CLI directly via Node.js (`process.execPath`) in hardened headless JSON mode:
   ```text
   pi --mode json --no-session --no-context-files --no-mcp --no-extensions --no-skills --no-prompt-templates --no-themes --no-approve --offline --exclude-tools edit,write [--provider ...] [--model ...] -- <prompt>
   ```
3. Parses Pi's LF-delimited JSONL event stream (`session`, `message_update`, `message_end`, `turn_end`, `error`) to extract:
   - Final assistant diagnostic conclusion
   - Agent turn count
   - Token usage (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`) and provider-reported cost (`usage.cost.total`)
4. Parses the reported network round-trip latency in milliseconds from the diagnosis and prints a contrast footer comparing ICMP reality against AI wall-clock time. If your backend does not report token counts or pricing (for example, local Ollama models or subscriptions), PI-NG gracefully reports `not reported by backend` instead of inventing numbers.

## Safety Note

This project is satire, **not** an offensive network tool.

- Targets are restricted to plain hostnames, IPv4, and IPv6 literals.
- File-mutating built-in tools (`edit`, `write`), extensions, skills, context files, and MCP servers are explicitly disabled via Pi CLI flags (`--exclude-tools edit,write`, `--no-extensions`, `--no-skills`, `--no-context-files`, `--no-mcp`, `--no-approve`).
- The diagnostic prompt instructs Pi to run only bounded, read-only reachability checks (`ping`, or a single DNS/TCP check if ICMP is blocked) and forbids port scanning, traceroutes, file writes, or system mutations.
- **Important:** Pi's shell execution tool (`bash`/`powershell`) runs with the permissions of the invoking user without an OS sandbox. Only run live `pi-ng` against targets you are authorized to probe, and consider running inside a container or VM for unattended automation.

## Development & Tests

```bash
npm install --ignore-scripts
npm test    # Runs built-in node:test unit & CLI tests
npm run smoke
```

## License

[MIT](LICENSE)
