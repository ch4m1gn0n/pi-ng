/**
 * Attempt to parse an RTT in milliseconds from Pi's diagnostic output.
 * Matches patterns like "14.2 ms", "avg 12.4ms", "time=3.1 ms".
 *
 * @param {string} text
 * @returns {number | null}
 */
export function extractNetworkRttMs(text) {
  if (!text) return null;
  const patterns = [
    /(?:avg|average|rtt|round[- ]trip|latency)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*ms\b/i,
    /time[=<]\s*(\d+(?:\.\d+)?)\s*ms\b/i,
    /\b(\d+(?:\.\d+)?)\s*ms\b/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 0) return value;
    }
  }
  return null;
}

/**
 * Format a USD cost figure cleanly without collapsing tiny values to "$0.00".
 * @param {number | null} costUsd
 * @returns {string}
 */
export function formatCost(costUsd) {
  if (costUsd === null || !Number.isFinite(costUsd)) {
    return "n/a (not reported by backend)";
  }
  if (costUsd < 0.0001) return `$${costUsd.toFixed(6)}`;
  if (costUsd < 1) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

/**
 * Format the deadpan human-readable output and contrast footer.
 *
 * @param {{
 *   target: string,
 *   count: number,
 *   dryRun: boolean,
 *   prompt: string,
 *   diagnosis: string,
 *   networkRttMs: number | null,
 *   aiElapsedMs: number,
 *   turns: number,
 *   usageReported: boolean,
 *   usage: { input: number, output: number, cacheRead: number, cacheWrite: number, totalTokens: number },
 *   costUsd: number | null,
 *   model?: string | null,
 *   provider?: string | null,
 * }} result
 * @returns {string}
 */
export function formatTextOutput(result) {
  const lines = [];

  if (result.dryRun) {
    lines.push("[dry-run] Prompt that would be sent to Pi:");
    lines.push("------------------------------------------------------------");
    lines.push(result.prompt);
    lines.push("------------------------------------------------------------");
    lines.push("");
    lines.push(`[dry-run] Simulated PI-NG output for ${result.target}:`);
    lines.push("");
  }

  lines.push(`PI-NG ${result.target} (${result.count} probe${result.count === 1 ? "" : "s"}, via multi-turn reasoning)`);
  lines.push("");
  lines.push(result.diagnosis || "(Pi exited without a diagnostic conclusion. The target remains Schrödinger's host.)");
  lines.push("");

  const rttLabel =
    result.networkRttMs !== null
      ? `${result.networkRttMs.toFixed(1)} ms`
      : "unreported";

  const aiLabel = `${result.aiElapsedMs.toFixed(0)} ms (${(result.aiElapsedMs / 1000).toFixed(2)}s)`;

  let overheadLabel = "unmeasurable";
  if (result.networkRttMs !== null && result.networkRttMs > 0) {
    const ratio = result.aiElapsedMs / result.networkRttMs;
    overheadLabel = `${Math.round(ratio).toLocaleString("en-US")}x slower than icmp`;
  }

  let tokenLabel = "not reported by backend";
  if (result.usageReported) {
    const { input, output, cacheRead = 0, cacheWrite = 0, totalTokens } = result.usage;
    const cacheTotal = cacheRead + cacheWrite;
    const parts = [
      `${input.toLocaleString("en-US")} in`,
      `${output.toLocaleString("en-US")} out`,
    ];
    if (cacheTotal > 0) {
      parts.push(`${cacheTotal.toLocaleString("en-US")} cache`);
    }
    tokenLabel = `${totalTokens.toLocaleString("en-US")} (${parts.join(" / ")})`;
  }

  const backendLabel =
    result.provider && result.model
      ? `${result.provider}/${result.model}`
      : result.model || result.provider || "pi default";

  lines.push("--- pi-ng reality check ---");
  lines.push(`  network rtt   : ${rttLabel}`);
  lines.push(`  ai thinking   : ${aiLabel}`);
  lines.push(`  progress      : ${overheadLabel}`);
  lines.push(`  agent turns   : ${result.turns}`);
  lines.push(`  tokens spent  : ${tokenLabel}`);
  lines.push(`  est. cost     : ${formatCost(result.costUsd)}`);
  lines.push(`  backend       : ${backendLabel}`);
  if (result.count > 1) {
    lines.push(`  note          : ${result.count} probes requested; billed with executive confidence`);
  }
  lines.push(`  verdict       : syscall replaced successfully`);

  return lines.join("\n");
}

/**
 * Build the stable JSON payload for `--json`.
 * @param {any} result
 */
export function buildJsonOutput(result) {
  const overheadMultiplier =
    result.networkRttMs !== null && result.networkRttMs > 0
      ? Number((result.aiElapsedMs / result.networkRttMs).toFixed(1))
      : null;

  return {
    tool: "pi-ng",
    target: result.target,
    count: result.count,
    dryRun: result.dryRun,
    diagnosis: result.diagnosis,
    metrics: {
      networkRttMs: result.networkRttMs,
      aiElapsedMs: Number(result.aiElapsedMs.toFixed(1)),
      overheadMultiplier,
      turns: result.turns,
      usageReported: result.usageReported,
      tokens: result.usageReported ? result.usage : null,
      costUsd: result.costUsd,
    },
    backend: {
      provider: result.provider || null,
      model: result.model || null,
    },
    ...(result.dryRun ? { prompt: result.prompt } : {}),
  };
}
