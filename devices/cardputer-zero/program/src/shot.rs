// SPDX-License-Identifier: GPL-3.0-or-later
//! The program without the panel: a script of taps and swipes, PocketJS's CPU
//! renderer and a panel in memory, on any system. Layout work and the tests of
//! app switching run here; the device never renders on the CPU.
//!
//! A script is a list of `<frame>:<event>` words, frames counted across app
//! switches: `tap@x,y` (held for four frames), `drag@x,y>x,y` (twelve frames),
//! `home` (a tap on the ball) or `shot`, which writes `<dir>/<frame>.ppm`.
//! The program exits after the last event.
use crate::ball;
use pocket_drivers::{Contact, DisplayRole, InputClasses, InputFrameBuilder, InputSource, Rect};
use pocket_linux_drm::{Display, Scanout};
use std::{
    cell::{Cell, RefCell},
    io,
    path::PathBuf,
    rc::Rc,
};

const TAP_FRAMES: u32 = 4;
const DRAG_FRAMES: u32 = 12;

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Drag([f32; 2], [f32; 2], u32),
    Home,
    Shot,
}

pub fn parse(script: &str) -> Result<Vec<(u32, Event)>, String> {
    let point = |text: &str| -> Option<[f32; 2]> {
        let (x, y) = text.split_once(',')?;
        Some([x.parse().ok()?, y.parse().ok()?])
    };
    script
        .split_whitespace()
        .map(|word| {
            let wrong = || format!("{word}: not <frame>:tap@x,y, drag@x,y>x,y, home or shot");
            let (frame, name) = word.split_once(':').ok_or_else(wrong)?;
            let event = if name == "shot" {
                Event::Shot
            } else if name == "home" {
                Event::Home
            } else if let Some(at) = name.strip_prefix("tap@").and_then(point) {
                Event::Drag(at, at, TAP_FRAMES)
            } else if let Some((from, to)) = name.strip_prefix("drag@").and_then(|rest| rest.split_once('>')) {
                Event::Drag(point(from).ok_or_else(wrong)?, point(to).ok_or_else(wrong)?, DRAG_FRAMES)
            } else {
                return Err(wrong());
            };
            Ok((frame.parse().map_err(|_| wrong())?, event))
        })
        .collect()
}

/// The panel's pixels: a flip copies the damaged rows and completes at once.
struct Panel {
    pixels: Rc<RefCell<Vec<u8>>>,
    width: usize,
}
impl Scanout for Panel {
    fn present(&mut self, _: usize, pixels: &[u8], damage: &[Rect]) -> io::Result<()> {
        let mut screen = self.pixels.borrow_mut();
        for r in damage {
            for y in r.y as usize..(r.y + r.height) as usize {
                let at = (y * self.width + r.x as usize) * 4;
                let end = at + r.width as usize * 4;
                screen[at..end].copy_from_slice(&pixels[at..end]);
            }
        }
        Ok(())
    }
    fn wait(&mut self) -> io::Result<()> {
        Ok(())
    }
    fn stop(&mut self) {}
}

struct Script {
    frame: Rc<Cell<u32>>,
    events: Rc<Vec<(u32, Event)>>,
}
impl InputSource for Script {
    fn classes(&self) -> InputClasses {
        InputClasses::CONTACT
    }
    fn poll(&mut self, out: &mut InputFrameBuilder) {
        let now = self.frame.get();
        for (index, (at, event)) in self.events.iter().enumerate() {
            let Event::Drag(from, to, frames) = event else { continue };
            if (*at..at + frames).contains(&now) {
                let t = (now - at) as f32 / (frames - 1) as f32;
                out.contacts.push(Contact {
                    surface: 1,
                    id: index as u32,
                    x: from[0] + (to[0] - from[0]) * t,
                    y: from[1] + (to[1] - from[1]) * t,
                    cancelled: false,
                });
            }
        }
    }
}

pub struct Shot {
    frame: Rc<Cell<u32>>,
    events: Rc<Vec<(u32, Event)>>,
    last: u32,
    directory: PathBuf,
    pixels: Rc<RefCell<Vec<u8>>>,
    size: [u32; 2],
}

impl Shot {
    pub fn new(directory: PathBuf, script: &str, size: [u32; 2]) -> Result<Self, String> {
        let events = parse(script)?;
        let last = events.iter().map(|(at, _)| *at).max().ok_or("--shot needs a --script")?;
        std::fs::create_dir_all(&directory).map_err(|e| format!("{}: {e}", directory.display()))?;
        let pixels = Rc::new(RefCell::new(vec![0; size[0] as usize * size[1] as usize * 4]));
        Ok(Self { frame: Rc::new(Cell::new(0)), events: Rc::new(events), last, directory, pixels, size })
    }
    pub fn display(&self) -> io::Result<Display<impl Scanout>> {
        let panel = Panel { pixels: self.pixels.clone(), width: self.size[0] as usize };
        Ok(Display::new(panel, self.size)?.with_role(DisplayRole::Auxiliary))
    }
    pub fn input(&self) -> Box<dyn InputSource> {
        Box::new(Script { frame: self.frame.clone(), events: self.events.clone() })
    }
    /// Before a frame: false once the script has ended.
    pub fn before(&self, ball: &ball::Shared) -> bool {
        let now = self.frame.get();
        if self.events.iter().any(|(at, event)| *at == now && *event == Event::Home) {
            ball.borrow_mut().tap();
        }
        now <= self.last
    }
    pub fn after(&self) -> io::Result<()> {
        let now = self.frame.get();
        if self.events.iter().any(|(at, event)| *at == now && *event == Event::Shot) {
            let mut out = format!("P6\n{} {}\n255\n", self.size[0], self.size[1]).into_bytes();
            out.extend(self.pixels.borrow().chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]));
            std::fs::write(self.directory.join(format!("{now}.ppm")), out)?;
        }
        self.frame.set(now + 1);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_script_names_frames_and_events() {
        let events = parse("3:tap@10,20 9:drag@1,2>3,4 12:home 30:shot").unwrap();
        assert_eq!(events[0], (3, Event::Drag([10.0, 20.0], [10.0, 20.0], TAP_FRAMES)));
        assert_eq!(events[1], (9, Event::Drag([1.0, 2.0], [3.0, 4.0], DRAG_FRAMES)));
        assert_eq!(events[2..], [(12, Event::Home), (30, Event::Shot)]);
        for wrong in ["shot", "x:shot", "3:tap@1", "3:jump"] {
            assert!(parse(wrong).is_err(), "{wrong}");
        }
    }
}
