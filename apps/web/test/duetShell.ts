export function setDuetShellForTest(enabled: boolean): void {
  if (enabled) document.documentElement.dataset.appShell = "duet";
  else delete document.documentElement.dataset.appShell;
}
