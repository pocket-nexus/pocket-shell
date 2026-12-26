// SPDX-License-Identifier: GPL-3.0-or-later
//! `globalThis.wifi` (runtime/spec/wifi.ts) over NetworkManager. The state, the
//! network, the signal and the address come from the kernel on every read;
//! **`nmcli` runs only for the saved connections, a scan and a change**, on a
//! thread of its own, since one run takes a tenth of a second on the Zero.
use serde_json::json;
use std::{
    process::Command,
    sync::{
        mpsc::{channel, Sender},
        Arc, Mutex,
    },
};

enum Ask {
    Saved,
    Scan,
    Enable(bool),
    Connect(String),
    Join(String, String),
    Forget(String),
    Disconnect,
}

struct Saved {
    uuid: String,
    ssid: String,
}

struct Network {
    ssid: String,
    signal: u32,
    secure: bool,
}

#[derive(Default)]
struct State {
    saved: Vec<Saved>,
    networks: Vec<Network>,
    enabled: bool,
    scanning: bool,
    connecting: Option<String>,
    error: String,
}

pub struct Wifi {
    state: Arc<Mutex<State>>,
    asks: Sender<Ask>,
    interface: String,
}

impl Wifi {
    pub fn start(interface: &str) -> std::io::Result<Self> {
        let state = Arc::new(Mutex::new(State { enabled: true, ..State::default() }));
        let (asks, waiting) = channel();
        let (shared, device) = (state.clone(), interface.to_string());
        std::thread::Builder::new().name("wifi".into()).stack_size(256 * 1024).spawn(move || {
            while let Ok(ask) = waiting.recv() {
                carry_out(&shared, &device, ask);
            }
        })?;
        let _ = asks.send(Ask::Saved);
        Ok(Self { state, asks, interface: interface.into() })
    }
    pub fn status(&self) -> String {
        let link = link(&self.interface);
        let state = self.state.lock().unwrap();
        let name = if !state.enabled {
            "off"
        } else if state.connecting.is_some() {
            "connecting"
        } else if link.is_some() {
            "connected"
        } else {
            "idle"
        };
        let (ssid, bars, address) = match (&state.connecting, &link) {
            (Some(ssid), _) => (ssid.clone(), 0, String::new()),
            (None, Some(link)) if state.enabled => (link.ssid.clone(), bars_of_level(link.level), link.address.clone()),
            _ => Default::default(),
        };
        json!({
            "state": name,
            "ssid": ssid,
            "strength": bars,
            "address": address,
            "saved": state.saved.iter().enumerate().map(|(slot, s)| json!({ "slot": slot, "ssid": s.ssid })).collect::<Vec<_>>(),
            "error": state.error,
            "scanning": state.scanning,
            "networks": state.networks.iter().map(|n| json!({
                "ssid": n.ssid,
                "strength": bars_of_signal(n.signal),
                "signal": n.signal,
                "secure": n.secure,
                "saved": state.saved.iter().any(|s| s.ssid == n.ssid),
            })).collect::<Vec<_>>(),
        })
        .to_string()
    }
    fn uuid(&self, slot: i32) -> Option<(String, String)> {
        let state = self.state.lock().unwrap();
        state.saved.get(usize::try_from(slot).ok()?).map(|s| (s.uuid.clone(), s.ssid.clone()))
    }
    fn ask(&self, ask: Ask) -> bool {
        self.state.lock().unwrap().error.clear();
        self.asks.send(ask).is_ok()
    }
    pub fn set_enabled(&self, on: bool) -> bool {
        self.ask(Ask::Enable(on))
    }
    pub fn connect(&self, slot: i32) -> bool {
        let Some((uuid, ssid)) = self.uuid(slot) else { return false };
        self.state.lock().unwrap().connecting = Some(ssid);
        self.ask(Ask::Connect(uuid))
    }
    pub fn join(&self, ssid: String, passphrase: String) -> bool {
        if ssid.is_empty() || ssid.len() > 32 {
            return false;
        }
        self.state.lock().unwrap().connecting = Some(ssid.clone());
        self.ask(Ask::Join(ssid, passphrase))
    }
    pub fn forget(&self, slot: i32) -> bool {
        self.uuid(slot).is_some_and(|(uuid, _)| self.ask(Ask::Forget(uuid)))
    }
    pub fn scan(&self) -> bool {
        self.state.lock().unwrap().scanning = true;
        self.ask(Ask::Scan)
    }
    pub fn disconnect(&self) -> bool {
        self.ask(Ask::Disconnect)
    }
}

fn carry_out(state: &Mutex<State>, device: &str, ask: Ask) {
    let result = match &ask {
        Ask::Saved | Ask::Scan => Ok(String::new()),
        Ask::Enable(on) => nmcli(&["radio", "wifi", if *on { "on" } else { "off" }]),
        Ask::Connect(uuid) => nmcli(&["-w", "30", "connection", "up", "uuid", uuid]),
        Ask::Join(ssid, pass) if pass.is_empty() => nmcli(&["-w", "30", "device", "wifi", "connect", ssid]),
        Ask::Join(ssid, pass) => nmcli(&["-w", "30", "device", "wifi", "connect", ssid, "password", pass]),
        Ask::Forget(uuid) => nmcli(&["connection", "delete", "uuid", uuid]),
        Ask::Disconnect => nmcli(&["device", "disconnect", device]),
    };
    let networks = matches!(ask, Ask::Scan).then(|| nmcli(&["-t", "-f", "SSID,SIGNAL,SECURITY", "device", "wifi", "list", "--rescan", "yes"]));
    let saved = (!matches!(ask, Ask::Scan)).then(saved);
    let radio = nmcli(&["radio", "wifi"]);
    let mut state = state.lock().unwrap();
    state.connecting = None;
    if let Err(message) = result {
        state.error = message;
    }
    match networks {
        Some(Ok(text)) => state.networks = parse_networks(&text),
        Some(Err(message)) => state.error = message,
        None => {}
    }
    if matches!(ask, Ask::Scan) {
        state.scanning = false;
    }
    if let Some(Ok(saved)) = saved {
        state.saved = saved;
    }
    if let Ok(text) = radio {
        state.enabled = text.trim() != "disabled";
    }
}

fn nmcli(args: &[&str]) -> Result<String, String> {
    let output = Command::new("nmcli").args(args).env("LC_ALL", "C").output().map_err(|e| format!("nmcli: {e}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let line = text.lines().next().unwrap_or("NetworkManager refused");
    Err(line.trim_start_matches("Error: ").trim_end_matches('.').to_string())
}

fn saved() -> Result<Vec<Saved>, String> {
    let list = nmcli(&["-t", "-f", "UUID,TYPE", "connection", "show"])?;
    let mut out = Vec::new();
    for row in list.lines() {
        let row = fields(row);
        if row.get(1).map(String::as_str) == Some("802-11-wireless") {
            let ssid = nmcli(&["-g", "802-11-wireless.ssid", "connection", "show", "uuid", &row[0]])?;
            out.push(Saved { uuid: row[0].clone(), ssid: fields(ssid.trim_end()).join(":") });
        }
    }
    Ok(out)
}

/// One terse nmcli row: `:` separates and `\` escapes.
fn fields(row: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut chars = row.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.last_mut().unwrap().extend(chars.next()),
            ':' => out.push(String::new()),
            c => out.last_mut().unwrap().push(c),
        }
    }
    out
}

/// One entry per SSID, strongest first; hidden networks have no name to join.
fn parse_networks(text: &str) -> Vec<Network> {
    let mut out: Vec<Network> = Vec::new();
    for row in text.lines().map(fields) {
        let [ssid, signal, security] = row.as_slice() else { continue };
        if ssid.is_empty() {
            continue;
        }
        let signal = signal.parse().unwrap_or(0);
        match out.iter_mut().find(|n| n.ssid == *ssid) {
            Some(known) => known.signal = known.signal.max(signal),
            None => out.push(Network { ssid: ssid.clone(), signal, secure: !security.is_empty() && security != "--" }),
        }
    }
    out.sort_by(|a, b| b.signal.cmp(&a.signal));
    out
}

fn bars_of_signal(percent: u32) -> u32 {
    match percent {
        0..=29 => 0,
        30..=49 => 1,
        50..=69 => 2,
        _ => 3,
    }
}

fn bars_of_level(dbm: i32) -> u32 {
    match dbm {
        -60.. => 3,
        -70..=-61 => 2,
        -80..=-71 => 1,
        _ => 0,
    }
}

struct Link {
    ssid: String,
    level: i32,
    address: String,
}

/// The access point in use, from the kernel; None without one.
#[cfg(target_os = "linux")]
fn link(interface: &str) -> Option<Link> {
    let up = std::fs::read_to_string(format!("/sys/class/net/{interface}/operstate")).ok()?;
    if up.trim() != "up" {
        return None;
    }
    let wireless = std::fs::read_to_string("/proc/net/wireless").unwrap_or_default();
    let level = wireless
        .lines()
        .find_map(|line| line.trim().strip_prefix(interface)?.strip_prefix(':'))
        .and_then(|row| row.split_whitespace().nth(2)?.trim_end_matches('.').parse().ok())
        .unwrap_or(-100);
    let socket = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) };
    if socket < 0 {
        return None;
    }
    // struct iwreq and struct ifreq: a 16-byte name, then a 24-byte union.
    let mut name = [0u8; 40];
    name[..interface.len().min(15)].copy_from_slice(&interface.as_bytes()[..interface.len().min(15)]);
    let mut essid = [0u8; 33];
    let mut wireless = name;
    wireless[16..24].copy_from_slice(&(essid.as_mut_ptr() as usize).to_ne_bytes());
    wireless[24..26].copy_from_slice(&32u16.to_ne_bytes());
    const SIOCGIWESSID: u64 = 0x8B1B;
    let named = unsafe { libc::ioctl(socket, SIOCGIWESSID as _, wireless.as_mut_ptr()) } == 0;
    let length = u16::from_ne_bytes([wireless[24], wireless[25]]).min(32) as usize;
    let mut address = name;
    let addressed = unsafe { libc::ioctl(socket, libc::SIOCGIFADDR as _, address.as_mut_ptr()) } == 0;
    unsafe { libc::close(socket) };
    if !named || length == 0 {
        return None;
    }
    // sockaddr_in: family, port, then the address.
    let address = if addressed { format!("{}.{}.{}.{}", address[20], address[21], address[22], address[23]) } else { String::new() };
    Some(Link { ssid: String::from_utf8_lossy(&essid[..length]).into_owned(), level, address })
}
#[cfg(not(target_os = "linux"))]
fn link(_: &str) -> Option<Link> {
    Some(Link { ssid: "Pocket".into(), level: -52, address: "192.168.8.2".into() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terse_rows_unescape_and_networks_merge_by_name() {
        assert_eq!(fields(r"a\:b:c\\d"), ["a:b", "c\\d"]);
        let list = parse_networks("Home:40:WPA2\n:90:WPA2\nCafe\\: 2:55:\nHome:71:WPA2 WPA3\n");
        let rows: Vec<_> = list.iter().map(|n| (n.ssid.as_str(), n.signal, n.secure)).collect();
        assert_eq!(rows, [("Home", 71, true), ("Cafe: 2", 55, false)]);
    }
}
