# Screen sticker printing (PACT -> file -> screen -> USB printer)

Plan: "Factory screen sticker printing from PACT" (CA Rahul, 2026-12-17).
PACT on the AWS Lightsail dev server prints a sticker to a driver printer that saves a file;
the file goes back only to the screen that asked; that screen prints it on its own USB printer.

Testing now: **FG only**, on **one Lenovo laptop** standing in for a wall screen.
The Android wall screens (Packing, Cold room, Store) come later.

| Folder | What it is |
|---|---|
| `screens/lenovo-laptop/` | the test "screen": its name and which printer takes which sticker |
| `fg-test/` | steps and results of the FG print-to-file test |

On the Lightsail server the matching folders are:

```
C:\pact-screen-print\out\TE244-FG\          <- TE244-FG driver printer saves FG sticker files here
C:\pact-screen-print\screens\lenovo-laptop\ <- files waiting for the Lenovo laptop
```

WIP, Secondary and Stock Inward are not part of this test. Nothing here changes the live FG robot
or the live FG print program.
