//! The Windows calls, declared by hand (standard library only), each behind a safe wrapper. Signatures, constants and
//! layouts are those of Microsoft's documentation of each function.

use std::ffi::c_void;
use std::mem::{size_of, transmute, zeroed};
use std::ptr::null_mut;

/// HANDLE, HWND and HMODULE: pointer sized.
type Handle = *mut c_void;
/// BOOL: zero is false.
type Bool = i32;

// Structures Windows reads or fills. Most fields are never read here; they are there for the layout.
#[allow(dead_code)]
#[repr(C)]
struct Msg {
    hwnd: Handle,
    message: u32,
    w_param: usize,
    l_param: isize,
    time: u32,
    pt_x: i32,
    pt_y: i32,
    private: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct ProcessEntry32W {
    size: u32,
    usage: u32,
    process_id: u32,
    default_heap_id: usize,
    module_id: u32,
    threads: u32,
    parent_process_id: u32,
    base_priority: i32,
    flags: u32,
    exe_file: [u16; 260],
}

#[allow(dead_code)]
#[repr(C)]
struct SystemPowerStatus {
    ac_line_status: u8,
    battery_flag: u8,
    battery_life_percent: u8,
    system_status_flag: u8,
    battery_life_time: u32,
    battery_full_life_time: u32,
}

#[cfg(target_pointer_width = "64")]
const _: () = assert!(
    size_of::<Msg>() == 48
        && size_of::<ProcessEntry32W>() == 568
        && size_of::<SystemPowerStatus>() == 12
);

// The foreground window, the keyboard state and this thread's own message queue.
#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> Handle;
    fn GetWindowTextW(window: Handle, text: *mut u16, max: i32) -> i32;
    fn GetWindowThreadProcessId(window: Handle, process_id: *mut u32) -> u32;
    fn GetAsyncKeyState(virtual_key: i32) -> i16;
    fn PeekMessageW(msg: *mut Msg, window: Handle, min: u32, max: u32, remove: u32) -> Bool;
    fn PostThreadMessageW(thread_id: u32, msg: u32, w_param: usize, l_param: isize) -> Bool;
    fn GetMessageW(msg: *mut Msg, window: Handle, min: u32, max: u32) -> Bool;
}

// The parent process, file attributes, the process list, the battery and finding two functions in ntdll.
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
    fn GetLastError() -> u32;
    fn OpenProcess(access: u32, inherit: Bool, process_id: u32) -> Handle;
    fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
    fn CloseHandle(handle: Handle) -> Bool;
    fn GetFileAttributesW(path: *const u16) -> u32;
    fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
    fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> Bool;
    fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> Bool;
    fn GetSystemPowerStatus(status: *mut SystemPowerStatus) -> Bool;
    fn GetModuleHandleW(name: *const u16) -> Handle;
    fn GetProcAddress(module: Handle, name: *const u8) -> Option<unsafe extern "system" fn()>;
}

const PM_NOREMOVE: u32 = 0;
const WM_NULL: u32 = 0;
const SYNCHRONIZE: u32 = 0x0010_0000;
const WAIT_OBJECT_0: u32 = 0;
const ERROR_NO_MORE_FILES: u32 = 18;
const ERROR_INVALID_PARAMETER: u32 = 87;
const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
/// INVALID_HANDLE_VALUE is -1.
const INVALID_HANDLE: isize = -1;
/// PHCM_EXPOSE_PLACEHOLDERS.
const EXPOSE_PLACEHOLDERS: i8 = 2;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// A program without a console shows the "working in background" pointer after its start, until its first
/// GetMessage. The message posted to ourselves first makes that GetMessage return at once.
pub fn end_startup_feedback() {
    // SAFETY: `msg` is a writable MSG (all zeroes is valid); no window is named.
    unsafe {
        let mut msg: Msg = zeroed();
        // Creates the message queue, without which the post fails.
        PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
        // Without a posted message GetMessage would wait for ever.
        if PostThreadMessageW(GetCurrentThreadId(), WM_NULL, 0, 0) != 0 {
            GetMessageW(&mut msg, null_mut(), 0, 0);
        }
    }
}

/// The foreground window (0 when there is none) and its process (then 0 too).
pub fn foreground_window() -> (isize, u32) {
    let mut process_id = 0;
    // SAFETY: both calls accept a null or stale window, and `process_id` outlives the second.
    unsafe {
        let window = GetForegroundWindow();
        GetWindowThreadProcessId(window, &mut process_id);
        (window as isize, process_id)
    }
}

pub fn window_title(window: isize) -> Vec<u16> {
    let mut text = [0u16; 512];
    // SAFETY: the buffer holds the 512 units announced, and a stale window only gives length 0.
    let length = unsafe { GetWindowTextW(window as Handle, text.as_mut_ptr(), text.len() as i32) };
    text[..length.clamp(0, 511) as usize].to_vec()
}

/// Reads one key's state. It installs no hook and changes nothing for other programs' input.
pub fn key_state(virtual_key: i32) -> i16 {
    // SAFETY: takes a number only.
    unsafe { GetAsyncKeyState(virtual_key) }
}

/// The process that started the helper. None inside: it cannot be watched.
pub struct Parent(Option<Handle>);

/// None: the parent is already gone. A pid of 0, or a process that may not be opened, is not watched.
pub fn open_parent(process_id: u32) -> Option<Parent> {
    if process_id == 0 {
        return Some(Parent(None));
    }
    // SAFETY: no pointers; the handle is kept until the process ends.
    unsafe {
        let handle = OpenProcess(SYNCHRONIZE, 0, process_id);
        if !handle.is_null() {
            Some(Parent(Some(handle)))
        } else if GetLastError() == ERROR_INVALID_PARAMETER {
            None
        } else {
            Some(Parent(None))
        }
    }
}

impl Parent {
    pub fn gone(&self) -> bool {
        // SAFETY: the handle came from OpenProcess and is never closed.
        self.0
            .is_some_and(|handle| unsafe { WaitForSingleObject(handle, 0) } == WAIT_OBJECT_0)
    }
}

/// The FILE_ATTRIBUTE_* word, or None. Metadata only: the file is not opened.
pub fn file_attributes(path: &str) -> Option<u32> {
    let path = wide(path);
    // SAFETY: a NUL-terminated UTF-16 string that lives through the call.
    let word = unsafe { GetFileAttributesW(path.as_ptr()) };
    (word != INVALID_FILE_ATTRIBUTES).then_some(word)
}

/// Windows hides cloud placeholders, the offline mark included, from programs outside the Windows folder. True only
/// when this process now sees them; the two ntdll functions do not exist on an old Windows.
pub fn expose_placeholders() -> bool {
    type Set = unsafe extern "system" fn(i8) -> i8;
    type Query = unsafe extern "system" fn() -> i8;
    // SAFETY: both names are NUL-terminated, ntdll is always loaded, and the two addresses are used with the
    // signatures of RtlSetProcessPlaceholderCompatibilityMode and RtlQueryProcessPlaceholderCompatibilityMode.
    unsafe {
        let ntdll = GetModuleHandleW(wide("ntdll.dll").as_ptr());
        if ntdll.is_null() {
            return false;
        }
        let set = GetProcAddress(
            ntdll,
            c"RtlSetProcessPlaceholderCompatibilityMode".as_ptr().cast(),
        );
        let query = GetProcAddress(
            ntdll,
            c"RtlQueryProcessPlaceholderCompatibilityMode"
                .as_ptr()
                .cast(),
        );
        let (Some(set), Some(query)) = (set, query) else {
            return false;
        };
        let set: Set = transmute::<unsafe extern "system" fn(), Set>(set);
        let query: Query = transmute::<unsafe extern "system" fn(), Query>(query);
        set(EXPOSE_PLACEHOLDERS) >= 0 && query() == EXPOSE_PLACEHOLDERS
    }
}

/// (pid, parent pid) of every process, or None when the list could not be read to its end.
pub fn process_links() -> Option<Vec<(u32, u32)>> {
    // SAFETY: `entry` is a writable PROCESSENTRY32W with its size set, and the snapshot is closed once.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot as isize == INVALID_HANDLE {
            return None;
        }
        let mut entry: ProcessEntry32W = zeroed();
        entry.size = size_of::<ProcessEntry32W>() as u32;
        let mut links = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            links.push((entry.process_id, entry.parent_process_id));
            more = Process32NextW(snapshot, &mut entry);
        }
        // Any other end would be a list with holes.
        let complete = GetLastError() == ERROR_NO_MORE_FILES;
        CloseHandle(snapshot);
        complete.then_some(links)
    }
}

/// (BatteryFlag, BatteryLifePercent), or None when Windows does not answer.
pub fn battery_status() -> Option<(u8, u8)> {
    // SAFETY: `status` is a writable SYSTEM_POWER_STATUS.
    unsafe {
        let mut status: SystemPowerStatus = zeroed();
        (GetSystemPowerStatus(&mut status) != 0)
            .then_some((status.battery_flag, status.battery_life_percent))
    }
}
