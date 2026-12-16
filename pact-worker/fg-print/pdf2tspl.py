"""PACT's own FG Label (PDF the robot saved after the post) -> TSPL for the sticker printer.
Owner 2026-12-11: "print sticker through PACT, same as PACT". Microsoft Print to PDF puts PACT's label on
a Letter page with the label in its top-left corner. Owner 2026-12-16 "give the sticker same as the PACT format":
that corner (label width x height) is printed at its true size and place, black and white, 203 dpi (before:
the printed area was cropped and enlarged to fill the label, which covered the pre-printed stock).
Every page of PACT's PDF is the same sticker (one per pack), so page 1 is printed `copies` times.

    python pdf2tspl.py label.pdf copies width_mm height_mm out.prn lot
Needs pypdfium2 + pillow (C:\\pact-fg-print\\pyenv). Prints nothing itself."""
import re
import sys

DOTS_PER_MM = 8


def wrong_label(text, pages, lot, copies):
    """Pure, tested. 2026-12-16 DASH-FG-311 / 313: the robot saved another person's receipt, so an Aloo Samosa
    challan got a Dhaba Dal sticker. None when this PDF is ours: the lot on it is `lot` (PACT's label font
    has the letter O for the digit 0) and it has one page per pack; else the reason. Nothing prints then."""
    key = lambda s: re.sub(r"\s+", "", str(s or "")).upper().replace("O", "0")
    if not key(lot):
        return "the challan's lot number is not known, so the sticker cannot be checked"
    seen = re.findall(r"[A-Z][A-Z0-9]+\s*/\s*\d{6,10}", str(text or "").upper())
    if not seen:
        return "no lot number read on PACT's sticker, so it cannot be checked"
    if any(key(x) != key(lot) for x in seen):
        return "WRONG STICKER: it is for lot %s, the challan is lot %s" % (" / ".join(seen), lot)
    if pages != copies:
        return "WRONG STICKER: PACT's sticker file is for %d packs, the challan is for %d (another receipt)" % (pages, copies)
    return None


def label_area(page_l, dpi, w_mm, h_mm):
    """Pure, tested. Grey PIL image of PACT's whole page rendered at `dpi` -> its top-left w x h mm, at
    the printer's 8 dots/mm (true size, nothing moved or enlarged)."""
    from PIL import Image
    px_mm = dpi / 25.4
    box = (0, 0, min(page_l.width, round(w_mm * px_mm)), min(page_l.height, round(h_mm * px_mm)))
    area = page_l.crop(box)
    if not area.point(lambda v: 255 if v < 200 else 0).getbbox():
        raise ValueError("the PACT label area is blank (nothing in the label corner of the page)")
    W, H = round(w_mm * DOTS_PER_MM), round(h_mm * DOTS_PER_MM)
    return area.resize((round(area.width * DOTS_PER_MM / px_mm), round(area.height * DOTS_PER_MM / px_mm)),
                       Image.LANCZOS).crop((0, 0, W, H))


def tspl(img_l, w_mm, h_mm, copies, fit=True):
    """Pure, tested. Grey PIL image of the label area -> TSPL bytes (BITMAP, `copies` labels). fit=True: the
    printed area is cropped and enlarged to fill the label (the old way); fit=False: printed as it is."""
    from PIL import Image
    W, H = round(w_mm * DOTS_PER_MM), round(h_mm * DOTS_PER_MM)
    M = 2 * DOTS_PER_MM
    box = img_l.point(lambda v: 255 if v < 200 else 0).getbbox()
    if not box:
        raise ValueError("the PACT label page is blank")
    canvas = Image.new("L", (W, H), 255)
    if fit:
        img = img_l.crop(box)
        f = min((W - 2 * M) / img.width, (H - 2 * M) / img.height)
        img = img.resize((max(1, int(img.width * f)), max(1, int(img.height * f))), Image.LANCZOS)
        canvas.paste(img, ((W - img.width) // 2, (H - img.height) // 2))
    else:
        canvas.paste(img_l.crop((0, 0, min(W, img_l.width), min(H, img_l.height))), (0, 0))
    px = canvas.load()
    wb = (W + 7) // 8
    bits = bytearray()
    for y in range(H):
        row = bytearray(wb)
        for x in range(W):
            if px[x, y] >= 160:                      # TSPL BITMAP: 1 = no dot
                row[x >> 3] |= 0x80 >> (x & 7)
        bits += row
    head = ("SIZE %s mm,%s mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nREFERENCE 0,0\r\nCLS\r\n" % (w_mm, h_mm)).encode()
    return head + b"BITMAP 0,0,%d,%d,0," % (wb, H) + bytes(bits) + b"\r\nPRINT 1,%d\r\n" % copies


def main(argv):
    import pypdfium2 as pdfium
    pdf, copies, w_mm, h_mm, out = argv[1], int(argv[2]), float(argv[3]), float(argv[4]), argv[5]
    if not 1 <= copies <= 5000:
        raise SystemExit("copies out of range")
    doc = pdfium.PdfDocument(pdf)
    why = wrong_label(doc[0].get_textpage().get_text_range(), len(doc), argv[6] if len(argv) > 6 else "", copies)
    if why:
        raise SystemExit(why)
    img = doc[0].render(scale=600 / 72).to_pil().convert("L")
    data = tspl(label_area(img, 600, w_mm, h_mm), w_mm, h_mm, copies, fit=False)
    open(out, "wb").write(data)
    print("OK pages=%d bytes=%d" % (len(doc), len(data)))


if __name__ == "__main__":
    main(sys.argv)
