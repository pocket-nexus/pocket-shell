# pocket_fonts

The device's system font: the glyphs every app's text is drawn with
(PocketJS `docs/SYSTEM-FONT.md`).

- Public header: `pocket/fonts.h`
- Dependencies: `pocket_runtime`, `esp_partition`

`pocket_fonts_start` maps the `fonts` data partition (type 0x41) into the
address space, checks the pack in it and keeps the mapping for the life of the
program: glyph pages are read from flash through the cache, and no part of the
pack is copied to PSRAM. `pocket_fonts_attach` gives a runtime the pack before
it boots. Without the partition, or with a partition that holds no pack, apps
draw what their own atlases hold.

`extension` names a larger pack in a file, `/fonts/extension.pack` on the
Tab5's microSD card. When a text shows a character that only the larger pack
has, the core asks for it; a task on core 1 reads the glyph from the file, and
`pocket_fonts_answer`, called between frames on the thread that ticks the
runtime, hands it over. The core draws nothing of a paragraph that waits and
keeps its room. A read that fails is answered too, and the character is a box
from then on. `pocket_fonts_detach` drops what a runtime still waits for
before it is destroyed.
