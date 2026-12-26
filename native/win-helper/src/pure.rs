//! Everything that needs no Windows call, so its tests run on any system: arguments, the key watcher's mask and
//! counter, the line formats, the long-path form and the JSON answer.

#[derive(Debug, PartialEq)]
pub enum Command {
    WatchFrontmost { parent: u32 },
    WatchModifiers { interval_ms: u32, parent: u32 },
    StatAttributes,
    ProcessLinks,
    Battery,
}

/// `args` without the program name. None: unknown command or bad argument. A parent pid of 0 means "no check".
pub fn parse_command(args: &[&str]) -> Option<Command> {
    match args {
        ["watch-frontmost", parent] => Some(Command::WatchFrontmost {
            parent: parent.parse().ok()?,
        }),
        // The interval follows resources/win-ax/metis-keywatch.ps1: not a number means 40, else 20..200.
        ["watch-modifiers", interval, parent] => Some(Command::WatchModifiers {
            interval_ms: interval.parse::<i32>().map_or(40, |ms| ms.clamp(20, 200)) as u32,
            parent: parent.parse().ok()?,
        }),
        ["stat-attributes"] => Some(Command::StatAttributes),
        ["process-links"] => Some(Command::ProcessLinks),
        ["battery"] => Some(Command::Battery),
        _ => None,
    }
}

/// (virtual key, protocol bit): MODIFIER_BITS in src/shared/voice/modifier-mask.ts. Windows reports AltGr as Left
/// Control plus Right Alt, exactly as the protocol documents.
const MODIFIERS: [(i32, u32); 8] = [
    (0xA2, 1),   // left Control
    (0xA3, 2),   // right Control
    (0xA4, 4),   // left Alt
    (0xA5, 8),   // right Alt
    (0x5B, 16),  // left Windows
    (0x5C, 32),  // right Windows
    (0xA0, 64),  // left Shift
    (0xA1, 128), // right Shift
];

/// Shift, Control and Alt with and without a side, and the two Windows keys.
fn is_modifier(vk: i32) -> bool {
    matches!(vk, 0x10..=0x12 | 0xA0..=0xA5 | 0x5B | 0x5C)
}

/// Modifier-free window before resting at startup when no modifier has ever been seen (no latch can be open).
const STARTUP_IDLE_MS: u32 = 640;
/// Modifier-free window after any modifier press before resting: covers both LATCH_WINDOW_MS (400 ms)
/// and the full hands-free HOLD_CAP_MS (15,000 ms) so Escape / other keys always cancel a latched turn.
const POST_MODIFIER_IDLE_MS: u32 = 16_000;

fn polls_for_ms(target_ms: u32, interval_ms: u32) -> u32 {
    let step = interval_ms.max(1);
    target_ms.div_ceil(step).max(1)
}

/// The `m <mask> <seq>` protocol. `key_state` is GetAsyncKeyState: negative while the key is down, lowest bit when it
/// was pressed since the last call. No key code is kept beyond "was it down", and none can reach a line.
pub struct ModifierWatch {
    was: [bool; 256],
    seq: u32,
    last: Option<(u32, u32)>,
    interval_ms: u32,
    idle_polls: u32,
    ever_saw_modifier: bool,
    resting: bool,
}

impl ModifierWatch {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::with_interval(40)
    }

    pub fn with_interval(interval_ms: u32) -> Self {
        Self {
            was: [false; 256],
            seq: 0,
            last: None,
            interval_ms: interval_ms.max(1),
            idle_polls: 0,
            ever_saw_modifier: false,
            resting: false,
        }
    }

    fn rest_after_polls(&self) -> u32 {
        let target_ms = if self.ever_saw_modifier {
            POST_MODIFIER_IDLE_MS
        } else {
            STARTUP_IDLE_MS
        };
        polls_for_ms(target_ms, self.interval_ms)
    }

    /// One look at the keyboard: the line to print, or None when nothing changed since the last line.
    pub fn look(&mut self, mut key_state: impl FnMut(i32) -> i16) -> Option<String> {
        let mut mask = 0;
        for (vk, bit) in MODIFIERS {
            if key_state(vk) < 0 {
                mask |= bit;
            }
        }
        // At rest with no modifier down, check only the 8 modifier keys (32x fewer Win32 syscalls).
        if mask == 0 && self.resting {
            return None;
        }
        if mask != 0 {
            self.idle_polls = 0;
            self.ever_saw_modifier = true;
            if self.resting {
                // Waking from rest: drain Windows' stale low-bit tap latches from idle typing while
                // catching any non-modifier key held simultaneously with the modifier. (A non-modifier
                // tapped and released inside this single wake-up poll shares the stale low-bit slot, so
                // wake checks `key_state(vk) < 0`; subsequent active polls check rising edges and low bits.)
                self.resting = false;
                for vk in 1..255 {
                    if is_modifier(vk) {
                        continue;
                    }
                    let down = key_state(vk) < 0;
                    if down {
                        self.seq = self.seq.wrapping_add(1);
                    }
                    self.was[vk as usize] = down;
                }
            } else {
                // Rising edges of every key and mouse button that is not a modifier. The lowest bit also catches a tap
                // shorter than one interval; counting too much only ends a hold early, which is the safe side.
                for vk in 1..255 {
                    if is_modifier(vk) {
                        continue;
                    }
                    let state = key_state(vk);
                    let down = state < 0;
                    let was = &mut self.was[vk as usize];
                    if (down && !*was) || (!down && state & 1 != 0) {
                        self.seq = self.seq.wrapping_add(1);
                    }
                    *was = down;
                }
            }
        } else {
            let mut any_down = false;
            for vk in 1..255 {
                if is_modifier(vk) {
                    continue;
                }
                let state = key_state(vk);
                let down = state < 0;
                if down {
                    any_down = true;
                }
                let was = &mut self.was[vk as usize];
                if (down && !*was) || (!down && state & 1 != 0) {
                    self.seq = self.seq.wrapping_add(1);
                }
                *was = down;
            }
            if any_down {
                self.idle_polls = 0;
            } else {
                self.idle_polls = self.idle_polls.saturating_add(1);
                if self.idle_polls >= self.rest_after_polls() {
                    self.resting = true;
                    self.was.fill(false);
                }
            }
        }
        let now = (mask, self.seq);
        if self.last == Some(now) {
            return None;
        }
        self.last = Some(now);
        Some(format!("m {mask} {}\n", self.seq))
    }
}

/// Which window was last printed. The first look always counts, also when there is no window.
#[derive(Default)]
pub struct FrontmostWatch {
    last: Option<(isize, u32)>,
}

impl FrontmostWatch {
    pub fn changed(&mut self, hwnd: isize, pid: u32) -> bool {
        self.last.replace((hwnd, pid)) != Some((hwnd, pid))
    }
}

/// `HWND\tPID\tTITLE`, what parseForegroundLine in src/main/foreground-watcher.ts reads.
pub fn frontmost_line(hwnd: isize, pid: u32, title: &[u16]) -> String {
    let title = String::from_utf16_lossy(title).replace(['\t', '\r', '\n'], " ");
    format!("{hwnd}\t{pid}\t{title}\n")
}

/// From 248 UTF-16 units an absolute path needs the `\\?\` prefix. That prefix switches off Windows' own cleaning up,
/// so forward slashes are turned here.
fn long_path(path: &str) -> String {
    if path.encode_utf16().count() < 248 {
        return path.to_owned();
    }
    let turned = path.replace('/', "\\");
    if turned.starts_with(r"\\?\") || turned.starts_with(r"\\.\") {
        turned
    } else if let Some(share) = turned.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{share}")
    } else if matches!(turned.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic()) {
        format!(r"\\?\{turned}")
    } else {
        // Relative: the prefix cannot be used.
        path.to_owned()
    }
}

/// The answer of `stat-attributes`: the NUL-separated UTF-8 paths of `input` become one JSON array, the attribute word
/// per path in order, `null` for an empty entry or a failed question. Empty input is one empty entry, as the
/// PowerShell script's Split gives it.
pub fn stat_answer(input: &[u8], mut attributes: impl FnMut(&str) -> Option<u32>) -> String {
    let words: Vec<String> = String::from_utf8_lossy(input)
        .split('\0')
        .map(|path| {
            let word = if path.is_empty() {
                None
            } else {
                attributes(&long_path(path))
            };
            word.map_or_else(|| "null".to_owned(), |word| word.to_string())
        })
        .collect();
    format!("[{}]\n", words.join(","))
}

/// `<pid> <parent pid>` per line, what parseLinks in src/main/infra/process/descendant-tracker.ts reads.
pub fn link_lines(links: &[(u32, u32)]) -> String {
    links
        .iter()
        .map(|(pid, parent)| format!("{pid} {parent}\n"))
        .collect()
}

/// The charge in percent. None: no battery (flag bit 128, which the "unknown" flag 255 carries too) or a percentage
/// Windows does not know (255).
pub fn battery_line(flag: u8, percent: u8) -> Option<String> {
    (flag & 128 == 0 && percent <= 100).then(|| format!("{percent}\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A keyboard on which `down` keys are held and `tapped` keys went down and up since the last look.
    fn keys<'a>(down: &'a [i32], tapped: &'a [i32]) -> impl FnMut(i32) -> i16 + 'a {
        move |vk| {
            if down.contains(&vk) {
                i16::MIN
            } else {
                i16::from(tapped.contains(&vk))
            }
        }
    }

    const RIGHT_CONTROL: i32 = 0xA3;
    const LEFT_SHIFT: i32 = 0xA0;
    const LETTER_A: i32 = 0x41;
    const LEFT_BUTTON: i32 = 0x01;

    fn line(text: &str) -> Option<String> {
        Some(format!("{text}\n"))
    }

    #[test]
    fn arguments() {
        assert_eq!(
            parse_command(&["watch-frontmost", "12"]),
            Some(Command::WatchFrontmost { parent: 12 })
        );
        for (interval, expected) in [
            ("40", 40),
            ("1", 20),
            ("-5", 20),
            ("999", 200),
            ("soon", 40),
        ] {
            assert_eq!(
                parse_command(&["watch-modifiers", interval, "0"]),
                Some(Command::WatchModifiers {
                    interval_ms: expected,
                    parent: 0
                })
            );
        }
        assert_eq!(
            parse_command(&["stat-attributes"]),
            Some(Command::StatAttributes)
        );
        assert_eq!(
            parse_command(&["process-links"]),
            Some(Command::ProcessLinks)
        );
        assert_eq!(parse_command(&["battery"]), Some(Command::Battery));
        let bad: [&[&str]; 7] = [
            &[],
            &["nope"],
            &["watch-frontmost"],
            &["watch-frontmost", "me"],
            &["watch-modifiers", "40"],
            &["watch-modifiers", "40", "-1"],
            &["battery", "now"],
        ];
        for args in bad {
            assert_eq!(parse_command(args), None, "{args:?}");
        }
    }

    #[test]
    fn a_line_only_on_the_first_look_and_on_change() {
        let mut watch = ModifierWatch::new();
        assert_eq!(watch.look(keys(&[], &[])), line("m 0 0"));
        assert_eq!(watch.look(keys(&[], &[])), None);
        assert_eq!(watch.look(keys(&[RIGHT_CONTROL], &[])), line("m 2 0"));
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL, LEFT_SHIFT], &[])),
            line("m 66 0")
        );
        assert_eq!(watch.look(keys(&[RIGHT_CONTROL, LEFT_SHIFT], &[])), None);
        assert_eq!(watch.look(keys(&[], &[])), line("m 0 0"));
    }

    #[test]
    fn other_input_raises_the_counter_once_per_press() {
        let mut watch = ModifierWatch::new();
        watch.look(keys(&[RIGHT_CONTROL], &[]));
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL, LETTER_A], &[])),
            line("m 2 1")
        );
        assert_eq!(watch.look(keys(&[RIGHT_CONTROL, LETTER_A], &[])), None);
        assert_eq!(watch.look(keys(&[RIGHT_CONTROL], &[])), None);
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL], &[LEFT_BUTTON])),
            line("m 2 2")
        );
        // A modifier that was only tapped, sided or not, is not "something else".
        assert_eq!(
            watch.look(keys(
                &[RIGHT_CONTROL],
                &[0x10, 0x11, 0x12, 0x5B, LEFT_SHIFT]
            )),
            None
        );
        // The scan ends before 255, and 0 is not a key.
        assert_eq!(watch.look(keys(&[RIGHT_CONTROL], &[0, 255])), None);
    }

    #[test]
    fn the_counter_wraps() {
        let mut watch = ModifierWatch::new();
        watch.seq = u32::MAX;
        assert_eq!(watch.look(keys(&[], &[])), line("m 0 4294967295"));
        assert_eq!(watch.look(keys(&[LETTER_A], &[])), line("m 0 0"));
    }

    #[test]
    fn idle_modifier_watch_skips_non_modifier_scan_after_rest() {
        let mut watch = ModifierWatch::new();
        for _ in 0..20 {
            let _ = watch.look(keys(&[], &[]));
        }
        let mut calls = 0;
        let out = watch.look(|_| {
            calls += 1;
            0
        });
        assert_eq!(out, None);
        assert_eq!(calls, MODIFIERS.len());
    }

    #[test]
    fn waking_from_rest_ignores_stale_idle_taps_but_catches_held_keys() {
        let mut watch = ModifierWatch::new();
        for _ in 0..20 {
            let _ = watch.look(keys(&[], &[]));
        }
        // A key tapped earlier while resting leaves the Windows low bit set; pressing a modifier
        // cleanly must not falsely count that stale tap.
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL], &[LETTER_A])),
            line("m 2 0")
        );
        // Once active, a key tapped during the hold still bumps the counter.
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL], &[LETTER_A])),
            line("m 2 1")
        );
        // After a modifier press, wait past the 16 s post-modifier window (400 polls at 40 ms)
        // to return to rest, then press a modifier while another key is simultaneously held.
        for _ in 0..405 {
            let _ = watch.look(keys(&[], &[]));
        }
        assert_eq!(
            watch.look(keys(&[RIGHT_CONTROL, LETTER_A], &[])),
            line("m 2 2")
        );
    }

    #[test]
    fn stays_awake_through_latched_turn_window_after_modifier_press() {
        // Test at the fastest permitted interval (20 ms): 16,000 ms requires 800 polls.
        let mut watch = ModifierWatch::with_interval(20);
        let _ = watch.look(keys(&[RIGHT_CONTROL], &[]));
        let _ = watch.look(keys(&[], &[]));
        // 15 s later (750 polls at 20 ms), Escape / other key still cancels a hands-free latched turn.
        for _ in 0..750 {
            let _ = watch.look(keys(&[], &[]));
        }
        assert_eq!(watch.look(keys(&[], &[LETTER_A])), line("m 0 1"));
        // After > 16 s of no modifiers (800 polls at 20 ms), the watch rests at 8 modifier calls.
        for _ in 0..805 {
            let _ = watch.look(keys(&[], &[]));
        }
        let mut calls = 0;
        assert_eq!(
            watch.look(|_| {
                calls += 1;
                0
            }),
            None
        );
        assert_eq!(calls, MODIFIERS.len());
    }

    #[test]
    fn a_window_is_printed_when_the_pair_changes() {
        let mut watch = FrontmostWatch::default();
        assert!(watch.changed(0, 0));
        assert!(!watch.changed(0, 0));
        assert!(watch.changed(10, 4));
        assert!(watch.changed(10, 5));
        assert!(!watch.changed(10, 5));
    }

    #[test]
    fn a_title_cannot_break_the_line() {
        let title: Vec<u16> = "a\tb\r\nété".encode_utf16().collect();
        assert_eq!(
            frontmost_line(65_548, 4242, &title),
            "65548\t4242\ta b  été\n"
        );
        assert_eq!(frontmost_line(0, 0, &[]), "0\t0\t\n");
        assert_eq!(frontmost_line(1, 2, &[0xD800]), "1\t2\t\u{FFFD}\n");
    }

    #[test]
    fn one_word_per_path_in_order() {
        let mut asked = Vec::new();
        let answer = stat_answer("C:\\a\0\0C:\\été\0C:\\gone".as_bytes(), |path| {
            asked.push(path.to_owned());
            match path {
                "C:\\a" => Some(32),
                "C:\\été" => Some(u32::MAX - 1),
                _ => None,
            }
        });
        assert_eq!(answer, "[32,null,4294967294,null]\n");
        assert_eq!(asked, ["C:\\a", "C:\\été", "C:\\gone"]);
        assert_eq!(stat_answer(b"", |_| Some(1)), "[null]\n");
    }

    #[test]
    fn long_paths_get_the_prefix() {
        let at = |head: &str, units: usize| format!("{head}{}", "x".repeat(units - head.len()));
        assert_eq!(long_path(&at("C:\\", 247)), at("C:\\", 247));
        assert_eq!(
            long_path(&at("C:\\", 248)),
            format!(r"\\?\{}", at("C:\\", 248))
        );
        assert_eq!(
            long_path(&at("c:/d/", 300)),
            format!(r"\\?\{}", at("c:\\d\\", 300))
        );
        assert_eq!(
            long_path(&at("//server/share/", 300)),
            format!(r"\\?\UNC\{}", &at("\\\\server\\share\\", 300)[2..])
        );
        assert_eq!(long_path(&at(r"\\?\C:\", 300)), at(r"\\?\C:\", 300));
        assert_eq!(long_path(&at("a/", 300)), at("a/", 300));
        // Units, not bytes and not characters: each of these is two UTF-16 units.
        let wide = format!("C:\\{}", "\u{1F4C4}".repeat(123));
        assert_eq!(long_path(&wide), format!(r"\\?\{wide}"));
    }

    #[test]
    fn links_one_per_line() {
        assert_eq!(link_lines(&[(0, 0), (8, 4)]), "0 0\n8 4\n");
    }

    #[test]
    fn battery_only_when_known() {
        assert_eq!(battery_line(1, 90), line("90"));
        assert_eq!(battery_line(0, 0), line("0"));
        assert_eq!(battery_line(128, 100), None);
        assert_eq!(battery_line(255, 50), None);
        assert_eq!(battery_line(8, 255), None);
    }
}
