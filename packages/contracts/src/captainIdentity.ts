import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CaptainId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("CaptainId"),
);
export type CaptainId = typeof CaptainId.Type;

const captainAvatarPickerShapeLiterals = [
  "circle",
  "cloud",
  "diamond",
  "sparkle",
  "clover",
  "pebble",
  "flower",
  "drop",
  "pill",
  "triangle",
  "pentagon",
  "gear",
  "hexagon",
] as const;
export const CaptainAvatarPickerShape = Schema.Literals(captainAvatarPickerShapeLiterals);
export type CaptainAvatarPickerShape = typeof CaptainAvatarPickerShape.Type;
export const CaptainAvatarShape = Schema.Literals([
  ...captainAvatarPickerShapeLiterals,
  "squircle",
]);
export type CaptainAvatarShape = typeof CaptainAvatarShape.Type;
export const CaptainAvatarPreset = Schema.Union([
  CaptainAvatarShape,
  Schema.Literals(["compass", "mountain", "terminal", "flag"]),
]);
const captainAvatarPickerColorLiterals = [
  "black",
  "brown",
  "red",
  "tangerine",
  "orange",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "gray",
] as const;
export const CaptainAvatarPickerColor = Schema.Literals(captainAvatarPickerColorLiterals);
export type CaptainAvatarPickerColor = typeof CaptainAvatarPickerColor.Type;
export const CaptainAvatarColor = Schema.Literals([
  ...captainAvatarPickerColorLiterals,
  "ink",
  "violet",
  "emerald",
  "amber",
  "rose",
]);
export const CaptainAvatar = Schema.Struct({
  preset: CaptainAvatarPreset,
  color: CaptainAvatarColor,
  // Older clients decode color as a closed set and drop this optional palette id.
  palette: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  // Duet emblems outgrew the closed preset set; older clients drop this and read the preset.
  emblem: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
});
export type CaptainAvatar = typeof CaptainAvatar.Type;

export const CaptainKind = Schema.Literals(["duet", "chorus"]);
export type CaptainKind = typeof CaptainKind.Type;
