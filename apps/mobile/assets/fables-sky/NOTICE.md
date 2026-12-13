# Fables sky artwork

These are the mobile copies of the web art in `apps/web/src/assets/fables-sky`,
re-encoded for React Native, which samples images smoothly and has no
nearest-neighbour scaling.

`sky-dark.png` is the web's 960x540 night halftone with every dot drawn as a
3x3 block, so the dots stay crisp when the image is scaled to the screen. It is
2880x1620 and keeps the web art's indexed palette. The app draws the grid
between dots over it.

`sky-light.jpg` is the web's daylight cloud art downscaled from 3840x2160 to
2560x1440 and saved as baseline JPEG (quality 88, no chroma subsampling).

Both are original artwork, rendered offline by procedural scripts and covered by
the repository license. See the web notice for how each was made.
