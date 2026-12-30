// Module natif Rust pour ELY : pilotage bureau (souris, clavier Unicode, fenêtre active, URI)
// sans dépendance externe (compilation 100 % hors-ligne).
use std::io::{self, BufRead, Write};

#[cfg(windows)]
mod win {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KeybdInput {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    union InputUnion {
        mi: MouseInput,
        ki: KeybdInput,
        pad: [u8; 32],
    }

    #[repr(C)]
    struct Input {
        r#type: u32,
        u: InputUnion,
    }

    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const KEYEVENTF_UNICODE: u32 = 0x0004;

    const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
    const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
    const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
    const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
    const MOUSEEVENTF_WHEEL: u32 = 0x0800;

    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowTextW(hwnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetCursorPos(lp_point: *mut Point) -> i32;
        fn SetCursorPos(x: i32, y: i32) -> i32;
        fn GetSystemMetrics(n_index: i32) -> i32;
        fn mouse_event(dw_flags: u32, dx: i32, dy: i32, dw_data: i32, dw_extra_info: usize);
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
        fn keybd_event(b_vk: u8, b_scan: u8, dw_flags: u32, dw_extra_info: usize);
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    pub fn desktop_state() -> (String, String, String) {
        unsafe {
            let hwnd = GetForegroundWindow();
            let mut buf = [0u16; 512];
            let len = if hwnd != 0 {
                GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32)
            } else {
                0
            };
            let window = if len > 0 {
                String::from_utf16_lossy(&buf[..len as usize])
            } else {
                String::new()
            };
            let mut pt = Point { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pt);
            let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            (window, format!("{},{}", pt.x, pt.y), format!("{}x{}", w, h))
        }
    }

    pub fn cursor_position() -> (i32, i32) {
        unsafe {
            let mut pt = Point { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pt);
            (pt.x, pt.y)
        }
    }

    pub fn mouse_action(action: &str, x: i32, y: i32, delta: i32) -> Result<String, String> {
        unsafe {
            match action {
                "position" => {
                    let (cx, cy) = cursor_position();
                    Ok(format!("{},{}", cx, cy))
                }
                "move" => {
                    SetCursorPos(x, y);
                    Ok(format!("move ({}, {})", x, y))
                }
                "click" => {
                    SetCursorPos(x, y);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                    Ok(format!("click ({}, {})", x, y))
                }
                "double_click" => {
                    SetCursorPos(x, y);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                    for _ in 0..2 {
                        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    Ok(format!("double_click ({}, {})", x, y))
                }
                "right_click" => {
                    SetCursorPos(x, y);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                    mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0);
                    mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0);
                    Ok(format!("right_click ({}, {})", x, y))
                }
                "scroll" => {
                    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, 0);
                    Ok(format!("scroll {}", delta))
                }
                _ => Err(format!("Action souris inconnue : {}", action)),
            }
        }
    }

    fn send_unicode_char(code: u16) {
        let down = Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput {
                    w_vk: 0,
                    w_scan: code,
                    dw_flags: KEYEVENTF_UNICODE,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        };
        let up = Input {
            r#type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput {
                    w_vk: 0,
                    w_scan: code,
                    dw_flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        };
        let pair = [down, up];
        unsafe {
            SendInput(2, pair.as_ptr(), std::mem::size_of::<Input>() as i32);
        }
    }

    fn press_vk(vk: u8) {
        unsafe {
            keybd_event(vk, 0, 0, 0);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    fn press_combo(mod_vk: u8, vk: u8) {
        unsafe {
            keybd_event(mod_vk, 0, 0, 0);
            keybd_event(vk, 0, 0, 0);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
            keybd_event(mod_vk, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    pub fn keyboard_action(text: &str, key: &str) -> Result<(), String> {
        if !text.is_empty() {
            for ch in text.chars() {
                if ch == '\r' {
                    continue;
                }
                if ch == '\n' {
                    press_vk(0x0D); // VK_RETURN
                } else {
                    let mut buf = [0u16; 2];
                    for unit in ch.encode_utf16(&mut buf) {
                        send_unicode_char(*unit);
                    }
                }
            }
        }
        if !key.is_empty() {
            match key {
                "enter" => press_vk(0x0D),
                "tab" => press_vk(0x09),
                "escape" => press_vk(0x1B),
                "space" => press_vk(0x20),
                "backspace" => press_vk(0x08),
                "ctrl+c" => press_combo(0x11, 0x43),
                "ctrl+v" => press_combo(0x11, 0x56),
                "ctrl+a" => press_combo(0x11, 0x41),
                "alt+tab" => press_combo(0x12, 0x09),
                "media_play_pause" | "play_pause" => press_vk(0xB3),
                "media_next" | "next" => press_vk(0xB0),
                "media_prev" | "previous" => press_vk(0xB1),
                other => return Err(format!("Touche inconnue : {}", other)),
            }
        }
        Ok(())
    }

    pub fn open_uri(uri: &str) -> Result<(), String> {
        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(uri).encode_wide().chain(Some(0)).collect();
        let res = unsafe { ShellExecuteW(0, op.as_ptr(), target.as_ptr(), null(), null(), 1) };
        if res <= 32 {
            Err(format!("ShellExecuteW échoué (code {})", res))
        } else {
            Ok(())
        }
    }

    pub fn memory_info() -> (f64, f64) {
        unsafe {
            let mut st = MemoryStatusEx {
                dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
                dw_memory_load: 0,
                ull_total_phys: 0,
                ull_avail_phys: 0,
                ull_total_page_file: 0,
                ull_avail_page_file: 0,
                ull_total_virtual: 0,
                ull_avail_virtual: 0,
                ull_avail_extended_virtual: 0,
            };
            if GlobalMemoryStatusEx(&mut st) != 0 {
                let gib = (1024.0_f64).powi(3);
                (st.ull_total_phys as f64 / gib, st.ull_avail_phys as f64 / gib)
            } else {
                (0.0, 0.0)
            }
        }
    }
}

#[cfg(not(windows))]
mod win {
    pub fn desktop_state() -> (String, String, String) {
        (String::new(), "0,0".to_string(), "0x0".to_string())
    }
    pub fn mouse_action(_: &str, _: i32, _: i32, _: i32) -> Result<String, String> {
        Err("Non pris en charge hors Windows".to_string())
    }
    pub fn keyboard_action(_: &str, _: &str) -> Result<(), String> {
        Err("Non pris en charge hors Windows".to_string())
    }
    pub fn open_uri(_: &str) -> Result<(), String> {
        Err("Non pris en charge hors Windows".to_string())
    }
    pub fn memory_info() -> (f64, f64) {
        (0.0, 0.0)
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Extracteur JSON minimal (sans dépendance externe) pour nos messages plat/simples.
fn unescape_json_str(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some('/') => out.push('/'),
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('b') => out.push('\u{0008}'),
                Some('f') => out.push('\u{000c}'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if let Ok(code) = u32::from_str_radix(&hex, 16) {
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                        }
                    }
                }
                Some(other) => out.push(other),
                None => break,
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn find_key_pos(json: &str, key: &str) -> Option<usize> {
    let bytes = json.as_bytes();
    let needle = format!("\"{}\"", key);
    let mut i = 0;
    let mut in_str = false;
    let mut esc = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' {
            if json[i..].starts_with(&needle) {
                let rest = &json[i + needle.len()..];
                let trimmed = rest.trim_start();
                if let Some(after) = trimmed.strip_prefix(':') {
                    let offset = json.len() - after.len();
                    return Some(offset);
                }
            }
            in_str = true;
        }
        i += 1;
    }
    None
}

fn json_str(json: &str, key: &str) -> Option<String> {
    let pos = find_key_pos(json, key)?;
    let rest = json[pos..].trim_start();
    if !rest.starts_with('"') {
        return None;
    }
    let inner = &rest[1..];
    let mut esc = false;
    for (idx, ch) in inner.char_indices() {
        if esc {
            esc = false;
        } else if ch == '\\' {
            esc = true;
        } else if ch == '"' {
            return Some(unescape_json_str(&inner[..idx]));
        }
    }
    None
}

fn json_i64(json: &str, key: &str) -> Option<i64> {
    let pos = find_key_pos(json, key)?;
    let rest = json[pos..].trim_start();
    let mut end = 0;
    for (idx, ch) in rest.char_indices() {
        if ch == '-' && idx == 0 || ch.is_ascii_digit() {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    rest[..end].parse::<i64>().ok()
}

fn handle(line: &str) -> String {
    let id = json_i64(line, "id").unwrap_or(0);
    let task = json_str(line, "task").unwrap_or_default();
    match task.as_str() {
        "ping" => format!(r#"{{"id":{},"ok":true,"text":"pong"}}"#, id),
        "desktop_state" => {
            let (w, c, s) = win::desktop_state();
            format!(
                r#"{{"id":{},"ok":true,"window":{},"cursor":{},"screen":{}}}"#,
                id,
                json_escape(&w),
                json_escape(&c),
                json_escape(&s)
            )
        }
        "mouse" => {
            let action = json_str(line, "action").unwrap_or_else(|| "position".to_string());
            let x = json_i64(line, "x").unwrap_or(0) as i32;
            let y = json_i64(line, "y").unwrap_or(0) as i32;
            let delta = json_i64(line, "delta").unwrap_or(-300) as i32;
            match win::mouse_action(&action, x, y, delta) {
                Ok(text) => format!(r#"{{"id":{},"ok":true,"text":{}}}"#, id, json_escape(&text)),
                Err(err) => format!(r#"{{"id":{},"ok":false,"error":{}}}"#, id, json_escape(&err)),
            }
        }
        "keyboard" => {
            let text = json_str(line, "text").unwrap_or_default();
            let key = json_str(line, "key").unwrap_or_default();
            match win::keyboard_action(&text, &key) {
                Ok(()) => format!(r#"{{"id":{},"ok":true}}"#, id),
                Err(err) => format!(r#"{{"id":{},"ok":false,"error":{}}}"#, id, json_escape(&err)),
            }
        }
        "open_uri" => {
            let uri = json_str(line, "uri").unwrap_or_default();
            match win::open_uri(&uri) {
                Ok(()) => format!(r#"{{"id":{},"ok":true}}"#, id),
                Err(err) => format!(r#"{{"id":{},"ok":false,"error":{}}}"#, id, json_escape(&err)),
            }
        }
        "memory" => {
            let (total, avail) = win::memory_info();
            format!(
                r#"{{"id":{},"ok":true,"total_gb":{:.3},"available_gb":{:.3}}}"#,
                id, total, avail
            )
        }
        _ => format!(
            r#"{{"id":{},"ok":false,"error":{}}}"#,
            id,
            json_escape(&format!("Tâche inconnue : {}", task))
        ),
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = handle(trimmed);
        if writeln!(out, "{}", resp).is_err() || out.flush().is_err() {
            break;
        }
    }
}
