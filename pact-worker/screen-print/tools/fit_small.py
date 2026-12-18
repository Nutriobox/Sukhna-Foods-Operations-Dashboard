"""Shrink a PACT FG sticker (TSPL from the TE244-FG driver printer) onto the small roll.

The small roll is 100 mm across with TWO 50 x 50 mm labels side by side (owner's "3.94 x 1.97 in",
photo 2026-12-17), each with a pre-printed veg mark. PACT's FG picture is about 93 x 92 mm, so it is
scaled down (about half) to fit one 50 mm label and the same sticker is put on each label of the row.

The driver sends the picture turned 180 degrees (the printer turns it back), so the file frame is the
printed label turned 180 degrees: printed (x, y) = (W - x, H - y).

usage: python fit_small.py in.prn out.prn [width_mm=50] [length_mm=50] [top_mm=3] [side_mm=3] [gap_mm=3] [cols=2]
Needs Pillow.
"""
import sys

from PIL import Image

from fit_4x4 import parse

DPI = 203


def dots(mm):
    return round(mm / 25.4 * DPI)


def to_image(items):
    """Draw every BITMAP strip into one picture (white = 255, black = 0); crop to the ink."""
    bms = [v for k, v in items if k == 'bmp']
    W = max(x + wb * 8 for x, y, wb, h, m, d in bms)
    H = max(y + h for x, y, wb, h, m, d in bms)
    img = Image.new('1', (W, H), 1)
    for x, y, wb, h, mode, data in bms:
        strip = Image.frombytes('1', (wb * 8, h), data)   # bit 1 = white, 0 = black (as TSPL)
        img.paste(strip, (x, y))
    inv = img.convert('L').point(lambda v: 255 - v)
    return img.crop(inv.getbbox())


def shrink(pic, width_mm=50.0, length_mm=50.0, top_mm=3.0, side_mm=3.0):
    """Picture in FILE orientation (turned 180 degrees) -> (small picture, printed x, printed y), sized
    to fit one label with the margins."""
    W, H = dots(width_mm), dots(length_mm)
    scale = min(1.0, (W - 2 * dots(side_mm)) / pic.width, (H - dots(top_mm) - dots(side_mm)) / pic.height)   # never enlarged
    nw, nh = round(pic.width * scale), round(pic.height * scale)
    small = pic.convert('L').resize((nw, nh), Image.LANCZOS).point(lambda v: 255 if v > 170 else 0).convert('1')
    return small, (W - nw) // 2, dots(top_mm), scale


def row_tspl(small, px, py, rows, used, width_mm=50.0, length_mm=50.0, gap_mm=3.0, cols=2):
    """One label row (cols labels across), `used` of them carry the sticker (left first), printed `rows`
    times. Printed (x, y) -> file (W - x, H - y)."""
    W, H = dots(width_mm), dots(length_mm)
    nw, nh = small.size
    WT = W * cols
    wb = (WT + 7) // 8
    page = Image.new('1', (wb * 8, nh), 1)
    for c in range(used):
        page.paste(small, (WT - (c * W + px) - nw, 0))
    fy = H - py - nh
    return b''.join([b'SIZE %g mm, %g mm\r\n' % (width_mm * cols, length_mm), b'GAP %g mm, 0 mm\r\n' % gap_mm,
                     b'DIRECTION 0,0\r\n', b'REFERENCE 0,0\r\n', b'OFFSET 0 mm\r\n', b'SET TEAR ON\r\n', b'CLS\r\n',
                     b'BITMAP 0,%d,%d,%d,0,' % (fy, wb, nh) + page.tobytes() + b'\r\n', b'PRINT 1,%d\r\n' % rows])


def stickers_tspl(pic, count, width_mm=50.0, length_mm=50.0, top_mm=3.0, side_mm=3.0, gap_mm=3.0, cols=2):
    """`count` copies of the sticker, `cols` per row: full rows first, then one row with the rest
    (no spare label is printed)."""
    small, px, py, scale = shrink(pic, width_mm, length_mm, top_mm, side_mm)
    cols, count = int(cols), int(count)
    out = b''
    if count // cols:
        out += row_tspl(small, px, py, count // cols, cols, width_mm, length_mm, gap_mm, cols)
    if count % cols:
        out += row_tspl(small, px, py, 1, count % cols, width_mm, length_mm, gap_mm, cols)
    return out, scale, small.size, (px, py)


def fit_small(d, width_mm=50.0, length_mm=50.0, top_mm=3.0, side_mm=3.0, gap_mm=3.0, cols=2):
    """One sticker from the TE244-FG driver file -> one full row (the same sticker on every label)."""
    items = parse(d)
    if sum(1 for k, v in items if k == 'cmd' and v.startswith('PRINT')) != 1:
        raise SystemExit('expected exactly one sticker (one PRINT) in the file')
    return stickers_tspl(to_image(items), int(cols), width_mm, length_mm, top_mm, side_mm, gap_mm, cols)


if __name__ == '__main__':
    a = sys.argv
    f = [float(v) for v in a[3:]]
    res, scale, size, pos = fit_small(open(a[1], 'rb').read(), *f)
    open(a[2], 'wb').write(res)
    print('scale %.3f, picture %dx%d dots (%.1f x %.1f mm) at printed %s; wrote %s (%d bytes)'
          % (scale, size[0], size[1], size[0] * 25.4 / DPI, size[1] * 25.4 / DPI, pos, a[2], len(res)))
