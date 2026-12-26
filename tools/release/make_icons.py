#!/usr/bin/env python3
"""Store art in icons/ from the two generated source images (prompts: art/style/keyart/).

  icons/icon-src.png     square key icon  (tools/gen/codex_image.sh ... art/style/keyart/icon-prompt.txt)
  icons/keyart-src.png   wide key art     (... art/style/keyart/keyart-prompt.txt)
->
  icon-1024.png        iOS + macOS app icon (square, no alpha)
  tv-back.png          tvOS layered icon, back layer   (1280x768)
  tv-front.png         tvOS layered icon, front layer  (title, transparent)
  topshelf.png         tvOS Top Shelf        (3840x1440)
  topshelf-wide.png    tvOS Top Shelf Wide   (4640x1440)
  store/               Microsoft Store logos: poster 720x1080 (2:3), box art 1080x1080 (1:1),
                       tiles 300x300, 150x150, 71x71

python tools/release/make_icons.py --store   makes only store/ (no macOS fonts needed).

tools/release/release.py turns these into per-platform asset catalogs.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).resolve().parents[2] / "icons"
TITLE = "BLOOM SHOOTER"
FONTS = ["/System/Library/Fonts/Supplemental/DIN Condensed Bold.ttf",
         "/System/Library/Fonts/Supplemental/Impact.ttf",
         "/System/Library/Fonts/Helvetica.ttc",
         str(Path(__file__).resolve().parents[2] / "assets/fonts/Rajdhani-SemiBold.ttf")]
ORANGE = (232, 122, 44)
BONE = (236, 230, 214)


def font(size):
    for f in FONTS:
        if Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def cover(img, w, h, focus=(0.5, 0.5)):
    """Scale and crop to exactly w x h, keeping the point `focus` (0..1) as centred as possible."""
    s = max(w / img.width, h / img.height)
    im = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    x = min(max(round(im.width * focus[0] - w / 2), 0), im.width - w)
    y = min(max(round(im.height * focus[1] - h / 2), 0), im.height - h)
    return im.crop((x, y, x + w, y + h))


def title_layer(w, h, size, y_frac=0.5, shadow=True):
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    f = font(size)
    words = TITLE.split(" ")
    d = ImageDraw.Draw(layer)
    widths = [d.textlength(wd, font=f) for wd in words]
    gap = size * 0.28
    total = sum(widths) + gap * (len(words) - 1)
    x, y = (w - total) / 2, h * y_frac - size * 0.5
    if shadow:
        sh = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        xs = x
        for wd, ww in zip(words, widths):
            sd.text((xs, y + size * 0.04), wd, font=f, fill=(0, 0, 0, 210)); xs += ww + gap
        layer = Image.alpha_composite(layer, sh.filter(ImageFilter.GaussianBlur(size * 0.07)))
        d = ImageDraw.Draw(layer)
    for i, (wd, ww) in enumerate(zip(words, widths)):
        d.text((x, y), wd, font=f, fill=(BONE if i == 0 else ORANGE) + (255,)); x += ww + gap
    return layer


def stacked_title(w, h, size, y_frac):
    """The title on two lines, BLOOM over SHOOTER, for a narrow picture."""
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    f = font(size)
    d = ImageDraw.Draw(layer)
    lines = TITLE.split(" ")
    y0 = h * y_frac - size * 0.95
    sh = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    for i, wd in enumerate(lines):
        x = (w - d.textlength(wd, font=f)) / 2
        sd.text((x, y0 + i * size * 0.92 + size * 0.04), wd, font=f, fill=(0, 0, 0, 220))
    layer = Image.alpha_composite(layer, sh.filter(ImageFilter.GaussianBlur(size * 0.07)))
    d = ImageDraw.Draw(layer)
    for i, wd in enumerate(lines):
        x = (w - d.textlength(wd, font=f)) / 2
        d.text((x, y0 + i * size * 0.92), wd, font=f, fill=(BONE if i == 0 else ORANGE) + (255,))
    return layer


def bottom_shade(img, start, strength):
    w, h = img.size
    grad = Image.new("L", (1, h))
    grad.putdata([int(max(0, (y / h - start) / (1 - start)) * strength) for y in range(h)])
    shade = Image.new("RGBA", (w, h), (0, 0, 0, 255)); shade.putalpha(grad.resize((w, h)))
    return Image.alpha_composite(img.convert("RGBA"), shade)


def store():
    """Microsoft Store logos. Poster and box art carry the title; the tiles are the key icon."""
    icon = Image.open(OUT / "icon-src.png").convert("RGB")
    key = Image.open(OUT / "keyart-src.png").convert("RGB")
    out = OUT / "store"
    out.mkdir(exist_ok=True)
    # 2:3 poster: the charge (the Colossus and its pack), title over the grass.
    poster = bottom_shade(cover(key, 720, 1080, focus=(0.60, 0.5)), 0.55, 200)
    poster = Image.alpha_composite(poster, stacked_title(720, 1080, 124, 0.83))
    poster.convert("RGB").save(out / "poster-720x1080.png")
    # 1:1 box art: the trooper facing the charge.
    box = bottom_shade(cover(key, 1080, 1080, focus=(0.42, 0.5)), 0.60, 200)
    box = Image.alpha_composite(box, title_layer(1080, 1080, 118, y_frac=0.86))
    box.convert("RGB").save(out / "boxart-1080x1080.png")
    for n in (300, 150, 71):
        icon.resize((n, n), Image.LANCZOS).save(out / f"tile-{n}x{n}.png")
    for p in sorted(out.glob("*.png")):
        print("store/" + p.name, Image.open(p).size)


def main():
    import sys
    if "--store" in sys.argv:
        store()
        return
    icon = Image.open(OUT / "icon-src.png").convert("RGB")
    key = Image.open(OUT / "keyart-src.png").convert("RGB")
    icon.resize((1024, 1024), Image.LANCZOS).save(OUT / "icon-1024.png")

    cover(key, 1280, 768).save(OUT / "tv-back.png")
    title_layer(1280, 768, 150, y_frac=0.80).save(OUT / "tv-front.png")

    for name, (w, h) in (("topshelf.png", (3840, 1440)), ("topshelf-wide.png", (4640, 1440))):
        base = cover(key, w, h, focus=(0.5, 0.40)).convert("RGBA")
        # Darken the lower third so the title reads on any crop.
        grad = Image.new("L", (1, h))
        grad.putdata([int(max(0, (y / h - 0.55) / 0.45) * 170) for y in range(h)])
        shade = Image.new("RGBA", (w, h), (0, 0, 0, 255)); shade.putalpha(grad.resize((w, h)))
        base = Image.alpha_composite(base, shade)
        base = Image.alpha_composite(base, title_layer(w, h, 260, y_frac=0.84))
        base.convert("RGB").save(OUT / name)
    for p in sorted(OUT.glob("*.png")):
        print(p.name, Image.open(p).size)
    store()


if __name__ == "__main__":
    main()
