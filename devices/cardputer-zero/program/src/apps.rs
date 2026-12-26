// SPDX-License-Identifier: GPL-3.0-or-later
//! The app table and app switching (spec ops 39 to 41). The build writes
//! `apps.json` beside the bundles (`<output>.pkb`): the launcher, then the
//! applets. One guest is alive at a time; a switch is a whole-guest swap
//! main.rs performs after a frame. An applet that cannot run returns to the
//! launcher, which shows `lastError`.
use pocket_runtime::{OpArg, OpProvider, OpResult, RuntimeError};
use pocketjs_core::Ui;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    error::Error,
    path::{Path, PathBuf},
    rc::Rc,
};

pub struct App {
    pub output: String,
    pub id: String,
    pub title: String,
    pub version: String,
    pub bytes: u64,
}

pub struct Table {
    directory: PathBuf,
    apps: Vec<App>,
    current: usize,
    /// The applet the last summon interrupted.
    resume: Option<usize>,
    last_error: Option<(usize, String)>,
    pending: Option<usize>,
}

pub type Shared = Rc<RefCell<Table>>;

impl Table {
    pub fn load(directory: &Path) -> Result<Self, Box<dyn Error>> {
        let path = directory.join("apps.json");
        let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let rows: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        let field = |row: &Value, name: &str| row[name].as_str().unwrap_or_default().to_string();
        let mut apps = Vec::new();
        for row in rows["apps"].as_array().ok_or("apps.json has no apps")? {
            let output = field(row, "output");
            if output.is_empty() || !output.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)) || output.starts_with('.') {
                return Err(format!("apps.json names an output {output:?}").into());
            }
            let bundle = directory.join(format!("{output}.pkb"));
            let bytes = std::fs::metadata(&bundle).map_err(|e| format!("{}: {e}", bundle.display()))?.len();
            apps.push(App { output, id: field(row, "id"), title: field(row, "title"), version: field(row, "version"), bytes });
        }
        if apps.is_empty() {
            return Err("apps.json lists no launcher".into());
        }
        Ok(Self { directory: directory.into(), apps, current: 0, resume: None, last_error: None, pending: None })
    }
    pub fn find(&self, output: &str) -> Option<usize> {
        self.apps.iter().position(|app| app.output == output)
    }
    pub fn app(&self, index: usize) -> &App {
        &self.apps[index]
    }
    pub fn bundle(&self, index: usize) -> PathBuf {
        self.directory.join(format!("{}.pkb", self.apps[index].output))
    }
    pub fn boot(&mut self, index: usize) {
        self.current = index;
        self.pending = None;
    }
    pub fn launch(&mut self, output: &str) -> bool {
        let Some(index) = self.find(output) else { return false };
        self.resume = None;
        self.last_error = None;
        self.pending = Some(index);
        true
    }
    /// The home control in an applet: the launcher, with a way back.
    pub fn summon(&mut self) {
        if self.current != 0 {
            self.resume = Some(self.current);
            self.pending = Some(0);
        }
    }
    /// The running applet stopped: the launcher, with the reason.
    pub fn fail(&mut self, message: String) {
        self.last_error = Some((self.current, message));
        self.resume = None;
        self.pending = Some(0);
    }
    pub fn switching(&self) -> bool {
        self.pending.is_some()
    }
    pub fn take_pending(&mut self) -> Option<usize> {
        self.pending.take()
    }
    fn json(&self) -> String {
        json!({
            "apps": self.apps.iter().map(|app| json!({
                "output": app.output, "id": app.id, "title": app.title, "version": app.version, "bytes": app.bytes,
            })).collect::<Vec<_>>(),
            "launcher": self.apps[0].output,
            "current": self.apps[self.current].output,
            "resume": self.resume.map(|index| &self.apps[index].output),
            "lastError": self.last_error.as_ref().map(|(index, message)| json!({ "output": self.apps[*index].output, "message": message })),
        })
        .to_string()
    }
}

pub struct Ops(pub Shared);

impl OpProvider for Ops {
    fn supports_op(&self, op: u16) -> bool {
        matches!(op, 39..=41)
    }
    fn dispatch(&mut self, _: &mut Ui, op: u16, args: &[OpArg<'_>]) -> Result<OpResult, RuntimeError> {
        Ok(match op {
            39 => OpResult::Bytes(self.0.borrow().json().into_bytes()),
            40 => {
                let Some(OpArg::Bytes(output)) = args.first() else { return Err(RuntimeError::InvalidArgument) };
                let output = std::str::from_utf8(output).map_err(|_| RuntimeError::InvalidArgument)?;
                OpResult::Integer(self.0.borrow_mut().launch(output) as i64)
            }
            // No frozen frame: the launcher draws no switcher here.
            41 => OpResult::Integer(-1),
            _ => return Err(RuntimeError::UnsupportedOperation),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Table {
        let app = |output: &str| App { output: output.into(), id: format!("id.{output}"), title: output.into(), version: "1".into(), bytes: 1 };
        Table { directory: "/x".into(), apps: vec![app("shell"), app("hn"), app("notes")], current: 0, resume: None, last_error: None, pending: None }
    }

    #[test]
    fn a_summon_keeps_the_way_back_and_a_launch_drops_it() {
        let mut t = table();
        t.summon();
        assert_eq!(t.take_pending(), None, "the launcher summons nothing");
        assert!(t.launch("hn"));
        assert!(!t.launch("absent"));
        let next = t.take_pending().unwrap();
        t.boot(next);
        t.summon();
        assert_eq!(t.take_pending(), Some(0));
        t.boot(0);
        let state: Value = serde_json::from_str(&t.json()).unwrap();
        assert_eq!(state["resume"], "hn");
        assert_eq!(state["current"], "shell");
        assert!(t.launch("notes"));
        assert_eq!(serde_json::from_str::<Value>(&t.json()).unwrap()["resume"], Value::Null);
    }

    #[test]
    fn a_failed_applet_reports_its_name_and_reason() {
        let mut t = table();
        t.boot(2);
        t.fail("no memory".into());
        assert_eq!(t.take_pending(), Some(0));
        let state: Value = serde_json::from_str(&t.json()).unwrap();
        assert_eq!(state["lastError"]["output"], "notes");
        assert_eq!(state["lastError"]["message"], "no memory");
    }
}
