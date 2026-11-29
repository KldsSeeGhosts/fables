const prefix = "t3.startup.";
const seen = new Set<string>();

export function hasStartupMark(name: string) {
  return seen.has(name);
}

export function markStartup(name: string, options?: PerformanceMarkOptions) {
  if (seen.has(name)) return;
  seen.add(name);
  performance.mark(prefix + name, options);
}

markStartup("launch", { startTime: 0 });
