# Fables sky artwork

`sky-dark.webp` is original artwork for Fables' dark appearance, rendered offline
by a procedural script and not traced from any image. A planet's limb, an arc of
a very large circle, sweeps from the upper left to the lower right; above it a
smooth atmosphere runs from cobalt to teal to ice blue, and a thin warm ember sits
on the limb. Below it is the planet's night side: a faintly lit ground that runs
from petrol blue under the horizon to deep indigo, crossed by three soft sheens of
reflected airglow that follow its curvature and crowd together toward the
horizon, with one low moon's glint lying along the curve in the lower right. The
limb and the glint sit far enough right that a phone's bottom-right crop shows
both. The picture is quantized to 35 colours as an ordered halftone with an 8x8 Bayer threshold whose spread
grows with brightness, so the dark ground keeps only a faint, even grain. Its
look follows screenshots posted by jkelleyrtp
(https://x.com/jkelleyrtp/status/2118843865415463348), which credit no artist, so
no pixels come from them. It is 960x540 (16:9), one pixel per halftone dot, saved
as lossless WebP. It is meant to be scaled up with nearest-neighbour sampling at
a whole number of pixels per dot and anchored bottom-right, with the gaps between
dots drawn over it in CSS. It is covered by the repository license.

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

Mobile ships re-encoded copies of both; see `apps/mobile/assets/fables-sky`.
