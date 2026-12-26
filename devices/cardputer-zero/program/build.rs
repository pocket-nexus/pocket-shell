// SPDX-License-Identifier: GPL-3.0-or-later
//! Places the exported host contract in OUT_DIR and compiles the fs module the
//! 3DS program and the Tab5 firmware run (devices/services/fs.c). The Linux kit
//! of vendor/pocket-targets builds this script from a staged manifest, so the
//! sources are found from this file's own path. POCKET_LINUX_GL_LIBS names the
//! kit's libEGL, libGLESv2 and libgbm stubs.
use std::path::Path;

fn main() {
    pocket_profile_build::emit(pocket_profile_build::Export::Required);
    let services = Path::new(file!()).parent().unwrap().join("../../services");
    cc::Build::new()
        .include(&services)
        .file(services.join("fs.c"))
        .file(services.join("jscan.c"))
        .warnings(false)
        .compile("pocket_shell_services");
    for name in ["fs.c", "fs.h", "jscan.c", "jscan.h"] {
        println!("cargo:rerun-if-changed={}", services.join(name).display());
    }
    println!("cargo:rerun-if-env-changed=POCKET_LINUX_GL_LIBS");
    if let Ok(dir) = std::env::var("POCKET_LINUX_GL_LIBS") {
        println!("cargo:rustc-link-search=native={dir}");
    }
}
