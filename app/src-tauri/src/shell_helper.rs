//! `quartermaster.exe --shell-helper <pipe> [sandboxed]`: starts shells for the core and passes their input and
//! output along, with no window and none of the app loaded.
//!
//! It does what `src/shell-host.ts` does in a second `qm.exe`, from a program small enough that Windows does not
//! hold up the shells it starts (docs/adr/0038). The core is the only client of the named pipe it is given: it
//! takes one connection and ends with it, so its shells read the end of their input and end too.
//!
//! Every message, both ways: its length (u32), a kind (u8), the shell's id (u32), then its body. Numbers are
//! little-endian; `src/shell-link.ts` is the other side.

use std::collections::HashMap;
use std::ffi::c_void;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Handle = *mut c_void;

#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u64,
    event: Handle,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(name: *const u16, open: u32, mode: u32, instances: u32, out: u32, input: u32, timeout: u32, security: *const c_void) -> Handle;
    fn ConnectNamedPipe(pipe: Handle, overlapped: *mut Overlapped) -> i32;
    fn CreateEventW(security: *const c_void, manual: i32, set: i32, name: *const u16) -> Handle;
    fn CloseHandle(handle: Handle) -> i32;
    fn GetOverlappedResult(file: Handle, overlapped: *mut Overlapped, count: *mut u32, wait: i32) -> i32;
    fn ReadFile(file: Handle, buffer: *mut u8, size: u32, read: *mut u32, overlapped: *mut Overlapped) -> i32;
    fn WriteFile(file: Handle, buffer: *const u8, size: u32, written: *mut u32, overlapped: *mut Overlapped) -> i32;
    fn GetLastError() -> u32;
    fn GetCurrentProcess() -> Handle;
    fn AttachConsole(process: u32) -> i32;
    fn SetConsoleCP(page: u32) -> i32;
    fn SetConsoleOutputCP(page: u32) -> i32;
    fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32) -> i32;
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn SetTokenInformation(token: Handle, class: i32, info: *const c_void, size: u32) -> i32;
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const INVALID: Handle = -1isize as Handle;
const ERROR_IO_PENDING: u32 = 997;
const ERROR_PIPE_CONNECTED: u32 = 535;
/// How long the core has to connect before this process ends: the app may start it for a core that never comes.
const CONNECT_WITHIN: Duration = Duration::from_secs(60);

/// The pipe to the core, read by one thread and written by others: overlapped, as Windows would otherwise
/// make a write wait for the read under way.
#[derive(Clone, Copy)]
struct Pipe(Handle);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    fn listen(name: &str) -> Option<Pipe> {
        const PIPE_ACCESS_DUPLEX: u32 = 3;
        const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
        // Refused if the name is taken: nobody else can have been listening on it.
        const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
        const PIPE_REJECT_REMOTE_CLIENTS: u32 = 8;
        let wide: Vec<u16> = std::ffi::OsStr::new(name).encode_wide().chain([0]).collect();
        let handle = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                1 << 16,
                1 << 16,
                0,
                std::ptr::null(),
            )
        };
        (handle != INVALID).then_some(Pipe(handle))
    }

    /// Runs one overlapped call to its end: the bytes it moved, or None once the pipe has closed.
    fn run(&self, call: impl FnOnce(*mut Overlapped) -> i32) -> Option<u32> {
        unsafe {
            let event = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
            if event.is_null() {
                return None;
            }
            let mut overlapped = Overlapped { internal: 0, internal_high: 0, offset: 0, event };
            let mut count = 0;
            let begun = call(&mut overlapped) != 0 || GetLastError() == ERROR_IO_PENDING;
            let ended = begun && GetOverlappedResult(self.0, &mut overlapped, &mut count, 1) != 0;
            CloseHandle(event);
            ended.then_some(count)
        }
    }

    fn accept(&self) -> bool {
        let mut already = false;
        let connected = self.run(|overlapped| unsafe {
            let begun = ConnectNamedPipe(self.0, overlapped);
            already = begun == 0 && GetLastError() == ERROR_PIPE_CONNECTED;
            begun
        });
        already || connected.is_some()
    }

    fn read_exact(&self, buffer: &mut [u8]) -> Option<()> {
        let mut at = 0;
        while at < buffer.len() {
            let rest = &mut buffer[at..];
            let size = rest.len().min(1 << 20) as u32;
            let count = self.run(|overlapped| unsafe { ReadFile(self.0, rest.as_mut_ptr(), size, std::ptr::null_mut(), overlapped) })?;
            if count == 0 {
                return None;
            }
            at += count as usize;
        }
        Some(())
    }

    fn write_all(&self, mut bytes: &[u8]) -> Option<()> {
        while !bytes.is_empty() {
            let size = bytes.len().min(1 << 20) as u32;
            let count = self.run(|overlapped| unsafe { WriteFile(self.0, bytes.as_ptr(), size, std::ptr::null_mut(), overlapped) })?;
            bytes = &bytes[count as usize..];
        }
        Some(())
    }
}

// From the core.
const START: u8 = 1;
const WRITE: u8 = 2;
const WRITE_AND_END: u8 = 3;
const CANCEL: u8 = 4;
// To the core.
const STARTED: u8 = 1;
const FAILED: u8 = 2;
const STDOUT: u8 = 3;
const STDERR: u8 = 4;
const EXITED: u8 = 5;

/// Says one thing to the core. The core having gone ends this process, and with it every shell's input.
struct Teller {
    pipe: Pipe,
    one_at_a_time: Mutex<()>,
}

impl Teller {
    fn tell(&self, kind: u8, id: u32, body: &[u8]) {
        let mut message = Vec::with_capacity(9 + body.len());
        message.extend_from_slice(&(body.len() as u32 + 5).to_le_bytes());
        message.push(kind);
        message.extend_from_slice(&id.to_le_bytes());
        message.extend_from_slice(body);
        let _held = self.one_at_a_time.lock().unwrap();
        if self.pipe.write_all(&message).is_none() {
            std::process::exit(0);
        }
    }
}

/// Reads a message's body: numbers, and strings after their length.
struct Body<'a>(&'a [u8]);

impl Body<'_> {
    fn number(&mut self) -> Option<u32> {
        let (first, rest) = self.0.split_first_chunk::<4>()?;
        self.0 = rest;
        Some(u32::from_le_bytes(*first))
    }
    fn string(&mut self) -> Option<String> {
        let size = self.number()? as usize;
        let text = self.0.get(..size)?;
        self.0 = &self.0[size..];
        Some(String::from_utf8_lossy(text).into_owned())
    }
}

struct Start {
    cwd: String,
    argv: Vec<String>,
    env: Vec<(String, String)>,
}

fn start_of(body: &[u8]) -> Option<Start> {
    let mut body = Body(body);
    let cwd = body.string()?;
    let argv = (0..body.number()?).map(|_| body.string()).collect::<Option<Vec<_>>>()?;
    let env = (0..body.number()?).map(|_| Some((body.string()?, body.string()?))).collect::<Option<Vec<_>>>()?;
    (!argv.is_empty()).then_some(Start { cwd, argv, env })
}

/// A running shell: what is written to it, in order, and whether each output is still wanted.
struct Shell {
    input: Sender<(Vec<u8>, bool)>,
    unwanted: [Arc<Mutex<bool>>; 2],
}

type Shells = Arc<Mutex<HashMap<u32, Shell>>>;

/// Passes one output along to its end. Once cancelled it is still read, so the shell never waits on a full pipe.
fn pump(mut from: impl Read + Send + 'static, kind: u8, id: u32, to: Arc<Teller>, unwanted: Arc<Mutex<bool>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buffer = vec![0; 1 << 16];
        while let Ok(count @ 1..) = from.read(&mut buffer) {
            let off = unwanted.lock().unwrap();
            if !*off {
                to.tell(kind, id, &buffer[..count]);
            }
        }
        let mut off = unwanted.lock().unwrap();
        if !*off {
            *off = true;
            to.tell(kind, id, &[]);
        }
    })
}

/// Ctrl+C reaches every process of the console: the core decides what it ends. Not the null handler, which
/// the shells would inherit.
unsafe extern "system" fn ignore(_event: u32) -> i32 {
    1
}

/// Joins the hidden console of the first shell, for every later one to share, and sets it to UTF-8: a shell reads
/// its commands in its console's code page, which on most computers has no room for every letter. Done while the
/// shell is still loading, before it reads anything.
fn share_console(shell: u32) -> bool {
    const UTF_8: u32 = 65001;
    for _ in 0..100 {
        unsafe {
            if AttachConsole(shell) != 0 {
                SetConsoleCtrlHandler(Some(ignore), 1);
                SetConsoleCP(UTF_8);
                SetConsoleOutputCP(UTF_8);
                return true;
            }
        }
        // Its console is not made yet.
        std::thread::sleep(Duration::from_millis(1));
    }
    false
}

/// Starts one shell. `shared` is whether this process has the console they share, which the first brings.
fn start(id: u32, asked: Start, shells: &Shells, teller: &Arc<Teller>, shared: &mut bool) {
    let spawned = Command::new(&asked.argv[0])
        .args(&asked.argv[1..])
        .current_dir(&asked.cwd)
        // This program starts with no console, so without it the first shell would open a window.
        .creation_flags(if *shared { 0 } else { CREATE_NO_WINDOW })
        .env_clear()
        .envs(asked.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => return teller.tell(FAILED, id, format!("{}: {error}", asked.argv[0]).as_bytes()),
    };
    if !*shared {
        *shared = share_console(child.id());
    }
    let (input, written) = channel::<(Vec<u8>, bool)>();
    let unwanted = [Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))];
    let (mut stdin, stdout, stderr) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
    // On its own thread: a shell that does not read holds up nobody else, and one that has gone is no fault.
    std::thread::spawn(move || {
        for (bytes, end) in written {
            if stdin.write_all(&bytes).is_err() || end {
                break;
            }
        }
    });
    shells.lock().unwrap().insert(id, Shell { input, unwanted: unwanted.clone() });
    teller.tell(STARTED, id, &child.id().to_le_bytes());
    let [out, err] = unwanted;
    let pumps = [pump(stdout, STDOUT, id, teller.clone(), out), pump(stderr, STDERR, id, teller.clone(), err)];
    let (teller, shells) = (teller.clone(), shells.clone());
    std::thread::spawn(move || {
        let code = child.wait().ok().and_then(|status| status.code()).unwrap_or(1);
        teller.tell(EXITED, id, &code.to_le_bytes());
        for pump in pumps {
            let _ = pump.join();
        }
        shells.lock().unwrap().remove(&id);
    });
}

/// Puts this process at Windows' low integrity level, for good: what it starts from then on is at it too, and
/// can write only where a folder is labelled low (src/sandbox.ts).
fn lower_integrity() -> Result<(), String> {
    const TOKEN_QUERY: u32 = 0x8;
    const TOKEN_ADJUST_DEFAULT: u32 = 0x80;
    const TOKEN_INTEGRITY_LEVEL: i32 = 25;
    const SE_GROUP_INTEGRITY: u32 = 0x20;
    #[repr(C)]
    struct Label {
        sid: *const u8,
        attributes: u32,
    }
    // S-1-16-4096, the low mandatory level.
    let low: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 16, 0, 0x10, 0, 0];
    let label = Label { sid: low.as_ptr(), attributes: SE_GROUP_INTEGRITY };
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_ADJUST_DEFAULT, &mut token) == 0 {
            return Err(format!("Windows error {}", GetLastError()));
        }
        let size = (std::mem::size_of::<Label>() + low.len()) as u32;
        let set = SetTokenInformation(token, TOKEN_INTEGRITY_LEVEL, (&label as *const Label).cast(), size);
        let error = GetLastError();
        CloseHandle(token);
        if set == 0 { Err(format!("Windows error {error}")) } else { Ok(()) }
    }
}

/// The program to start the helper with, and its arguments: this one.
pub const FLAG: &str = "--shell-helper";

/// Starts a helper for the core about to start: the pipe to tell it of (`QM_SHELL_PIPE`). None leaves the core
/// to start its own.
pub fn offer() -> Option<String> {
    let name = format!(r"\\.\pipe\quartermaster-shell-{:016x}{:016x}", random(), random());
    Command::new(std::env::current_exe().ok()?)
        .args([FLAG, &name])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()?;
    Some(name)
}

/// Unguessable, from the system's random source: std keys each `RandomState` with it.
fn random() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    hasher.finish()
}

pub fn serve(name: &str, sandboxed: bool) {
    let Some(pipe) = Pipe::listen(name) else { std::process::exit(3) };
    let connected = Arc::new(Mutex::new(false));
    let waiting = connected.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CONNECT_WITHIN);
        if !*waiting.lock().unwrap() {
            std::process::exit(4);
        }
    });
    if !pipe.accept() {
        std::process::exit(4);
    }
    *connected.lock().unwrap() = true;
    // Unable to be sandboxed, it starts nothing: a command never runs with more rights than it was to have.
    // After the pipe is made and joined: a low process may not make one the core could write to.
    let refused = if sandboxed { lower_integrity().err() } else { None };

    let teller = Arc::new(Teller { pipe, one_at_a_time: Mutex::new(()) });
    let shells: Shells = Arc::default();
    // Shells start one after another on a thread of their own, so one that is held up delays no other's output or input.
    let (starts, asked) = channel::<(u32, Start)>();
    let (to, all) = (teller.clone(), shells.clone());
    std::thread::spawn(move || {
        let (mut first, mut shared) = (true, false);
        for (id, start_it) in asked {
            if let Some(why) = &refused {
                to.tell(FAILED, id, format!("the sandbox could not be set up ({why})").as_bytes());
                continue;
            }
            // Stands in for a first start the system holds up (test/shell-start.test.ts).
            let delay = start_it.env.iter().find(|(key, _)| key == "QM_SHELL_START_DELAY_MS").and_then(|(_, ms)| ms.parse().ok());
            if let (true, Some(ms)) = (first, delay) {
                std::thread::sleep(Duration::from_millis(ms));
            }
            first = false;
            start(id, start_it, &all, &to, &mut shared);
        }
    });

    let mut head = [0; 9];
    while pipe.read_exact(&mut head).is_some() {
        let size = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let (kind, id) = (head[4], u32::from_le_bytes([head[5], head[6], head[7], head[8]]));
        let mut body = vec![0; size.saturating_sub(5)];
        if pipe.read_exact(&mut body).is_none() {
            break;
        }
        match kind {
            START => match start_of(&body) {
                Some(start_it) => drop(starts.send((id, start_it))),
                None => teller.tell(FAILED, id, b"the request to start it could not be read"),
            },
            WRITE | WRITE_AND_END => {
                if let Some(shell) = shells.lock().unwrap().get(&id) {
                    let _ = shell.input.send((body, kind == WRITE_AND_END));
                }
            }
            CANCEL => {
                let wanted = shells.lock().unwrap().get(&id).map(|shell| shell.unwanted[usize::from(body.first() == Some(&1))].clone());
                if let Some(unwanted) = wanted {
                    let mut off = unwanted.lock().unwrap();
                    if !*off {
                        *off = true;
                        teller.tell(if body.first() == Some(&1) { STDERR } else { STDOUT }, id, &[]);
                    }
                }
            }
            _ => {}
        }
    }
    // The core has gone, however it went.
    std::process::exit(0);
}
