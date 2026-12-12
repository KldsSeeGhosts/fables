# Fables sky artwork

`sky-dark.png` is the dithered aurora sky from the Nyx theme for T3 Code,
rendered with its `art.py` (480x270, seed 7, speckles on) at
https://github.com/Deepusleepy/t3-nyx-theme/tree/e3833e2ad4d7118cac2d340f97468b10d6cd19f7
and saved as a 16-colour indexed PNG instead of an inline WebP data URL.

`sky-light.png` is original artwork for Fables' daylight variant, not derived
from the Nyx art: a dithered, muted blue-green sky with a butter pixel sun near
the right edge and cream pixel clouds over smoky teal shadows, drawn
procedurally with 4x4 ordered dithering and saved as a 16-colour indexed PNG. It is covered by the repository license, not
the MIT notice below. Mobile still ships its own copy of the earlier remapped
light art.

Both files are 480x270 and are meant to be scaled up with nearest-neighbour
sampling and anchored bottom-right. The daylight sun sits within the right
tenth of the image, so it stays in the window's right gutter.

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
