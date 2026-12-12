import "culori/css";
import { converter } from "culori/fn";
import { page } from "vite-plus/test/browser";

export type RgbChannels = readonly [red: number, green: number, blue: number];
export type RgbaChannels = readonly [red: number, green: number, blue: number, alpha: number];

const toRgb = converter("rgb");

export function cssChannels(color: string): RgbaChannels {
  const rgb = toRgb(color);
  if (!rgb) throw new Error(`Expected a computed rgb color, got ${color}`);
  return [rgb.r * 255, rgb.g * 255, rgb.b * 255, rgb.alpha ?? 1];
}

export function cssRgbChannels(color: string): RgbChannels {
  const [red, green, blue] = cssChannels(color);
  return [red, green, blue];
}

export function compositeChannels(foreground: RgbaChannels, background: RgbChannels): RgbChannels {
  const [red, green, blue, alpha] = foreground;
  return [
    red * alpha + background[0] * (1 - alpha),
    green * alpha + background[1] * (1 - alpha),
    blue * alpha + background[2] * (1 - alpha),
  ];
}

export function relativeLuminance(channels: RgbChannels): number {
  const [red, green, blue] = channels.map((channel) => {
    const srgb = Math.min(1, Math.max(0, channel / 255));
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

export function contrastRatio(ink: RgbChannels, surface: RgbChannels): number {
  const first = relativeLuminance(ink);
  const second = relativeLuminance(surface);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export interface PaintedPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export async function captureElementPixels(element: Element): Promise<PaintedPixels> {
  const base64 = await page.screenshot({ element, save: false });
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not read painted pixels");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

export function pixelAt(pixels: PaintedPixels, x: number, y: number): RgbChannels {
  const offset = (y * pixels.width + x) * 4;
  return [pixels.data[offset]!, pixels.data[offset + 1]!, pixels.data[offset + 2]!];
}

export function samplePaintedPixels(
  pixels: PaintedPixels,
  points: ReadonlyArray<readonly [x: number, y: number]>,
): RgbChannels[] {
  return points.map(([xFraction, yFraction]) =>
    pixelAt(
      pixels,
      Math.max(0, Math.min(pixels.width - 1, Math.floor(pixels.width * xFraction))),
      Math.max(0, Math.min(pixels.height - 1, Math.floor(pixels.height * yFraction))),
    ),
  );
}
