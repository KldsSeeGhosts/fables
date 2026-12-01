// Adjust only the bootstrap's fallback declaration. Author colors and theme variables keep their cascade.
export const HTML_RENDER_CONTRAST_SCRIPT = `(() => {
  const theme = document.getElementById("t3-theme");
  if (!theme || !document.body) return;
  const root = document.documentElement;
  const body = document.body;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext("2d", { willReadFrequently: true });
  if (!pixel) return;

  function contrast() {
    const rule = Array.from(theme.sheet?.cssRules ?? []).find((rule) => rule.selectorText === "html");
    if (!rule) return;

    const defaultBackground = getComputedStyle(root).getPropertyValue("--background").trim();
    rule.style.removeProperty("background");
    const rootStyle = getComputedStyle(root);
    const rootBackground = rootStyle.backgroundColor;
    const rootHasImage = rootStyle.backgroundImage !== "none";
    const bodyBackground = getComputedStyle(body).backgroundColor;

    function draw(color) {
      pixel.fillStyle = "transparent";
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
    }

    pixel.clearRect(0, 0, 1, 1);
    draw(bodyBackground);
    const opaqueBody = pixel.getImageData(0, 0, 1, 1).data[3] === 255;
    if (rootHasImage || rootBackground !== "rgba(0, 0, 0, 0)" || !opaqueBody) {
      rule.style.setProperty("background", "var(--background)");
    }

    pixel.clearRect(0, 0, 1, 1);
    draw(defaultBackground);
    const background = pixel.getImageData(0, 0, 1, 1).data;
    draw(rootBackground);
    draw(bodyBackground);
    const page = pixel.getImageData(0, 0, 1, 1).data;
    const hasCustomBackground = page.some((value, index) => value !== background[index]);
    const linear = (value) => value <= 10 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4;
    const luminance = 0.2126 * linear(page[0]) + 0.7152 * linear(page[1]) + 0.0722 * linear(page[2]);
    rule.style.setProperty("color", hasCustomBackground
      ? (luminance > 0.179 ? "#000" : "#fff")
      : "var(--foreground)");
  }

  contrast();
  new MutationObserver(contrast).observe(theme, { childList: true });
  addEventListener("resize", contrast);
})(); true;`;

export const HTML_RENDER_LAYOUT_MESSAGE = "t3-html-render-layout";

export const HTML_RENDER_LAYOUT_SCRIPT = `(() => {
  const root = document.documentElement;
  const body = document.body;
  let last;
  function report() {
    // The viewport is a lower bound on scrollHeight, even for a short document.
    const y = root.scrollHeight > root.clientHeight;
    const height = Math.ceil(y ? root.scrollHeight : root.getBoundingClientRect().height);
    const x = root.scrollWidth > root.clientWidth;
    const layout = JSON.stringify({ type: ${JSON.stringify(HTML_RENDER_LAYOUT_MESSAGE)}, height, x, y });
    if (layout === last) return;
    last = layout;
    window.ReactNativeWebView.postMessage(layout);
  }
  report();
  const observer = new ResizeObserver(report);
  observer.observe(root);
  if (body) observer.observe(body);
  addEventListener("load", report);
  addEventListener("resize", report);
})(); true;`;
