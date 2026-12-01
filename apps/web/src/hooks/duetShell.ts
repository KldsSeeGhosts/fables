export function isDuetShellEnabled(): boolean {
  return typeof document === "undefined" || document.documentElement.dataset.appShell === "duet";
}
