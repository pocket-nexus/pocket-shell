// SPDX-License-Identifier: GPL-3.0-or-later
//! The home ball: the launcher's home control on a device with no home
//! button, as on the Tab5 (devices/m5stack/programs/m5stack-tab5/main/main.c).
//! It floats over the picture. **A contact that lands on the ball belongs to it
//! until the finger lifts, and the guest never sees it**: a tap goes home, a
//! finger that travels drags the ball. The display shows it on a KMS plane of
//! its own, so moving it renders nothing (`Panel::show_overlay` of
//! pocket-linux-panel).
use std::{cell::RefCell, rc::Rc};

/// Logical pixels.
pub const SIZE: f32 = 56.0;
const INSET: f32 = 8.0;
/// Travel that makes a contact a drag.
const SLOP: f32 = 8.0;

struct Finger {
    id: u32,
    grab: [f32; 2],
    down: [f32; 2],
    dragging: bool,
}

pub struct Ball {
    screen: [f32; 2],
    at: [f32; 2],
    finger: Option<Finger>,
    taps: u32,
    changed: bool,
}

pub type Shared = Rc<RefCell<Ball>>;

impl Ball {
    pub fn new(screen: [u32; 2]) -> Self {
        let screen = [screen[0] as f32, screen[1] as f32];
        Self { screen, at: [screen[0] - SIZE - INSET, (screen[1] - SIZE) / 2.0], finger: None, taps: 0, changed: true }
    }
    pub fn position(&self) -> [f32; 2] {
        self.at
    }
    pub fn pressed(&self) -> bool {
        self.finger.is_some()
    }
    fn covers(&self, x: f32, y: f32) -> bool {
        let (dx, dy) = (x - self.at[0] - SIZE / 2.0, y - self.at[1] - SIZE / 2.0);
        dx * dx + dy * dy <= SIZE * SIZE / 4.0
    }
    /// The contacts down now, as (id, x, y), and which are new. Contacts of the
    /// ball are taken out; `fresh` tells whether an id landed this frame, so a
    /// finger that slides onto the ball from the picture stays the picture's.
    pub fn filter(&mut self, contacts: &mut Vec<(u32, f32, f32)>, fresh: impl Fn(u32) -> bool) {
        if let Some(finger) = &mut self.finger {
            match contacts.iter().position(|c| c.0 == finger.id) {
                Some(at) => {
                    let (_, x, y) = contacts.remove(at);
                    let travel = (x - finger.down[0]).hypot(y - finger.down[1]);
                    if travel > SLOP {
                        finger.dragging = true;
                    }
                    if finger.dragging {
                        let to = [
                            (x - finger.grab[0]).clamp(0.0, self.screen[0] - SIZE),
                            (y - finger.grab[1]).clamp(0.0, self.screen[1] - SIZE),
                        ];
                        if to != self.at {
                            self.at = to;
                            self.changed = true;
                        }
                    }
                }
                None => {
                    if !finger.dragging {
                        self.taps += 1;
                    }
                    self.finger = None;
                    self.changed = true;
                }
            }
        }
        if self.finger.is_none() {
            if let Some(at) = contacts.iter().position(|c| fresh(c.0) && self.covers(c.1, c.2)) {
                let (id, x, y) = contacts.remove(at);
                self.finger = Some(Finger { id, grab: [x - self.at[0], y - self.at[1]], down: [x, y], dragging: false });
                self.changed = true;
            }
        }
    }
    /// A tap from elsewhere: the headless script's `home`.
    pub fn tap(&mut self) {
        self.taps += 1;
    }
    pub fn take_tap(&mut self) -> bool {
        let tapped = self.taps > 0;
        self.taps = 0;
        tapped
    }
    pub fn take_changed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }
}

/// The ball in front of the touch panel's contacts.
pub struct Filter(pub Shared);
impl pocket_linux_panel::touch::ContactFilter for Filter {
    fn filter(&mut self, contacts: &mut Vec<(u32, f32, f32)>, fresh: &dyn Fn(u32) -> bool) {
        self.0.borrow_mut().filter(contacts, fresh);
    }
}

/// The ball's face as premultiplied ARGB, `px` pixels square: a dark
/// translucent disc with a light rounded square, brighter while pressed.
pub fn paint(px: u32, pressed: bool) -> Vec<u32> {
    let unit = px as f32 / SIZE;
    let center = px as f32 / 2.0;
    let mut out = Vec::with_capacity((px * px) as usize);
    for y in 0..px {
        for x in 0..px {
            let (dx, dy) = (x as f32 + 0.5 - center, y as f32 + 0.5 - center);
            let disc = (center - dx.hypot(dy)).clamp(0.0, 1.0);
            // The mark's outline: a rounded square ring, 11 across from the
            // middle, 5 in corner radius and 2.5 wide.
            let (half, radius) = (11.0 * unit, 5.0 * unit);
            let (qx, qy) = (dx.abs() - half + radius, dy.abs() - half + radius);
            let distance = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius;
            let ring = (1.25 * unit - distance.abs() + 0.5).clamp(0.0, 1.0);
            let base = if pressed { 0.72 } else { 0.5 };
            let light = ring * if pressed { 1.0 } else { 0.85 };
            // The light mark over the disc of grey 24.
            let alpha = disc * (base + light * (1.0 - base));
            let value = disc * (base * (24.0 / 255.0) * (1.0 - light) + light);
            let (a, v) = ((alpha * 255.0 + 0.5) as u32, (value * 255.0 + 0.5) as u32);
            out.push(a << 24 | v << 16 | v << 8 | v);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: (f32, f32) = (324.0, 320.0);

    fn step(ball: &mut Ball, contacts: &[(u32, f32, f32)], fresh: &[u32]) -> Vec<(u32, f32, f32)> {
        let mut list = contacts.to_vec();
        ball.filter(&mut list, |id| fresh.contains(&id));
        list
    }

    #[test]
    fn a_tap_on_the_ball_goes_home_and_never_reaches_the_guest() {
        let mut ball = Ball::new([360, 640]);
        assert!(step(&mut ball, &[(3, HOME.0, HOME.1)], &[3]).is_empty());
        assert!(step(&mut ball, &[(3, HOME.0 + 2.0, HOME.1)], &[]).is_empty());
        assert!(!ball.take_tap());
        step(&mut ball, &[], &[]);
        assert!(ball.take_tap());
        assert!(!ball.take_tap());
    }

    #[test]
    fn a_drag_moves_the_ball_inside_the_screen_and_is_no_tap() {
        let mut ball = Ball::new([360, 640]);
        step(&mut ball, &[(0, HOME.0, HOME.1)], &[0]);
        step(&mut ball, &[(0, 40.0, 100.0)], &[]);
        assert_eq!(ball.position(), [12.0, 72.0]);
        step(&mut ball, &[(0, -90.0, 900.0)], &[]);
        assert_eq!(ball.position(), [0.0, 584.0]);
        step(&mut ball, &[], &[]);
        assert!(!ball.take_tap());
    }

    #[test]
    fn a_finger_that_slides_onto_the_ball_stays_the_pictures() {
        let mut ball = Ball::new([360, 640]);
        assert_eq!(step(&mut ball, &[(0, 20.0, 20.0)], &[0]).len(), 1);
        assert_eq!(step(&mut ball, &[(0, HOME.0, HOME.1)], &[]).len(), 1);
        // A second finger beside a held ball reaches the guest.
        step(&mut ball, &[], &[]);
        step(&mut ball, &[(1, HOME.0, HOME.1)], &[1]);
        assert_eq!(step(&mut ball, &[(1, HOME.0, HOME.1), (2, 50.0, 50.0)], &[2]), vec![(2, 50.0, 50.0)]);
    }

    #[test]
    fn the_face_is_premultiplied_and_round() {
        let face = paint(112, false);
        assert_eq!(face[0], 0);
        for pixel in face {
            let a = pixel >> 24;
            assert!((pixel >> 16 & 255) <= a && (pixel & 255) <= a);
        }
    }
}
