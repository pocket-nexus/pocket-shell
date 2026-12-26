// SPDX-License-Identifier: GPL-3.0-or-later
//! The primary surface has no screen on the Zero: the system's picture there
//! (the agent's stage on a 3DS) is not drawn. The runtime requires a primary
//! display, so this output and its renderer accept a frame and draw nothing.
use pocket_drivers::*;

pub struct Unseen {
    size: [u32; 2],
    sequence: u64,
}

impl Unseen {
    pub fn new(size: [u32; 2]) -> Self {
        Self { size, sequence: 0 }
    }
}

impl DisplayOutput for Unseen {
    type Token = u64;
    fn descriptor(&self) -> DisplayDescriptor {
        DisplayDescriptor::new(DisplayRole::Primary, self.size[0], self.size[1], PixelFormat::Rgba8888, self.size[0] as usize * 4, TargetOwnership::DeviceOwned)
    }
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError> {
        Ok(Target::DeviceOwned(DeviceTarget::new(1, region, PixelFormat::Rgba8888)))
    }
    fn flush(&mut self, _: &[Rect]) -> Result<u64, DisplayError> {
        self.sequence += 1;
        Ok(self.sequence)
    }
    fn wait(&mut self, _: u64) -> Result<(), DisplayError> {
        Ok(())
    }
    fn vsync(&mut self) -> VsyncSource {
        VsyncSource::Timer
    }
}

pub struct Undrawn;

impl Renderer for Undrawn {
    type Submission = ();
    fn descriptor(&self) -> RendererDescriptor {
        RendererDescriptor::new(&[PixelFormat::Rgba8888], TargetOwnership::DeviceOwned, Synchronization::Immediate, pocket_spec::DRAW_LIST_VERSION, false).unwrap()
    }
    fn render(&mut self, _: &mut FrameInput<'_>) -> Result<(), RenderError> {
        Ok(())
    }
    fn wait(&mut self, _: &()) -> Result<(), RenderError> {
        Ok(())
    }
    fn retire(&mut self, _: ()) {}
}
