interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
  onVisibility?: (visible: boolean, motionAllowed: boolean) => void;
}

const animations = new Map<Element, ObservedAnimation>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;
let forcedColors: MediaQueryList | null = null;

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting && document.visibilityState === "visible" && !reducedMotion?.matches;
  animation.onVisibility?.(
    animation.intersecting && document.visibilityState === "visible" && document.hasFocus(),
    !reducedMotion?.matches && !forcedColors?.matches,
  );
  animation.element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
  animation.element.style.setProperty(
    "--visible-animation-will-change",
    running ? "transform" : "auto",
  );
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

export function observeVisibleAnimation(
  element: HTMLElement | SVGElement | null,
  onVisibility?: (visible: boolean, motionAllowed: boolean) => void,
) {
  if (element === null) return;
  element.style.setProperty("--visible-animation-state", "paused");
  element.style.setProperty("--visible-animation-will-change", "auto");
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    forcedColors = window.matchMedia("(forced-colors: active)");
    forcedColors.addEventListener("change", updateAnimations);
    window.addEventListener("focus", updateAnimations);
    window.addEventListener("blur", updateAnimations);
    document.addEventListener("visibilitychange", updateAnimations);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const animation = { element, intersecting: false, ...(onVisibility ? { onVisibility } : {}) };
  animations.set(element, animation);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      forcedColors?.removeEventListener("change", updateAnimations);
      forcedColors = null;
      window.removeEventListener("focus", updateAnimations);
      window.removeEventListener("blur", updateAnimations);
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}
