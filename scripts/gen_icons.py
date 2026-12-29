# -*- coding: utf-8 -*-
"""Generate PWA icons into icons/ (needs Pillow: pip install pillow).

  icon-192.png, icon-512.png (maskable-friendly, full-bleed background)
  apple-touch-icon.png (180x180, opaque)
Design: warm orange gradient + white speech bubble with a smiling face (matches icons/icon.svg).
"""
import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "icons")
os.makedirs(OUT, exist_ok=True)

TOP = (255, 183, 77)     # #ffb74d
BOTTOM = (255, 112, 67)  # #ff7043
WHITE = (255, 255, 255)
INK = (92, 58, 0)
BLUSH = (255, 138, 128)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def make(size: int, rounded: bool) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0) if rounded else (255, 112, 67, 255))
    # vertical gradient background
    bg = Image.new("RGBA", (size, size))
    px = bg.load()
    for y in range(size):
        c = lerp(TOP, BOTTOM, y / max(1, size - 1))
        for x in range(size):
            px[x, y] = (c[0], c[1], c[2], 255)
    if rounded:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.23), fill=255)
        img.paste(bg, (0, 0), mask)
    else:
        img.paste(bg, (0, 0))

    d = ImageDraw.Draw(img)
    s = size / 512.0
    # soft highlight
    d.ellipse([int(40 * s), int(-120 * s), int(360 * s), int(200 * s)], fill=(255, 220, 170, 90))

    # speech bubble
    bx0, by0, bx1, by1 = 76 * s, 96 * s, 436 * s, 372 * s
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=int(70 * s), fill=WHITE)
    d.polygon([(int(150 * s), int(350 * s)), (int(120 * s), int(446 * s)), (int(232 * s), int(365 * s))], fill=WHITE)

    # eyes
    for ex in (196, 316):
        d.ellipse([int((ex - 22) * s), int(178 * s), int((ex + 22) * s), int(234 * s)], fill=INK)
        d.ellipse([int((ex - 8) * s), int(188 * s), int((ex + 4) * s), int(200 * s)], fill=WHITE)

    # smile
    d.arc([int(182 * s), int(212 * s), int(330 * s), int(318 * s)], start=20, end=160, fill=INK, width=int(20 * s))

    # blush
    for cx in (140, 372):
        d.ellipse([int((cx - 24) * s), int(262 * s), int((cx + 24) * s), int(294 * s)], fill=BLUSH)

    return img


def main():
    for name, size, rounded in (
        ("icon-192.png", 192, True),
        ("icon-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
    ):
        path = os.path.join(OUT, name)
        make(size, rounded).save(path, "PNG")
        print("wrote", name, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main()
