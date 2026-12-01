export function contextStripGroupWidth(group: HTMLElement): number {
  const groupStyle = getComputedStyle(group);
  if (groupStyle.position === "absolute" || groupStyle.position === "fixed") return 0;
  if (groupStyle.display !== "contents" && Number(groupStyle.flexGrow) === 0) {
    return group.offsetWidth;
  }
  const gap = Number.parseFloat(groupStyle.columnGap) || 0;
  let width = 0;
  let counted = 0;
  for (const child of group.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.offsetWidth === 0) continue;
    const style = getComputedStyle(child);
    const position = style.position;
    if (position === "absolute" || position === "fixed") continue;
    width +=
      child.offsetWidth +
      (Number.parseFloat(style.marginInlineStart) || 0) +
      (Number.parseFloat(style.marginInlineEnd) || 0);
    counted += 1;
  }
  return width + gap * Math.max(0, counted - 1);
}
