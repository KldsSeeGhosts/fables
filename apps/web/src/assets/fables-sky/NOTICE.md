# Fables sky artwork

`sky-dark.png` is the dithered aurora sky from the Nyx theme for T3 Code,
rendered with its `art.py` (480x270, seed 7, speckles on) at
https://github.com/Deepusleepy/t3-nyx-theme/tree/e3833e2ad4d7118cac2d340f97468b10d6cd19f7
and saved as a 16-colour indexed PNG instead of an inline WebP data URL. It is
meant to be scaled up with nearest-neighbour sampling and anchored bottom-right.

`sky-light.webp` is original artwork for Fables' daylight variant, not derived
from the Nyx art or traced from any image. Its look follows a UI mockup reposted
by morrre_dsgn (https://x.com/morrre_dsgn/status/2123935510276288717/photo/4),
which credits no artist and publishes no bare wallpaper, so no pixels come from
it. It was rendered offline by a procedural script: layered cumulus banks built
from lit, overlapping puffs under a dusty teal sky, set in a square-cell
halftone with variable ink tiles, faint haze tiles and fine grain. It is
3840x2160 (16:9): the approved 2560x1440 composition (seed 11) drawn natively at
1.5x with 9px cells, not upscaled, so a 4K screen shows it pixel for pixel. It is
saved as lossy WebP (quality 90, sharp YUV, no deblocking filter) to keep the
tile edges, and is meant to cover the window from the bottom edge with smooth
sampling. It is covered by the repository license, not
the MIT notice below. Mobile still ships its own copy of the earlier remapped
light art.

The license below applies to `sky-dark.png`.

## License

MIT License

Copyright (c) 2026 Deepusleepy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
