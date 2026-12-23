//! Rust 쪽 메시지 언어. 화면 언어가 한국어면 한국어, 그 밖에는 영어로 보여준다.
//! (화면 대부분의 글은 프런트엔드 src/locales/ 에서 번역한다)

use std::sync::atomic::{AtomicU8, Ordering};

/// 0 = 아직 모름(시스템 언어로 판단), 1 = 한국어, 2 = 그 밖
static LANG: AtomicU8 = AtomicU8::new(0);

pub fn korean() -> bool {
    match LANG.load(Ordering::Relaxed) {
        1 => true,
        2 => false,
        _ => system_korean(),
    }
}

#[cfg(windows)]
fn system_korean() -> bool {
    use windows::Win32::Globalization::GetUserDefaultUILanguage;
    (unsafe { GetUserDefaultUILanguage() } & 0x3ff) == 0x12
}

#[cfg(not(windows))]
fn system_korean() -> bool {
    std::env::var("LANG").map(|l| l.starts_with("ko")).unwrap_or(false)
}

/// 프런트엔드가 정한 화면 언어를 알려 준다
#[tauri::command]
pub fn set_ui_lang(lang: String) {
    LANG.store(if lang.starts_with("ko") { 1 } else { 2 }, Ordering::Relaxed);
}

/// `l!("한국어 {x}", "English {x}")` → 화면 언어에 맞는 String
#[macro_export]
macro_rules! l {
    ($ko:literal, $en:literal $(, $a:expr)* $(,)?) => {
        if $crate::l10n::korean() { format!($ko $(, $a)*) } else { format!($en $(, $a)*) }
    };
}
