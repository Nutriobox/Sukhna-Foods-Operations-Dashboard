# Draws a receipt slip as a black-and-white picture, in a normal Windows font, for 80 mm receipt printers.
# Owner 2026-12-14 (photo of PACT's own slip RFP-26-27/10846): "i want take same font and style WIP and FG slip".
# The print programs printed the slip in the printer's built-in typewriter font; PACT prints it as a picture.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File slip-picture.ps1 -Json spec.json -Out slip.bits [-Png slip.png]
#
# spec.json: { "width": 576, "font": "Calibri", "items": [ ... ] }   (576 dots = 72 mm at 203 dpi)
#   { "t": "title",  "text": "..." }                  bold, large, centred
#   { "t": "center", "text": "..." }                  centred line
#   { "t": "rule" } / { "t": "dash" }                 full line / dashed line
#   { "t": "field",  "label": "...", "value": "..." } label, colon, value (the value wraps in its column)
#   { "t": "sign",   "left": "MIS", "right": "Production" }   room to sign, two lines, a bold name under each
#   { "t": "note",   "text": "..." }                  small centred line
#   { "t": "qr",     "rows": ["0101...", ...], "text": "WIP-20270101-000001" }   QR code (rows of 0 / 1, 1 = black,
#                                                     5 dots a module, 4 modules white around it), the text bold under it
# -Out gets the picture as packed bits, one row after another, <stride> bytes a row, bit 1 = black.
# Prints one line: "OK <width> <height> <stride>" or "ERR <reason>". Draws only; sends nothing to a printer.
param([Parameter(Mandatory = $true)][string]$Json, [string]$Out = "", [string]$Png = "")
$ErrorActionPreference = "Stop"
try {
    Add-Type -AssemblyName System.Drawing
    $spec = Get-Content -Raw -Encoding UTF8 -LiteralPath $Json | ConvertFrom-Json
    $W = [int]$spec.width
    if ($W -lt 256 -or $W -gt 1024) { throw "width $W is not a receipt width" }
    $W = $W - ($W % 32)                       # whole 4-byte rows: no padding bits
    $fontName = [string]$spec.font
    if (-not $fontName) { $fontName = "Calibri" }
    $k = $W / 576.0

    function New-SlipFont([double]$px, [bool]$bold) {
        $style = [System.Drawing.FontStyle]::Regular
        if ($bold) { $style = [System.Drawing.FontStyle]::Bold }
        return New-Object System.Drawing.Font($fontName, [single]($px * $k), $style, [System.Drawing.GraphicsUnit]::Pixel)
    }
    $fTitle = New-SlipFont 46 $true
    $fText = New-SlipFont 27 $false
    $fBold = New-SlipFont 27 $true
    $fNote = New-SlipFont 24 $false

    $bmp = New-Object System.Drawing.Bitmap($W, 4000, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $black = [System.Drawing.Brushes]::Black
    $sf = New-Object System.Drawing.StringFormat([System.Drawing.StringFormat]::GenericTypographic)
    $sf.FormatFlags = $sf.FormatFlags -bor [System.Drawing.StringFormatFlags]::MeasureTrailingSpaces

    function Get-TextWidth([string]$text, $font) {
        if (-not $text) { return 0.0 }
        return [double]$g.MeasureString($text, $font, 100000, $sf).Width
    }
    function Split-ToWidth([string]$text, $font, [double]$max) {
        $lines = New-Object System.Collections.ArrayList
        $line = ""
        foreach ($word in (([string]$text) -split "\s+" | Where-Object { $_ })) {
            $w = $word
            while ((Get-TextWidth $w $font) -gt $max -and $w.Length -gt 1) {      # one long word: cut it
                if ($line) { [void]$lines.Add($line); $line = "" }
                $n = $w.Length - 1
                while ($n -gt 1 -and (Get-TextWidth $w.Substring(0, $n) $font) -gt $max) { $n-- }
                [void]$lines.Add($w.Substring(0, $n)); $w = $w.Substring($n)
            }
            if (-not $line) { $line = $w }
            elseif ((Get-TextWidth ($line + " " + $w) $font) -le $max) { $line = $line + " " + $w }
            else { [void]$lines.Add($line); $line = $w }
        }
        if ($line) { [void]$lines.Add($line) }
        if ($lines.Count -eq 0) { [void]$lines.Add("") }
        return , $lines
    }
    function Write-Centered([string]$text, $font, [double]$cx, [double]$y) {
        $x = $cx - (Get-TextWidth $text $font) / 2
        $g.DrawString($text, $font, $black, [single]$x, [single]$y, $sf)
    }

    $side = 14 * $k                 # left / right margin
    $labelX = 26 * $k
    $colonX = 252 * $k
    $valueX = 278 * $k
    $valueW = $W - $side - $valueX
    $lineH = [double]$fText.GetHeight($g)
    $y = 10.0 * $k

    foreach ($it in $spec.items) {
        switch ([string]$it.t) {
            "title" {
                foreach ($l in (Split-ToWidth ([string]$it.text) $fTitle ($W - 2 * $side))) {
                    Write-Centered $l $fTitle ($W / 2) $y
                    $y += [double]$fTitle.GetHeight($g)
                }
                $y += 2 * $k
            }
            "center" {
                foreach ($l in (Split-ToWidth ([string]$it.text) $fText ($W - 2 * $side))) {
                    Write-Centered $l $fText ($W / 2) $y
                    $y += $lineH
                }
            }
            "rule" {
                $y += 12 * $k
                $g.FillRectangle($black, [single]$side, [single]$y, [single]($W - 2 * $side), [single][Math]::Max(2, [Math]::Round(2 * $k)))
                $y += 16 * $k
            }
            "dash" {
                $y += 12 * $k
                $x = $side
                while ($x -lt ($W - $side)) {
                    $g.FillRectangle($black, [single]$x, [single]$y, [single][Math]::Min(7 * $k, $W - $side - $x), [single][Math]::Max(2, [Math]::Round(2 * $k)))
                    $x += 12 * $k
                }
                $y += 16 * $k
            }
            "field" {
                $g.DrawString([string]$it.label, $fText, $black, [single]$labelX, [single]$y, $sf)
                $g.DrawString(":", $fText, $black, [single]$colonX, [single]$y, $sf)
                $val = [string]$it.value
                $vw = Get-TextWidth $val $fText
                if ($val -and $val -notmatch '\s' -and $vw -gt $valueW -and $vw -le $valueW * 1.5) {
                    # one long word a little wider than its column (a Slip ID with the product code): the same
                    # font a little smaller on one line, never cut in two
                    $px = [Math]::Floor(27 * $valueW / $vw)
                    $fFit = New-SlipFont $px $false
                    while ($px -gt 16 -and (Get-TextWidth $val $fFit) -gt $valueW) { $fFit.Dispose(); $px--; $fFit = New-SlipFont $px $false }
                    $g.DrawString($val, $fFit, $black, [single]$valueX, [single]($y + ($lineH - [double]$fFit.GetHeight($g)) * 0.7), $sf)
                    $fFit.Dispose()
                    $y += $lineH
                } else {
                    foreach ($l in (Split-ToWidth $val $fText $valueW)) {
                        $g.DrawString($l, $fText, $black, [single]$valueX, [single]$y, $sf)
                        $y += $lineH
                    }
                }
                $y += 15 * $k
            }
            "sign" {
                $y += 78 * $k
                $lw = 200 * $k
                $lx = 38 * $k
                $rx = $W - 38 * $k - $lw
                $g.FillRectangle($black, [single]$lx, [single]$y, [single]$lw, [single][Math]::Max(2, [Math]::Round(2 * $k)))
                $g.FillRectangle($black, [single]$rx, [single]$y, [single]$lw, [single][Math]::Max(2, [Math]::Round(2 * $k)))
                $y += 10 * $k
                Write-Centered ([string]$it.left) $fBold ($lx + $lw / 2) $y
                Write-Centered ([string]$it.right) $fBold ($rx + $lw / 2) $y
                $y += $lineH + 6 * $k
            }
            "qr" {
                # Slip ID QR code (owner 1 Jan 2027). The modules come ready from the dashboard; this only draws them.
                $rows = @($it.rows | ForEach-Object { [string]$_ })
                $n = $rows.Count
                if ($n -lt 21 -or $n -gt 77) { throw "QR code has $n rows" }
                foreach ($r in $rows) { if ($r.Length -ne $n -or $r -notmatch '^[01]+$') { throw "QR code row is not $n modules of 0 / 1" } }
                $dot = [int][Math]::Max(4, [Math]::Round(5 * $k))   # owner 2 Jan 2027: QR code smaller, 5 dots a module (was 6)
                $quiet = 4 * $dot
                $x0 = [int][Math]::Floor(($W - $n * $dot) / 2)
                $y0 = [int][Math]::Ceiling($y) + $quiet
                for ($r = 0; $r -lt $n; $r++) {
                    $row = $rows[$r]
                    $c = 0
                    while ($c -lt $n) {                                   # one rectangle for each run of black modules
                        if ($row[$c] -eq '1') {
                            $e = $c
                            while ($e + 1 -lt $n -and $row[$e + 1] -eq '1') { $e++ }
                            $g.FillRectangle($black, $x0 + $c * $dot, $y0 + $r * $dot, ($e - $c + 1) * $dot, $dot)
                            $c = $e + 1
                        } else { $c++ }
                    }
                }
                $y = $y0 + $n * $dot + $quiet
                if ([string]$it.text) {
                    Write-Centered ([string]$it.text) $fBold ($W / 2) $y
                    $y += $lineH + 4 * $k
                }
            }
            "note" {
                Write-Centered ([string]$it.text) $fNote ($W / 2) $y
                $y += [double]$fNote.GetHeight($g) + 4 * $k
            }
            default { throw "unknown slip item '$($it.t)'" }
        }
        if ($y -gt 3900) { throw "slip is too long" }
    }
    $H = [int][Math]::Ceiling($y + 10 * $k)
    $g.Dispose()

    $rect = New-Object System.Drawing.Rectangle(0, 0, $W, $H)
    $bw = $bmp.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format1bppIndexed)
    $bmp.Dispose()
    if ($Png) { $bw.Save($Png, [System.Drawing.Imaging.ImageFormat]::Png) }
    $data = $bw.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format1bppIndexed)
    $stride = [Math]::Abs($data.Stride)
    $bytes = New-Object byte[] ($stride * $H)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
    $bw.UnlockBits($data)
    $zeroIsBlack = ($bw.Palette.Entries[0].GetBrightness() -lt 0.5)
    $bw.Dispose()
    if ($zeroIsBlack) { for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = $bytes[$i] -bxor 0xFF } }   # bit 1 = black
    if ($Out) { [System.IO.File]::WriteAllBytes($Out, $bytes) }
    Write-Output "OK $W $H $stride"
}
catch {
    Write-Output ("ERR " + $_.Exception.Message)
    exit 1
}
