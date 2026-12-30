/**
 * Deterministic mock run used by `--dry-run` so anyone can preview the prompt
 * and laugh at the contrast footer without burning API tokens.
 *
 * @param {{ target: string, count: number, provider?: string, model?: string }} opts
 */
export function createMockRun({ target, count, provider, model }) {
  const packetWord = count === 1 ? "packet" : "packets";
  const rttMs = target === "127.0.0.1" || target === "localhost" ? 0.1 : 14.2;

  return {
    exitCode: 0,
    elapsedMs: 4218,
    sessionId: "dry-run-session",
    text:
      `Target ${target} is reachable. ` +
      `Measured round-trip latency was ${rttMs.toFixed(1)} ms across ${count} ICMP ${packetWord} with 0% packet loss. ` +
      `The kernel already knew this instantaneously, but we felt the situation warranted a committee.`,
    turns: 2,
    usageReported: true,
    usage: {
      input: 1482,
      output: 94,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1576,
    },
    costUsd: 0.0059,
    provider: provider || "mock",
    model: model || "overqualified-reasoner",
    error: null,
    rawStderr: "",
  };
}
