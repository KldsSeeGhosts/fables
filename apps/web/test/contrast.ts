import "culori/css";
import { converter } from "culori/fn";

const toRgb = converter("rgb");

const channel255 = (channel: number): number => Math.min(255, Math.max(0, channel * 255));

export function cssColorChannels(color: string): {
  readonly rgb: readonly number[];
  readonly alpha: number;
} {
  const rgb = toRgb(color)!;
  return {
    rgb: [channel255(rgb.r), channel255(rgb.g), channel255(rgb.b)],
    alpha: rgb.alpha ?? 1,
  };
}

export function compositeInk(color: string, surface: readonly number[]): number[] {
  const ink = cssColorChannels(color);
  return ink.rgb.map((channel, index) => channel * ink.alpha + surface[index]! * (1 - ink.alpha));
}

function relativeLuminance(channels: readonly number[]): number {
  const [red, green, blue] = channels.map((channel) => {
    const srgb = Math.min(1, Math.max(0, channel / 255));
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

export function contrastRatio(ink: readonly number[], surface: readonly number[]): number {
  const first = relativeLuminance(ink);
  const second = relativeLuminance(surface);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
