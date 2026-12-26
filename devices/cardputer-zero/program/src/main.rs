// SPDX-License-Identifier: GPL-3.0-or-later
//! Pocket Shell on the CardputerZero (Raspberry Pi CM0, Linux): the launcher as
//! app 0 and the applets after it, on the HDMI touch panel. **One guest is
//! alive at a time.** A switch ends the running runtime, which frees its heap,
//! its textures and its workers, and boots the next bundle from disk
//! (apps.rs); the panel, the touch device, the HTTP threads and Wi-Fi live as
//! long as the program.
//!
//! `--shot DIR --script "…"` runs the same loop with a scripted finger and a
//! panel in memory (shot.rs).
use pocket_drivers::{Clock, InputClasses, InputFrameBuilder, InputSource};
use pocket_linux_hooks::{FileSource, MonotonicClock};
use pocket_linux_panel::touch;
#[cfg(target_os = "linux")]
use pocket_linux_panel::Panel;
use pocket_runtime::{timing::TickSchedule, Profile, Runtime, RuntimeConfig, RuntimeError};
use pocket_spec::btn;
use std::{
    cell::{Cell, RefCell},
    error::Error,
    path::PathBuf,
    rc::Rc,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};

mod apps;
mod ball;
mod guest;
mod net;
mod screen;
mod shot;
mod wifi;

#[allow(dead_code)] // The export defines every fact; the program reads some.
mod profile {
    include!(concat!(env!("OUT_DIR"), "/pocket_profile.rs"));
}

const HELP: &str = "pocket-shell-zero [--apps DIR] [--data DIR] [--app OUTPUT]
                  [--card /dev/dri/card0] [--connector HDMI-A-1]
                  [--touch /dev/input/eventN] [--touch-mount 0|90|180|270[-mirror]] [--log-touch] [--stats]
                  [--wifi wlan0] [--shot DIR --script \"30:shot 40:tap@100,200 90:shot\"]

DIR of --apps holds apps.json and the bundles (default apps/ beside the program); --data keeps
each app's files (default $HOME/.local/share/pocket-shell). The first app is the launcher.
SIGUSR1 writes the next frame to /tmp/pocket-shell-zero.ppm. SIGINT and SIGTERM end the program.";
/// The heap a guest may fill. The Zero has 227 MiB of memory for everything.
const HEAP_BYTES: usize = 48 * 1024 * 1024;
/// Frames a tap on the ball holds SELECT in the launcher.
const HOME_FRAMES: u32 = 2;
#[cfg(target_os = "linux")]
const CAPTURE: &str = "/tmp/pocket-shell-zero.ppm";

static STOP: AtomicBool = AtomicBool::new(false);
static CAPTURE_ASKED: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}
extern "C" fn ask_capture(_: libc::c_int) {
    CAPTURE_ASKED.store(true, Ordering::Relaxed);
}

fn error(value: impl std::fmt::Debug) -> Box<dyn Error> {
    format!("{value:?}").into()
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
struct Options {
    apps: PathBuf,
    data: PathBuf,
    first: Option<String>,
    card: PathBuf,
    connector: String,
    touch: Option<PathBuf>,
    mount: touch::Mount,
    log_touch: bool,
    stats: bool,
    wifi: String,
    shot: Option<PathBuf>,
    script: String,
}

fn options() -> Result<Option<Options>, Box<dyn Error>> {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/var/lib".into());
    let mut o = Options {
        apps: std::env::current_exe()?.with_file_name("apps"),
        data: home.join(".local/share/pocket-shell"),
        first: None,
        card: "/dev/dri/card0".into(),
        connector: "HDMI-A-1".into(),
        touch: None,
        mount: touch::Mount::default(),
        log_touch: false,
        stats: false,
        wifi: "wlan0".into(),
        shot: None,
        script: String::new(),
    };
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--help" => {
                println!("{HELP}");
                return Ok(None);
            }
            "--apps" => o.apps = value()?.into(),
            "--data" => o.data = value()?.into(),
            "--app" => o.first = Some(value()?),
            "--card" => o.card = value()?.into(),
            "--connector" => o.connector = value()?,
            "--touch" => o.touch = Some(value()?.into()),
            "--touch-mount" => {
                let text = value()?;
                o.mount = touch::Mount::parse(&text).ok_or_else(|| format!("--touch-mount {text}: not 0, 90, 180 or 270, with or without -mirror"))?;
            }
            "--log-touch" => o.log_touch = true,
            "--stats" => o.stats = true,
            "--wifi" => o.wifi = value()?,
            "--shot" => o.shot = Some(value()?.into()),
            "--script" => o.script = value()?,
            _ => return Err(format!("unknown option {arg}").into()),
        }
    }
    Ok(Some(o))
}

/// SELECT, the launcher's home control, for the frames a ball tap leaves.
struct HomeButton(Rc<Cell<u32>>);
impl InputSource for HomeButton {
    fn classes(&self) -> InputClasses {
        InputClasses::BUTTONS
    }
    fn poll(&mut self, frame: &mut InputFrameBuilder) {
        let left = self.0.get();
        if left > 0 {
            self.0.set(left - 1);
            frame.buttons |= btn::SELECT;
        }
    }
}

/// Where a guest's auxiliary surface goes.
enum Output {
    #[cfg(target_os = "linux")]
    Panel(Panel, touch::Glass),
    Memory(shot::Shot),
}

#[cfg_attr(not(target_os = "linux"), allow(irrefutable_let_patterns))]
impl Output {
    fn shot(&self) -> Option<&shot::Shot> {
        if let Output::Memory(shot) = self {
            return Some(shot);
        }
        None
    }
}

struct Program {
    options: Options,
    profile: Profile,
    table: apps::Shared,
    ball: ball::Shared,
    home: Rc<Cell<u32>>,
    services: guest::Services,
    output: Output,
}

/// One second of frames, for --stats.
#[derive(Default)]
struct Stats {
    frames: u32,
    presented: u32,
    advance_ms: f32,
    worst_ms: f32,
    total_ms: f32,
}

impl Program {
    fn boot(&self, index: usize, failure: &Rc<RefCell<Option<String>>>) -> Result<Runtime, Box<dyn Error>> {
        let (bundle, output) = {
            let table = self.table.borrow();
            (table.bundle(index), table.app(index).output.clone())
        };
        let profile = &self.profile;
        let panel = profile.auxiliary.ok_or("the contract has no auxiliary display")?;
        let mut runtime = Runtime::new(RuntimeConfig {
            profile_hash: profile::PROFILE_HASH,
            host_abi: profile::HOST_ABI,
            heap_limit: HEAP_BYTES,
            frame_buffer_budget: panel[0] as usize * panel[1] as usize * 8,
            profile: profile.clone(),
        })
        .map_err(error)?;
        let undrawn = runtime.add_renderer(screen::Undrawn).map_err(error)?;
        runtime.add_display(screen::Unseen::new(profile.viewport), undrawn).map_err(error)?;
        match &self.output {
            #[cfg(target_os = "linux")]
            Output::Panel(screen, glass) => {
                let (renderer, display) = screen.attach(pocket_drivers::DisplayRole::Auxiliary)?;
                let renderer = runtime.add_renderer(renderer).map_err(error)?;
                runtime.add_display(display, renderer).map_err(error)?;
                let surface = touch::Surface { index: 1, extent: profile.auxiliary_logical[0], mount: self.options.mount };
                let router = touch::Router::new(ball::Filter(self.ball.clone()), surface, self.options.log_touch);
                let source = touch::Touch::new(router, glass.clone());
                runtime.add_input_source(Box::new(source)).map_err(error)?;
            }
            Output::Memory(shot) => {
                let renderer = pocket_raster::RasterRenderer::new(profile.density).map_err(error)?;
                let renderer = runtime.add_renderer(renderer).map_err(error)?;
                runtime.add_display(shot.display()?, renderer).map_err(error)?;
                runtime.add_input_source(shot.input()).map_err(error)?;
            }
        }
        runtime.add_input_source(Box::new(HomeButton(self.home.clone()))).map_err(error)?;
        runtime.add_provider(Box::new(apps::Ops(self.table.clone()))).map_err(error)?;
        runtime.set_package_source(Box::new(FileSource::open(&bundle)?)).map_err(error)?;
        runtime.set_guest(Box::new(guest::ZeroGuest::new(self.services.clone(), output, failure.clone()))).map_err(error)?;
        runtime.boot().map_err(error)?;
        Ok(runtime)
    }

    /// One frame: the guest advances, and the panel gets a frame when the
    /// auxiliary draw list differs from the last one it got.
    fn frame(&self, runtime: &mut Runtime, shown: &mut Vec<u32>, stats: &mut Stats) -> Result<(), RuntimeError> {
        let started = Instant::now();
        let capture = CAPTURE_ASKED.swap(false, Ordering::Relaxed);
        #[cfg(target_os = "linux")]
        if let (true, Output::Panel(screen, _)) = (capture, &self.output) {
            screen.capture(CAPTURE.into());
        }
        runtime.advance()?;
        stats.advance_ms += started.elapsed().as_secs_f32() * 1000.0;
        let changed = {
            let ops = runtime.op_context();
            let mut state = ops.core_mut()?;
            match state.ui.draw_auxiliary() {
                Some(list) if list.words != *shown => {
                    shown.clone_from(&list.words);
                    true
                }
                _ => false,
            }
        };
        if changed || capture {
            runtime.present()?;
            stats.presented += 1;
        } else {
            runtime.skip_presentation()?;
        }
        stats.frames += 1;
        let spent = started.elapsed().as_secs_f32() * 1000.0;
        stats.total_ms += spent;
        stats.worst_ms = stats.worst_ms.max(spent);
        Ok(())
    }

    fn show_ball(&self) -> std::io::Result<()> {
        #[cfg(target_os = "linux")]
        if let Output::Panel(screen, _) = &self.output {
            let mut ball = self.ball.borrow_mut();
            if screen.lit() && ball.take_changed() {
                let density = self.profile.density as f32;
                let at = ball.position().map(|n| n * density);
                let px = (ball::SIZE * density) as u32;
                return screen.show_overlay(at, px, ball.pressed() as usize, |face| ball::paint(px, face == 1));
            }
        }
        Ok(())
    }

    /// Runs the guest at `index` until a switch, a stop or its failure.
    fn guest(&self, index: usize) -> Result<(), Box<dyn Error>> {
        let started = Instant::now();
        let failure = Rc::new(RefCell::new(None));
        self.table.borrow_mut().boot(index);
        let output = self.table.borrow().app(index).output.clone();
        let stopped = |reason: String| -> Result<(), Box<dyn Error>> {
            let message = failure.borrow_mut().take().unwrap_or(reason);
            if index == 0 {
                return Err(format!("the launcher stopped: {message}").into());
            }
            eprintln!("pocket-shell-zero: {output} stopped: {message}");
            self.table.borrow_mut().fail(message);
            Ok(())
        };
        let mut runtime = match self.boot(index, &failure) {
            Ok(runtime) => runtime,
            Err(error) => return stopped(error.to_string()),
        };
        eprintln!("pocket-shell-zero: {output} booted in {} ms", started.elapsed().as_millis());
        let cadence = runtime.timing().ok_or("the package did not boot")?.cadence_hz;
        let mut clock = MonotonicClock::default();
        let mut schedule = TickSchedule::new(cadence, clock.now(), 1).map_err(error)?;
        let (mut shown, mut stats, mut first, mut second) = (Vec::new(), Stats::default(), true, Instant::now());
        while !STOP.load(Ordering::Relaxed) {
            if let Some(shot) = self.output.shot() {
                if !shot.before(&self.ball) {
                    STOP.store(true, Ordering::Relaxed);
                    break;
                }
            }
            schedule.wait_next(&mut clock).map_err(error)?;
            if let Err(error) = self.frame(&mut runtime, &mut shown, &mut stats) {
                let reason = format!("{error:?}");
                drop(runtime);
                return stopped(reason);
            }
            if first && stats.presented > 0 {
                first = false;
                eprintln!("pocket-shell-zero: {output} first frame after {} ms", started.elapsed().as_millis());
            }
            self.show_ball()?;
            if self.ball.borrow_mut().take_tap() {
                if index == 0 {
                    self.home.set(HOME_FRAMES);
                } else {
                    self.table.borrow_mut().summon();
                }
            }
            if let Some(shot) = self.output.shot() {
                shot.after()?;
            }
            if self.options.stats && second.elapsed().as_secs() >= 1 {
                let n = stats.frames.max(1) as f32;
                eprintln!(
                    "stats {output}: {} frames, {} presented, advance {:.1} ms, frame {:.1} ms, worst {:.1} ms",
                    stats.frames, stats.presented, stats.advance_ms / n, stats.total_ms / n, stats.worst_ms
                );
                (stats, second) = (Stats::default(), Instant::now());
            }
            if self.table.borrow().switching() {
                break;
            }
        }
        runtime.shutdown().map_err(error)?;
        Ok(())
    }
}

fn run(options: Options) -> Result<(), Box<dyn Error>> {
    let profile = profile::profile().ok_or("missing exported profile")?;
    let panel = profile.auxiliary.ok_or("the contract has no auxiliary display")?;
    let extent = profile.auxiliary_logical[0];
    let table = apps::Table::load(&options.apps)?;
    let first = match &options.first {
        Some(output) => table.find(output).ok_or_else(|| format!("no app {output} in {}", options.apps.display()))?,
        None => 0,
    };
    let output = match &options.shot {
        Some(directory) => Output::Memory(shot::Shot::new(directory.clone(), &options.script, panel)?),
        #[cfg(target_os = "linux")]
        None => Output::Panel(Panel::open(&options.card, &options.connector, panel)?, touch::Glass::open(options.touch.clone(), extent)),
        #[cfg(not(target_os = "linux"))]
        None => return Err("the panel and the touch device need Linux; use --shot".into()),
    };
    std::fs::create_dir_all(&options.data).map_err(|e| format!("{}: {e}", options.data.display()))?;
    let services = guest::Services {
        net: net::Net::start(options.data.join("store"))?,
        wifi: Rc::new(wifi::Wifi::start(&options.wifi)?),
        data: options.data.clone(),
    };
    for (signal, handler) in [(libc::SIGINT, stop as *const ()), (libc::SIGTERM, stop as *const ()), (libc::SIGUSR1, ask_capture as *const ())] {
        unsafe { libc::signal(signal, handler as libc::sighandler_t) };
    }
    let program = Program {
        options,
        profile,
        table: Rc::new(RefCell::new(table)),
        ball: Rc::new(RefCell::new(ball::Ball::new(extent))),
        home: Rc::new(Cell::new(0)),
        services,
        output,
    };
    let mut next = first;
    while !STOP.load(Ordering::Relaxed) {
        program.guest(next)?;
        next = program.table.borrow_mut().take_pending().unwrap_or(0);
    }
    Ok(())
}

fn main() {
    if let Err(error) = options().and_then(|options| options.map_or(Ok(()), run)) {
        eprintln!("pocket-shell-zero: {error}");
        std::process::exit(1);
    }
}
