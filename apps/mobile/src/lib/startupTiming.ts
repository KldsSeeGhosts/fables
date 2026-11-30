const perf = globalThis.performance as typeof performance & {
  readonly rnStartupTiming?: { readonly startTime?: number | null };
};
const seen = new Set<string>();

export function markStartup(name: string, detail?: string) {
  if (seen.has(name) || !perf?.mark) return;
  seen.add(name);
  const startTime = name === "launch" ? (perf.rnStartupTiming?.startTime ?? undefined) : undefined;
  perf.mark(`t3.startup.${name}`, { startTime, detail });
}

markStartup("launch");
