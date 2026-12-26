// SPDX-License-Identifier: GPL-3.0-or-later
//! One guest of the table: PocketJS's rquickjs guest, the app's worker domain,
//! and the namespaces this host adds before the bundle evaluates:
//! `globalThis.fs` (devices/services/fs.c, rooted in the app's own directory),
//! `globalThis.wifi` (wifi.rs) and `globalThis.clock`, the system's time zone.
use crate::{net::Net, wifi::Wifi};
use pocket_guest_rquickjs::RquickjsGuest;
use pocket_linux_worker::{contract_response_bytes, WorkerDomain};
use pocket_runtime::{Guest, GuestEnvironment, GuestFrame, OpContext, RuntimeError};
use rquickjs::{Ctx, Function, Object};
use std::{
    cell::RefCell,
    ffi::{c_char, c_int, CStr, CString},
    path::PathBuf,
    rc::Rc,
};

const CONTRACT: &str = include_str!("../../pocket.host.json");

/// devices/services/fs.h. One tree is bound at a time, as one guest lives at a time.
mod c {
    use super::*;
    extern "C" {
        pub fn fs_bind(root: *const c_char, temp: *const c_char, quota: u64) -> bool;
        pub fn fs_unbind();
        pub fn fs_read(path: *const u8, length: usize, offset: f64, max: f64) -> *const c_char;
        pub fn fs_write(path: *const u8, length: usize, data: *const u8, data_length: usize, mode: c_int) -> c_int;
        pub fn fs_remove(path: *const u8, length: usize, recursive: c_int) -> c_int;
        pub fn fs_list(path: *const u8, length: usize, offset: f64) -> *const c_char;
        pub fn fs_stat(path: *const u8, length: usize) -> *const c_char;
        pub fn fs_mkdir(path: *const u8, length: usize) -> c_int;
        pub fn fs_rename(from: *const u8, from_length: usize, to: *const u8, to_length: usize) -> c_int;
        pub fn fs_usage() -> *const c_char;
        pub fn fs_last_error() -> *const c_char;
    }
}
/// FS_DEFAULT_QUOTA_BYTES, the largest store an applet may declare.
const FS_QUOTA_BYTES: u64 = 4 * 1024 * 1024;

fn text(line: *const c_char) -> String {
    if line.is_null() {
        return String::new();
    }
    // SAFETY: the module's lines are NUL-terminated and live until its next op.
    unsafe { CStr::from_ptr(line) }.to_string_lossy().into_owned()
}

fn install_fs(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    let fs = Object::new(ctx.clone())?;
    fs.set("read", Function::new(ctx.clone(), |p: String, offset: f64, max: f64| text(unsafe { c::fs_read(p.as_ptr(), p.len(), offset, max) }))?)?;
    fs.set("write", Function::new(ctx.clone(), |p: String, d: String, mode: c_int| unsafe { c::fs_write(p.as_ptr(), p.len(), d.as_ptr(), d.len(), mode) })?)?;
    fs.set("remove", Function::new(ctx.clone(), |p: String, recursive: c_int| unsafe { c::fs_remove(p.as_ptr(), p.len(), recursive) })?)?;
    fs.set("list", Function::new(ctx.clone(), |p: String, offset: f64| text(unsafe { c::fs_list(p.as_ptr(), p.len(), offset) }))?)?;
    fs.set("stat", Function::new(ctx.clone(), |p: String| text(unsafe { c::fs_stat(p.as_ptr(), p.len()) }))?)?;
    fs.set("mkdir", Function::new(ctx.clone(), |p: String| unsafe { c::fs_mkdir(p.as_ptr(), p.len()) })?)?;
    fs.set("rename", Function::new(ctx.clone(), |a: String, b: String| unsafe { c::fs_rename(a.as_ptr(), a.len(), b.as_ptr(), b.len()) })?)?;
    fs.set("usage", Function::new(ctx.clone(), || text(unsafe { c::fs_usage() }))?)?;
    fs.set("lastError", Function::new(ctx.clone(), || text(unsafe { c::fs_last_error() }))?)?;
    ctx.globals().set("fs", fs)
}

fn install_wifi(ctx: &Ctx<'_>, wifi: &Rc<Wifi>) -> rquickjs::Result<()> {
    let object = Object::new(ctx.clone())?;
    let w = wifi.clone();
    object.set("status", Function::new(ctx.clone(), move || w.status())?)?;
    let w = wifi.clone();
    object.set("setEnabled", Function::new(ctx.clone(), move |on: bool| w.set_enabled(on))?)?;
    let w = wifi.clone();
    object.set("connect", Function::new(ctx.clone(), move |slot: i32| w.connect(slot))?)?;
    let w = wifi.clone();
    object.set("scan", Function::new(ctx.clone(), move || w.scan())?)?;
    let w = wifi.clone();
    object.set("join", Function::new(ctx.clone(), move |ssid: String, pass: String| w.join(ssid, pass))?)?;
    let w = wifi.clone();
    object.set("forget", Function::new(ctx.clone(), move |slot: i32| w.forget(slot))?)?;
    let w = wifi.clone();
    object.set("disconnect", Function::new(ctx.clone(), move || w.disconnect())?)?;
    ctx.globals().set("wifi", object)
}

/// Minutes east of UTC by the system's time zone now.
fn offset_minutes() -> i32 {
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut local: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut local).is_null() {
            return 0;
        }
        (local.tm_gmtoff / 60) as i32
    }
}

/// `globalThis.clock` (runtime/src/clock.ts).
fn install_clock(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    let clock = Object::new(ctx.clone())?;
    clock.set("offsetMinutes", Function::new(ctx.clone(), offset_minutes)?)?;
    ctx.globals().set("clock", clock)
}

/// What the program keeps for every guest of the table.
#[derive(Clone)]
pub struct Services {
    pub net: Net,
    pub wifi: Rc<Wifi>,
    /// Each app's directory: `<data>/<output>/data` and its staging.
    pub data: PathBuf,
}

pub struct ZeroGuest {
    inner: RquickjsGuest,
    domain: WorkerDomain,
    services: Services,
    output: String,
    /// Why the guest stopped, for the launcher's message.
    failure: Rc<RefCell<Option<String>>>,
}

impl ZeroGuest {
    pub fn new(services: Services, output: String, failure: Rc<RefCell<Option<String>>>) -> Self {
        let domain = WorkerDomain::with_response_bytes(Box::new(services.net.clone()), contract_response_bytes(CONTRACT));
        Self { inner: RquickjsGuest::default(), domain, services, output, failure }
    }
    fn fail(&self, message: String) -> RuntimeError {
        eprintln!("pocket-shell-zero: {}: {message}", self.output);
        self.failure.borrow_mut().get_or_insert(message);
        RuntimeError::Guest
    }
    fn checked(&self, result: Result<(), RuntimeError>) -> Result<(), RuntimeError> {
        result.map_err(|error| match error {
            RuntimeError::Guest => self.fail(self.inner.last_error().unwrap_or("the app stopped without a message").to_string()),
            other => other,
        })
    }
}

impl Guest for ZeroGuest {
    fn initialize(&mut self, ops: OpContext, environment: &GuestEnvironment<'_>) -> Result<(), RuntimeError> {
        let started = self.inner.initialize(ops, environment);
        self.checked(started)?;
        let home = self.services.data.join(&self.output);
        let path = |name: &str| CString::new(home.join(name).to_string_lossy().into_owned()).map_err(|_| RuntimeError::InvalidConfiguration);
        std::fs::create_dir_all(&home).map_err(|e| self.fail(format!("{}: {e}", home.display())))?;
        let (root, temp) = (path("data")?, path("fs-tmp")?);
        if !unsafe { c::fs_bind(root.as_ptr(), temp.as_ptr(), FS_QUOTA_BYTES) } {
            return Err(self.fail(format!("cannot use {}", home.display())));
        }
        let installed = self.inner.with(|ctx| {
            install_fs(&ctx)?;
            install_clock(&ctx)?;
            install_wifi(&ctx, &self.services.wifi)
        });
        if let Some(Err(error)) = installed {
            return Err(self.fail(format!("host namespaces: {error}")));
        }
        self.domain.start(&self.inner, environment).map_err(|message| self.fail(format!("worker: {message}")))
    }
    fn evaluate(&mut self, code: &[u8]) -> Result<(), RuntimeError> {
        let result = self.inner.evaluate(code);
        self.checked(result)
    }
    fn frame(&mut self, frame: &GuestFrame<'_>) -> Result<(), RuntimeError> {
        self.domain.latch(&self.inner).map_err(|message| self.fail(format!("worker: {message}")))?;
        let result = self.inner.frame(frame);
        self.checked(result)
    }
    fn collect(&mut self) -> Result<(), RuntimeError> {
        let result = self.inner.collect();
        self.checked(result)
    }
    fn shutdown(&mut self) {
        self.domain.stop(&self.inner);
        self.inner.shutdown();
        unsafe { c::fs_unbind() };
    }
}
