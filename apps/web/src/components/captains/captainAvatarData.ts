/** Each size's frame class and pixel size; 32px and under draw the creature's small tier. */
export const captainAvatarSizes = {
  row: { frame: "size-4", px: 16 },
  header: { frame: "size-[18px]", px: 18 },
  channel: { frame: "size-[18px]", px: 18 },
  sidebar: { frame: "size-7", px: 28 },
  picker: { frame: "size-5", px: 20 },
  orb: { frame: "size-7", px: 28 },
  hero: { frame: "size-11", px: 44 },
  profile: { frame: "size-14", px: 56 },
  portrait: { frame: "size-20", px: 80 },
} as const satisfies Record<string, { frame: string; px: number }>;

export type CaptainAvatarSize = keyof typeof captainAvatarSizes;
