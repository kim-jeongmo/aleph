//! Windows 파일 연결과 탐색기 오른쪽 클릭 메뉴 등록.
//!
//! 모두 HKEY_CURRENT_USER 아래에만 쓰므로 관리자 권한이 필요 없고, 해제하면 흔적 없이 지운다.
//! Windows 8 이후로는 앱이 기본 앱을 몰래 바꿀 수 없다(UserChoice 해시 보호).
//! 그래서 정식 경로만 쓴다:
//!   1) 확장자마다 ProgID와 OpenWithProgids를 등록 → '연결 프로그램' 목록에 Aleph가 나타남
//!   2) Capabilities + RegisteredApplications 등록 → Windows 설정 '기본 앱'에 Aleph 페이지가 생김
//!   3) 아무 앱도 연결되지 않은 확장자는 바로 Aleph가 기본 앱이 됨
//!   4) 나머지는 사용자가 Windows 설정에서 한 번 골라 주면 됨 (설정 페이지를 바로 열어 준다)

use crate::kinds;
use serde::Serialize;
use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::*;
use windows::Win32::UI::Shell::{
    ASSOCF_INIT_IGNOREUNKNOWN, ASSOCF_NOTRUNCATE, ASSOCSTR_EXECUTABLE, AssocQueryStringW, SHCNE_ASSOCCHANGED,
    SHCNF_IDLIST, SHChangeNotify,
};
use windows::core::{HSTRING, PCWSTR, PWSTR};

const APP_KEY: &str = r"Software\Aleph";
const CAPS_KEY: &str = r"Software\Aleph\Capabilities";
const CLASSES: &str = r"Software\Classes";
const PROGID_PREFIX: &str = "Aleph.";
const VERB: &str = "Aleph.View";

/// 연결 그룹: (id, 기본으로 켤지)
const GROUPS: &[(&str, bool)] = &[
    ("image", true),
    ("video", true),
    ("audio", true),
    ("pdf", false),
    ("markdown", true),
    ("text", false),
    ("code", false),
    ("html", false),
    ("font", false),
    ("model", false),
];

/// 열기 동작이 '실행'인 형식은 기본 앱으로 연결하지 않는다 (스크립트가 안 돌게 되면 곤란)
const NEVER_DEFAULT: &[&str] = &[
    "bat", "cmd", "ps1", "psm1", "psd1", "vbs", "js", "reg", "inf", "sln", "csproj", "vcxproj", "props",
    "targets", "manifest", "rc", "def", "lock", "ipynb",
];
/// 확장자가 아니라 파일 이름인 항목
const NOT_EXT: &[&str] = &["env", "gitignore", "gitattributes", "editorconfig", "npmrc", "license"];

fn group_exts(id: &str) -> Vec<&'static str> {
    let raw: Vec<&'static str> = match id {
        "image" => [kinds::WEB_IMAGE, kinds::DECODE_IMAGE, kinds::SYSTEM_IMAGE].concat(),
        "video" => kinds::VIDEO.to_vec(),
        "audio" => kinds::AUDIO.to_vec(),
        "pdf" => vec!["pdf"],
        "markdown" => kinds::MARKDOWN.to_vec(),
        "text" => kinds::TEXT.to_vec(),
        "code" => kinds::CODE.to_vec(),
        "html" => kinds::HTML.to_vec(),
        "font" => kinds::FONT.to_vec(),
        "model" => kinds::MODEL.iter().copied().filter(|e| *e != "obj").collect(),
        _ => vec![],
    };
    raw.into_iter().filter(|e| !NOT_EXT.contains(e)).collect()
}

/// 기본 앱으로 연결할 수 있는 확장자
fn assoc_exts(id: &str) -> Vec<&'static str> {
    group_exts(id).into_iter().filter(|e| !NEVER_DEFAULT.contains(e)).collect()
}

/// 설정 화면에 먼저 보여줄 익숙한 확장자
const POPULAR: &[&str] = &[
    "jpg", "png", "gif", "webp", "heic", "bmp", "mp4", "mkv", "avi", "mov", "wmv", "webm", "mp3", "flac", "wav",
    "m4a", "ogg", "aac", "md", "txt", "log", "csv", "srt", "smi", "json", "xml", "yaml", "py", "cpp", "html",
    "htm", "ttf", "otf", "woff2",
];

fn sample(exts: &[&'static str]) -> Vec<&'static str> {
    let mut v: Vec<&'static str> = POPULAR.iter().copied().filter(|p| exts.contains(p)).collect();
    let rest: Vec<&'static str> = exts.iter().copied().filter(|e| !POPULAR.contains(e)).collect();
    v.extend(rest);
    v.truncate(6);
    v
}

fn all_exts() -> Vec<&'static str> {
    let mut v: Vec<&'static str> = GROUPS.iter().flat_map(|(g, _)| group_exts(g)).collect();
    v.sort_unstable();
    v.dedup();
    v
}

// ───────────── 레지스트리 도우미 ─────────────

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn check(r: WIN32_ERROR, what: &str) -> Result<(), String> {
    if r == ERROR_SUCCESS { Ok(()) } else { Err(format!("{what}: {}", r.0)) }
}

fn create(path: &str) -> Result<Key, String> {
    let mut hk = HKEY::default();
    let p = HSTRING::from(path);
    let r = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            &p,
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_READ | KEY_WRITE,
            None,
            &mut hk,
            None,
        )
    };
    check(r, path)?;
    Ok(Key(hk))
}

fn set_str(path: &str, name: Option<&str>, value: &str) -> Result<(), String> {
    let k = create(path)?;
    let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = unsafe { std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2) };
    let n = name.map(HSTRING::from);
    let r = unsafe {
        match &n {
            Some(n) => RegSetValueExW(k.0, n, None, REG_SZ, Some(bytes)),
            None => RegSetValueExW(k.0, PCWSTR::null(), None, REG_SZ, Some(bytes)),
        }
    };
    check(r, path)
}

fn get_str(path: &str, name: Option<&str>) -> Option<String> {
    let p = HSTRING::from(path);
    let n = name.map(HSTRING::from);
    let mut buf = vec![0u16; 2048];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        let np = match &n {
            Some(n) => PCWSTR(n.as_ptr()),
            None => PCWSTR::null(),
        };
        RegGetValueW(
            HKEY_CURRENT_USER,
            &p,
            np,
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut len),
        )
    };
    if r != ERROR_SUCCESS {
        return None;
    }
    let chars = (len as usize / 2).saturating_sub(1);
    Some(String::from_utf16_lossy(&buf[..chars.min(buf.len())]))
}

fn delete_tree(path: &str) {
    // 하위 키·값과 함께 키 자체를 지운다
    let p = HSTRING::from(path);
    unsafe {
        let _ = RegDeleteTreeW(HKEY_CURRENT_USER, &p);
    }
}

fn delete_value(path: &str, name: &str) {
    let p = HSTRING::from(path);
    let n = HSTRING::from(name);
    unsafe {
        let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, &p, &n);
    }
}

fn delete_default_value(path: &str) {
    let p = HSTRING::from(path);
    unsafe {
        let mut hk = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, &p, None, KEY_WRITE, &mut hk) == ERROR_SUCCESS {
            let _ = RegDeleteValueW(hk, PCWSTR::null());
            let _ = RegCloseKey(hk);
        }
    }
}

/// 이 확장자를 지금 여는 프로그램 경로 (없으면 None)
fn default_exe(ext: &str) -> Option<String> {
    let assoc = HSTRING::from(format!(".{ext}"));
    let verb = HSTRING::from("open");
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE,
            ASSOCSTR_EXECUTABLE,
            &assoc,
            &verb,
            Some(PWSTR(buf.as_mut_ptr())),
            &mut len,
        )
    };
    if hr.is_err() {
        return None;
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
    let s = String::from_utf16_lossy(&buf[..n]);
    (!s.is_empty()).then_some(s)
}

fn notify() {
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

// ───────────── 문구 ─────────────

fn korean() -> bool {
    use windows::Win32::Globalization::GetUserDefaultUILanguage;
    (unsafe { GetUserDefaultUILanguage() } & 0x3ff) == 0x12
}

struct Words {
    view: &'static str,
    browse: &'static str,
    desc: &'static str,
}

fn words() -> Words {
    if korean() {
        Words { view: "Aleph로 보기", browse: "Aleph로 폴더 보기", desc: "광고 없이 뭐든 바로 보는 만능 뷰어" }
    } else {
        Words { view: "View with Aleph", browse: "Browse with Aleph", desc: "The ad-free viewer that opens almost anything" }
    }
}

fn type_name(group: &str, ext: &str) -> String {
    let up = ext.to_uppercase();
    let ko = korean();
    let kind = match (group, ko) {
        ("image", true) => "이미지",
        ("video", true) => "동영상",
        ("audio", true) => "오디오",
        ("pdf", true) => "PDF 문서",
        ("markdown", true) => "마크다운 문서",
        ("html", true) => "웹 문서",
        ("font", true) => "글꼴",
        ("model", true) => "3D 모델",
        (_, true) => "파일",
        ("image", false) => "Image",
        ("video", false) => "Video",
        ("audio", false) => "Audio",
        ("pdf", false) => "PDF Document",
        ("markdown", false) => "Markdown Document",
        ("html", false) => "Web Page",
        ("font", false) => "Font",
        ("model", false) => "3D Model",
        _ => "File",
    };
    if group == "pdf" { kind.to_string() } else { format!("{up} {kind}") }
}

// ───────────── 등록 / 해제 ─────────────

fn exe_path() -> Result<String, String> {
    let p = std::env::current_exe().map_err(|e| e.to_string())?;
    let s = p.to_string_lossy().into_owned();
    Ok(s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s))
}

/// 지금까지 등록한 모든 것을 지운다
fn clear_all() {
    for ext in all_exts() {
        let progid = format!("{PROGID_PREFIX}{ext}");
        delete_value(&format!(r"{CLASSES}\.{ext}\OpenWithProgids"), &progid);
        // 우리가 기본값을 넣었던 경우에만 되돌린다
        let dot = format!(r"{CLASSES}\.{ext}");
        if get_str(&dot, None).as_deref() == Some(progid.as_str()) {
            delete_default_value(&dot);
        }
        delete_tree(&format!(r"{CLASSES}\{progid}"));
        delete_tree(&format!(r"{CLASSES}\SystemFileAssociations\.{ext}\shell\{VERB}"));
    }
    for base in ["Directory", r"Directory\Background", "Drive"] {
        delete_tree(&format!(r"{CLASSES}\{base}\shell\{VERB}"));
    }
    delete_tree(&format!(r"{CLASSES}\Applications\aleph.exe"));
    delete_tree(CAPS_KEY);
    delete_value(r"Software\RegisteredApplications", "Aleph");
}

fn register(groups: &[String], context_menu: bool) -> Result<(), String> {
    let exe = exe_path()?;
    let open_cmd = format!("\"{exe}\" \"%1\"");
    let icon = format!("\"{exe}\",0");
    let w = words();

    let selected: Vec<(&str, Vec<&'static str>)> = GROUPS
        .iter()
        .filter(|(g, _)| groups.iter().any(|s| s == g))
        .map(|(g, _)| (*g, assoc_exts(g)))
        .collect();

    if !selected.is_empty() {
        let app = format!(r"{CLASSES}\Applications\aleph.exe");
        set_str(&app, Some("FriendlyAppName"), "Aleph")?;
        set_str(&format!(r"{app}\DefaultIcon"), None, &icon)?;
        set_str(&format!(r"{app}\shell\open\command"), None, &open_cmd)?;

        set_str(CAPS_KEY, Some("ApplicationName"), "Aleph")?;
        set_str(CAPS_KEY, Some("ApplicationDescription"), w.desc)?;
        set_str(CAPS_KEY, Some("ApplicationIcon"), &icon)?;

        for (group, exts) in &selected {
            for ext in exts {
                let progid = format!("{PROGID_PREFIX}{ext}");
                let pk = format!(r"{CLASSES}\{progid}");
                // 아무것도 연결되지 않은 형식이면 바로 Aleph가 기본 앱이 된다
                let unclaimed = default_exe(ext).is_none();
                set_str(&pk, None, &type_name(group, ext))?;
                set_str(&format!(r"{pk}\DefaultIcon"), None, &icon)?;
                set_str(&format!(r"{pk}\shell\open\command"), None, &open_cmd)?;
                set_str(&format!(r"{CLASSES}\.{ext}\OpenWithProgids"), Some(&progid), "")?;
                set_str(&format!(r"{app}\SupportedTypes"), Some(&format!(".{ext}")), "")?;
                set_str(&format!(r"{CAPS_KEY}\FileAssociations"), Some(&format!(".{ext}")), &progid)?;
                if unclaimed {
                    set_str(&format!(r"{CLASSES}\.{ext}"), None, &progid)?;
                }
            }
        }
        set_str(r"Software\RegisteredApplications", Some("Aleph"), CAPS_KEY)?;
    }

    if context_menu {
        for ext in all_exts() {
            let k = format!(r"{CLASSES}\SystemFileAssociations\.{ext}\shell\{VERB}");
            set_str(&k, None, w.view)?;
            set_str(&k, Some("Icon"), &icon)?;
            set_str(&format!(r"{k}\command"), None, &open_cmd)?;
        }
        for (base, arg) in [("Directory", "%1"), (r"Directory\Background", "%V"), ("Drive", "%1")] {
            let k = format!(r"{CLASSES}\{base}\shell\{VERB}");
            set_str(&k, None, w.browse)?;
            set_str(&k, Some("Icon"), &icon)?;
            set_str(&format!(r"{k}\command"), None, &format!("\"{exe}\" \"{arg}\""))?;
        }
    }

    set_str(APP_KEY, Some("AssocGroups"), &groups.join(","))?;
    set_str(APP_KEY, Some("ContextMenu"), if context_menu { "1" } else { "0" })?;
    set_str(APP_KEY, Some("ExePath"), &exe)?;
    Ok(())
}

fn stored() -> (Vec<String>, bool, Option<String>) {
    let groups = get_str(APP_KEY, Some("AssocGroups"))
        .map(|s| s.split(',').filter(|s| !s.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    let ctx = get_str(APP_KEY, Some("ContextMenu")).as_deref() == Some("1");
    (groups, ctx, get_str(APP_KEY, Some("ExePath")))
}

// ───────────── 명령 ─────────────

#[derive(Serialize)]
pub struct AssocGroup {
    id: &'static str,
    /// 대표 확장자 몇 개
    sample: Vec<&'static str>,
    count: usize,
    recommended: bool,
    enabled: bool,
    /// 지금 Aleph가 기본 앱인 확장자 수
    default_count: usize,
}

#[derive(Serialize)]
pub struct AssocStatus {
    groups: Vec<AssocGroup>,
    context_menu: bool,
    /// 등록할 때의 실행 파일과 지금 실행 파일이 다르면 false
    path_ok: bool,
    /// 지금 무엇이든 등록되어 있는가
    configured: bool,
    /// Windows 11 새 메뉴: on | off | unsupported | error:<이유>
    modern_menu: String,
}

/// Windows 11 새 오른쪽 클릭 메뉴(앱 패키지)를 오른쪽 클릭 메뉴 설정에 맞춘다
fn sync_modern(ctx: bool) -> String {
    if !is_win11() {
        return "unsupported".into();
    }
    let Ok(exe) = exe_path() else { return "error:exe".into() };
    let dir = std::path::Path::new(&exe).parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let want = format!("on:{}", dir.display());
    let stored = get_str(APP_KEY, Some("ModernMenu")).unwrap_or_default();
    let result = if ctx {
        if stored == want {
            return "on".into();
        }
        match crate::modernmenu::register(&dir, words().desc) {
            Ok(()) => want.clone(),
            Err(e) => format!("error:{e}"),
        }
    } else {
        if stored.starts_with("on:") {
            let _ = crate::modernmenu::unregister();
        }
        "off".into()
    };
    let _ = set_str(APP_KEY, Some("ModernMenu"), &result);
    modern_state(&result)
}

fn modern_state(stored: &str) -> String {
    if !is_win11() {
        "unsupported".into()
    } else if stored.starts_with("on:") {
        "on".into()
    } else if stored.starts_with("error:") {
        stored.to_string()
    } else {
        "off".into()
    }
}

fn status() -> AssocStatus {
    let (groups, ctx, stored_exe) = stored();
    let exe = exe_path().unwrap_or_default().to_lowercase();
    let nothing = groups.is_empty() && !ctx;
    let configured = !nothing;
    let path_ok = nothing || stored_exe.map(|s| s.to_lowercase() == exe).unwrap_or(true);
    let out = GROUPS
        .iter()
        .map(|(id, rec)| {
            let exts = assoc_exts(id);
            let enabled = groups.iter().any(|g| g == id);
            let default_count = exts
                .iter()
                .filter(|e| default_exe(e).map(|p| p.to_lowercase() == exe).unwrap_or(false))
                .count();
            AssocGroup {
                id,
                sample: sample(&exts),
                count: exts.len(),
                recommended: *rec,
                enabled,
                default_count,
            }
        })
        .collect();
    let modern_menu = modern_state(&get_str(APP_KEY, Some("ModernMenu")).unwrap_or_default());
    AssocStatus { groups: out, context_menu: ctx, path_ok, configured, modern_menu }
}

#[tauri::command(async)]
pub fn assoc_status() -> AssocStatus {
    status()
}

#[tauri::command(async)]
pub fn assoc_apply(groups: Vec<String>, context_menu: bool) -> Result<AssocStatus, String> {
    clear_all();
    let r = register(&groups, context_menu);
    notify();
    r?;
    sync_modern(context_menu);
    Ok(status())
}

/// Windows 설정 > 기본 앱 > Aleph 페이지를 연다
#[tauri::command(async)]
pub fn open_default_apps() -> Result<(), String> {
    let has_caps = get_str(CAPS_KEY, Some("ApplicationName")).is_some();
    let uri = if has_caps { "ms-settings:defaultapps?registeredAppUser=Aleph" } else { "ms-settings:defaultapps" };
    // explorer.exe에 넘기면 설정 앱이 안 뜰 때가 있어 셸로 직접 연다
    let r = unsafe {
        windows::Win32::UI::Shell::ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &HSTRING::from(uri),
            PCWSTR::null(),
            PCWSTR::null(),
            windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
        )
    };
    if r.0 as isize <= 32 {
        return Err(format!("ShellExecute {}", r.0 as isize));
    }
    Ok(())
}

/// 설치 프로그램용: `aleph.exe --register` / `--unregister`
pub fn cli(arg: &str) -> Option<i32> {
    match arg {
        "--register" => {
            let groups: Vec<String> = GROUPS.iter().filter(|(_, r)| *r).map(|(g, _)| g.to_string()).collect();
            clear_all();
            let r = register(&groups, true);
            notify();
            let m = sync_modern(true);
            Some(if r.is_ok() && !m.starts_with("error") { 0 } else { 1 })
        }
        "--unregister" => {
            let _ = crate::modernmenu::unregister();
            clear_all();
            delete_tree(APP_KEY);
            notify();
            Some(0)
        }
        _ => None,
    }
}

/// 프로그램을 옮기거나 업데이트해서 경로가 바뀌었으면 등록을 새 경로로 고친다
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn refresh_if_moved() {
    let (groups, ctx, stored_exe) = stored();
    let Some(old) = stored_exe else { return };
    let Ok(now) = exe_path() else { return };
    if old.to_lowercase() != now.to_lowercase() && (!groups.is_empty() || ctx) {
        clear_all();
        let _ = register(&groups, ctx);
        notify();
        sync_modern(ctx);
    }
}

/// Windows 11 이상인가 (Mica 배경 사용 여부)
pub fn is_win11() -> bool {
    let p = HSTRING::from(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let n = HSTRING::from("CurrentBuildNumber");
    let mut buf = [0u16; 32];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, &p, &n, RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut len))
    };
    if r != ERROR_SUCCESS {
        return false;
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
    String::from_utf16_lossy(&buf[..n]).parse::<u32>().map(|b| b >= 22000).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_are_sane() {
        assert!(assoc_exts("image").contains(&"jpg"));
        assert!(assoc_exts("image").contains(&"heic"));
        assert!(!assoc_exts("code").contains(&"bat"));
        assert!(group_exts("code").contains(&"bat"));
        assert!(!group_exts("text").contains(&"license"));
        assert_eq!(type_name("pdf", "pdf").is_empty(), false);
    }
}
