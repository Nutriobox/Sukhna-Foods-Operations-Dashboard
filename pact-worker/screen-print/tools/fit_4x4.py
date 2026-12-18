"""Fit a PACT FG sticker (TSPL from the TE244-FG driver printer) onto a 4 x 4 in label.

PACT lays the FG Label on a 4 x 6 in page with the picture about 2 in down. This keeps the picture
exactly as PACT drew it (same size, same dots) and only moves it up so it sits centred on the square
FG roll (100 x 100 mm, called "4x4" on the floor), then sets SIZE and the gap. One sticker in, one out.
The small roll (100 x 50 mm) is too short for the FG label (picture is about 93 x 92 mm).

usage: python fit_4x4.py in.prn out.prn [label_mm=100] [gap_mm=3]
"""
import re
import sys

DPI = 203


def parse(d):
    pos, items = 0, []
    while pos < len(d):
        if d.startswith(b'BITMAP', pos):
            m = re.match(rb'BITMAP (\d+),(\d+),(\d+),(\d+),(\d+),', d[pos:pos + 60])
            x, y, wb, h, mode = map(int, m.groups())
            s = pos + m.end()
            items.append(('bmp', [x, y, wb, h, mode, d[s:s + wb * h]]))
            pos = s + wb * h
            while pos < len(d) and d[pos:pos + 1] in b'\r\n':
                pos += 1
        else:
            e = d.find(b'\n', pos)
            e = len(d) if e < 0 else e + 1
            line = d[pos:e].strip()
            if line:
                items.append(('cmd', line.decode('latin-1')))
            pos = e
    return items


def fit(d, label_mm=100, gap_mm=3.0):
    items = parse(d)
    if sum(1 for k, v in items if k == 'cmd' and v.startswith('PRINT')) != 1:
        raise SystemExit('expected exactly one sticker (one PRINT) in the file')
    tops, bottoms = [], []
    for k, v in items:
        if k == 'bmp':
            x, y, wb, h, mode, data = v
            ink = [r for r in range(h) if data[r * wb:(r + 1) * wb] != b'\xff' * wb]
            if ink:
                tops.append(y + ink[0])
                bottoms.append(y + ink[-1])
    top, bottom = min(tops), max(bottoms)
    label = round(label_mm / 25.4 * DPI)
    height = bottom - top + 1
    if height > label:
        raise SystemExit('picture is %d dots tall, more than the %d-dot label' % (height, label))
    shift = top - (label - height) // 2
    out = []
    for k, v in items:
        if k == 'cmd':
            if v.startswith('SIZE '):
                out.append(('SIZE %.1f mm, %.1f mm\r\nGAP %g mm, 0 mm\r\n' % (label_mm, label_mm, gap_mm)).encode())
            else:
                out.append((v + '\r\n').encode('latin-1'))
        else:
            x, y, wb, h, mode, data = v
            y2 = y - shift
            if y2 < 0:   # strip starts above the label: drop its blank top rows
                data, h, y2 = data[-y2 * wb:], h + y2, 0
            out.append(b'BITMAP %d,%d,%d,%d,%d,' % (x, y2, wb, h, mode) + data + b'\r\n')
    return b''.join(out), top, bottom, shift


if __name__ == '__main__':
    src, dst = sys.argv[1], sys.argv[2]
    mm = float(sys.argv[3]) if len(sys.argv) > 3 else 100.0
    gap = float(sys.argv[4]) if len(sys.argv) > 4 else 3.0
    res, top, bottom, shift = fit(open(src, 'rb').read(), mm, gap)
    open(dst, 'wb').write(res)
    print('picture rows %d-%d moved up %d dots; wrote %s (%d bytes)' % (top, bottom, shift, dst, len(res)))
