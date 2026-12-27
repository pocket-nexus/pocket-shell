# Licensing

Pocket Shell is distributed under GNU GPL version 3. The complete license
text is in [LICENSE](LICENSE).

| Scope | License |
| --- | --- |
| Root tooling and documentation, 3DS, PSP and touch code and original assets | GPL-3.0-or-later |
| Imported desktop shell code, documentation and original assets | GPL-3.0-only |
| M5Stack firmware in `devices/m5stack`: code, documentation and original assets | GPL-3.0-or-later |
| PocketJS runtime submodule | MIT |
| `runtime/`, `link/`, `docs/POCKET-LINK.md`, `docs/APPLETS.md` and `docs/POCKET-AGENT.md` | Imported from PocketJS (MIT) at commit `89e1043830434e07926e520d129c4fe0fccdcd48`; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| `devices/3ds` and `devices/services`, except `devices/services/quirc`; `cli/`, `runtime/manifest`, `runtime/package`, `runtime/schema`, `runtime/spec/pocket-manifest.ts`, `runtime/spec/pocket-package.ts`, `runtime/spec/admission.ts` and their tests in `runtime/test`; `docs/APP-CONTRACT.md` and `docs/POCKET-PACKAGE.md` | Imported from PocketJS (MIT) at commit `806ac202141ece274f47c938c2899ffe8d30921d`; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| Companion media playback: `runtime/spec/media.ts`, `runtime/spec/media-adpcm.ts`, `runtime/src/media.ts`, `link/media-stream.ts`, `runtime/test/media.test.ts` and `docs/MEDIA.md` | Imported from PocketJS (MIT) at commit `e95942c339d748773c4e7ad103b8b67075320062`, which PocketJS's next commit (#710) removed them from; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| The PSP program's `devices/psp/program/src/switch.rs` and `veil.rs` | Imported from PocketJS (MIT) `programs/psp/src` at commit `a8f2bcdd9b8e3e88b7a2acfb800185617b1d8765`, before #708 removed them; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| The PSP program's `devices/psp/program/src/link.rs` and `link_record.rs` (from PocketJS `platforms/psp/io/src/link.rs`), `media.rs`, `media_wire.rs` and `bindings.rs` (from PocketJS `programs/psp/src`, its media player and service bindings) | Imported from PocketJS (MIT) at commit `e95942c339d748773c4e7ad103b8b67075320062`, before #710 removed them; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| `runtime/test/fixtures/admission`: the admission corpus | Imported from PocketJS (MIT) `engine/package/tests/fixtures/admission` at commit `89162fb71f718af37e0e39b3ddba2d5ee0e050f9`; distributed here under GPL-3.0-or-later. The original notice is [runtime/LICENSE.pocketjs-MIT](runtime/LICENSE.pocketjs-MIT) |
| `ui/`: the iOS 6 kit's sources, its pictures and the icon family | Imported from [pocket-nexus/applets](https://github.com/pocket-nexus/applets) (GPL-3.0-or-later) at commit `4660dfe66e361e850f47e13b8da4dbad357e7594`; distributed here under GPL-3.0-or-later. Each source carries the SPDX line it had there |
| `ui/art/icons/lody-*.png` | Derived from Lody's jellyfish logo, a mark of LodyAI. The GPL grant on `ui/` does not cover that mark; the pictures are here to identify the Lody applet |
| `native/tsn`: the changes to the runtime of tsn 0.5.2 and the stand-in for its host functions | Started from the PlayStation 3 port in [meshy-dev/ThreeRT](https://github.com/meshy-dev/ThreeRT) (MIT) at commit `850da560eab40b7c301cd23f2e00d0a3d15293de`; the context lines of the patch are tsn's (MIT or Apache-2.0). The notices are [native/tsn/LICENSE.ThreeRT-MIT](native/tsn/LICENSE.ThreeRT-MIT) and [native/tsn/LICENSE.tsn-MIT](native/tsn/LICENSE.tsn-MIT). tsn itself is not in this repository |
| `devices/services/quirc`: the quirc QR decoder, vendored unmodified | ISC, [devices/services/quirc/LICENSE](devices/services/quirc/LICENSE) |
| Third-party fonts and derived font atlases | Their accompanying font licenses |
| The system fonts of the Tab5 firmware and the 3DS program, which PocketJS's `tools/system-font.ts` bakes at build time from Inter, Noto Sans CJK SC, Noto Emoji and Noto Sans Symbols 2 | SIL OFL 1.1; the notices are `LICENSE-fonts.txt` in the firmware archive and beside the `.3dsx`. The fonts are not in this repository |
| Third-party files in `devices/m5stack`: M5Stack's Tab5 demo pictures, Bosch's BMI270 feature image | Their accompanying notices (MIT, BSD-3-Clause) |

The desktop import retains the original GPL version grant. It is maintained
here under GPLv3; this repository does not offer a commercial licensing option
or require the former desktop contributor license agreement. See
[desktop third-party notices](shells/desktop/THIRD_PARTY.md).

Source history from pocket-desktop is preserved as the second parent of the
integration merge, starting from commit
`7e65502dcddcf777cbab44e4ca1c131db89a66f1`. Historical licensing and contribution
documents remain in that history; current contributions follow this file and
[CONTRIBUTING.md](CONTRIBUTING.md).

The M5Stack firmware was imported from pocket-m5, which was distributed under
the MIT license. From the import merge on, it is distributed here under
GPL-3.0-or-later. The MIT license asks that its copyright and permission
notice accompany copies of the code, so pocket-m5's notice stays in the tree
as [devices/m5stack/LICENSE.pocket-m5-MIT](devices/m5stack/LICENSE.pocket-m5-MIT);
it applies to the code as imported. The pictures in
`devices/m5stack/apps/tab5-demo/art` and the BMI270 feature image in
`devices/m5stack/apps/tab5-demo/drivers` keep the notices beside them
([art/LICENSE](devices/m5stack/apps/tab5-demo/art/LICENSE),
[BOSCH-LICENSE.txt](devices/m5stack/apps/tab5-demo/drivers/BOSCH-LICENSE.txt)).

Source history from pocket-m5 is preserved as the second parent of the import
merge: one commit that moves the tree to `devices/m5stack/`, on top of
pocket-m5 commit `db98ac45916a8ec4a2d85fa2a7e9cb09fa95bd1c`. Historical
licensing documents remain in that history.

`ui/` was copied from pocket-nexus/applets at commit
`4660dfe66e361e850f47e13b8da4dbad357e7594` with its files unchanged; its
source history is in that repository. Three modules of that directory were
not copied (`glyphs.ts`, `setup.tsx`, `qr.tsx`).
