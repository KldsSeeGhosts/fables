# Fables sky artwork

`sky-dark.webp` is original artwork for Fables' dark appearance, rendered offline
by a procedural script and not traced from any image. A planet's limb arcs across
the window from the upper left to the lower right; above it the atmosphere glows
deep cobalt and teal, brightens to icy blue and ends at the limb in a fine
orange ember, and below it the planet is ink black. The picture is quantized as
an ordered halftone with an 8x8 Bayer threshold, and the dark ground carries a
sparse grey and coloured stipple. Its look follows a dark UI screenshot the user
shared as a reference, which credits no artist, so no pixels come from it. It is
384x216 (16:9), one pixel per halftone dot, saved as lossless WebP. Like the Nyx
sky it is meant to be scaled up with nearest-neighbour sampling at a whole number
of pixels per dot and anchored bottom-right, with the gaps between dots drawn
over it in CSS. It is covered by the repository license.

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
sampling. It is covered by the repository license.
Mobile still ships its own copies of the Nyx sky and the earlier remapped light
art, with their own notice.
