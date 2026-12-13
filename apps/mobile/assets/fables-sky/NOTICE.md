# Fables sky artwork

These are the mobile copies of the web art in `apps/web/src/assets/fables-sky`,
re-encoded for React Native, which samples images smoothly and has no
nearest-neighbour scaling.

`sky-dark.png` and `sky-light.png` are the web's 960x540 night and daylight
halftones with every dot drawn as a 3x3 block, so the dots stay crisp when the
images are scaled to the screen. They are 2880x1620 and keep the web art's
indexed palettes. The app draws the grid between dots over them.

Both are original artwork, rendered offline by procedural scripts and covered by
the repository license. See the web notice for how each was made.
