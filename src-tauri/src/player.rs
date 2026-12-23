//! 동영상·음악 재생 엔진: libmpv (MediaKit과 같은 엔진, 안에 FFmpeg).
//!
//! - libmpv-2.dll은 실행 중에 불러온다(동적 연결). 없으면 웹 플레이어로 대신 재생한다.
//!   상용 배포 시 반드시 LGPL로 빌드한 libmpv를 써야 한다 (ROADMAP/출시 확인 목록).
//! - 화면: 메인 창 안에 자식 창을 만들어 mpv가 거기에 그린다(웹 화면 앞).
//!   웹 화면 '뒤'에 두는 방법은 Windows가 비춰 주지 않아 쓸 수 없었다.
//! - 조작 UI: 영상 위에 투명한 별도 창(overlay.html, 레이블 "overlay")을 띄워 재생 막대 등을 그린다.
//!   메인 창에 붙어 함께 움직이고(owner), 포커스를 받지 않아 키보드는 메인 창이 계속 받는다.

use libloading::{Library, Symbol};
use serde::Serialize;
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};

type Handle = *mut c_void;

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
}

const FMT_FLAG: c_int = 3;
const FMT_DOUBLE: c_int = 5;
const EV_SHUTDOWN: c_int = 1;
const EV_END_FILE: c_int = 7;
const EV_FILE_LOADED: c_int = 8;
const EV_VIDEO_RECONFIG: c_int = 17;
const EV_PROPERTY_CHANGE: c_int = 22;
const END_ERROR: c_int = 4;

/// libmpv 함수들
struct Api {
    _lib: Library,
    create: unsafe extern "C" fn() -> Handle,
    initialize: unsafe extern "C" fn(Handle) -> c_int,
    set_option_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    set_property_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    command: unsafe extern "C" fn(Handle, *mut *const c_char) -> c_int,
    observe_property: unsafe extern "C" fn(Handle, u64, *const c_char, c_int) -> c_int,
    wait_event: unsafe extern "C" fn(Handle, f64) -> *mut MpvEvent,
    get_property: unsafe extern "C" fn(Handle, *const c_char, c_int, *mut c_void) -> c_int,
    error_string: unsafe extern "C" fn(c_int) -> *const c_char,
}

unsafe impl Send for Api {}
unsafe impl Sync for Api {}

fn load_api() -> Option<Api> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let lib = unsafe { Library::new(dir.join("libmpv-2.dll")) }.ok()?;
    unsafe {
        macro_rules! sym {
            ($n:literal) => {{
                let s: Symbol<_> = lib.get($n).ok()?;
                *s
            }};
        }
        Some(Api {
            create: sym!(b"mpv_create\0"),
            initialize: sym!(b"mpv_initialize\0"),
            set_option_string: sym!(b"mpv_set_option_string\0"),
            set_property_string: sym!(b"mpv_set_property_string\0"),
            command: sym!(b"mpv_command\0"),
            observe_property: sym!(b"mpv_observe_property\0"),
            wait_event: sym!(b"mpv_wait_event\0"),
            get_property: sym!(b"mpv_get_property\0"),
            error_string: sym!(b"mpv_error_string\0"),
            _lib: lib,
        })
    }
}

fn api() -> Option<&'static Api> {
    static A: OnceLock<Option<Api>> = OnceLock::new();
    A.get_or_init(load_api).as_ref()
}

struct Player {
    mpv: Handle,
    /// 영상을 그리는 자식 창
    hwnd: isize,
    /// 마지막 영상 영역 (메인 창 안쪽 물리 픽셀)
    bounds: (i32, i32, i32, i32),
    visible: bool,
    /// 메인 화면에 대화상자 등이 떠 있어 잠시 숨김
    suspended: bool,
}
unsafe impl Send for Player {}

fn player() -> &'static Mutex<Option<Player>> {
    static P: OnceLock<Mutex<Option<Player>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(None))
}

fn cstr(s: &str) -> CString {
    CString::new(s.replace('\0', "")).unwrap_or_default()
}

fn err_text(a: &Api, code: c_int) -> String {
    unsafe { CStr::from_ptr((a.error_string)(code)) }.to_string_lossy().into_owned()
}

fn command(a: &Api, mpv: Handle, args: &[&str]) -> Result<(), String> {
    let owned: Vec<CString> = args.iter().map(|s| cstr(s)).collect();
    let mut ptrs: Vec<*const c_char> = owned.iter().map(|c| c.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    let r = unsafe { (a.command)(mpv, ptrs.as_mut_ptr()) };
    if r < 0 { Err(err_text(a, r)) } else { Ok(()) }
}

// ───────────── 영상용 자식 창 (Win32) ─────────────

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Gdi::{CreateSolidBrush, HBRUSH};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::*;
    use windows::core::w;

    unsafe extern "system" fn proc_(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        // 마우스는 웹 화면이 받도록 투명하게
        if m == WM_NCHITTEST {
            return LRESULT(HTTRANSPARENT as isize);
        }
        unsafe { DefWindowProcW(h, m, w, l) }
    }

    pub fn create(parent: isize) -> Option<isize> {
        unsafe {
            let inst = GetModuleHandleW(None).ok()?;
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc_),
                hInstance: inst.into(),
                lpszClassName: w!("AlephVideo"),
                hbrBackground: HBRUSH(CreateSolidBrush(windows::Win32::Foundation::COLORREF(0)).0),
                ..Default::default()
            };
            RegisterClassW(&wc);
            let h = CreateWindowExW(
                WS_EX_NOACTIVATE,
                w!("AlephVideo"),
                w!(""),
                WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                0,
                0,
                1,
                1,
                Some(HWND(parent as *mut _)),
                None,
                Some(inst.into()),
                None,
            )
            .ok()?;
            Some(h.0 as isize)
        }
    }

    /// 위치·크기를 맞추고 보이거나 숨긴다
    pub fn place(h: isize, x: i32, y: i32, w: i32, hh: i32, visible: bool) {
        unsafe {
            let hwnd = HWND(h as *mut _);
            // 웹 화면 앞에 둔다 (조작 UI는 그 위의 투명 '조작 창'이 그린다)
            let _ = SetWindowPos(hwnd, Some(HWND_TOP), x, y, w.max(1), hh.max(1), SWP_NOACTIVATE);
            let _ = ShowWindow(hwnd, if visible { SW_SHOWNA } else { SW_HIDE });
        }
    }
}

// ───────────── 이벤트 → 프런트엔드 ─────────────

#[derive(Serialize, Clone)]
struct PropMsg {
    name: String,
    value: Option<serde_json::Value>,
}

#[derive(Serialize, Clone)]
struct EventMsg {
    kind: &'static str,
    error: Option<String>,
}

fn event_loop(app: AppHandle, mpv: Handle) {
    let mpv = mpv as usize;
    std::thread::Builder::new()
        .name("aleph-mpv".into())
        .spawn(move || {
            let Some(a) = api() else { return };
            let mpv = mpv as Handle;
            loop {
                let ev = unsafe { &*(a.wait_event)(mpv, -1.0) };
                match ev.event_id {
                    EV_SHUTDOWN => break,
                    EV_PROPERTY_CHANGE => {
                        let p = unsafe { &*(ev.data as *const MpvEventProperty) };
                        let name = unsafe { CStr::from_ptr(p.name) }.to_string_lossy().into_owned();
                        let value = if p.data.is_null() {
                            None
                        } else {
                            match p.format {
                                FMT_DOUBLE => serde_json::Number::from_f64(unsafe { *(p.data as *const f64) }).map(serde_json::Value::Number),
                                FMT_FLAG => Some(serde_json::Value::Bool(unsafe { *(p.data as *const c_int) } != 0)),
                                _ => None,
                            }
                        };
                        let _ = app.emit("mpv-prop", PropMsg { name, value });
                    }
                    EV_FILE_LOADED => {
                        let _ = app.emit("mpv-event", EventMsg { kind: "loaded", error: None });
                    }
                    EV_VIDEO_RECONFIG => {
                        let _ = app.emit("mpv-event", EventMsg { kind: "video", error: None });
                    }
                    EV_END_FILE => {
                        let e = unsafe { &*(ev.data as *const MpvEventEndFile) };
                        if e.reason == END_ERROR {
                            let _ = app.emit("mpv-event", EventMsg { kind: "error", error: Some(err_text(a, e.error)) });
                        }
                    }
                    _ => {}
                }
            }
        })
        .ok();
}

fn ensure(app: &AppHandle) -> Result<(), String> {
    let a = api().ok_or_else(|| crate::l!("libmpv-2.dll을 찾을 수 없습니다", "libmpv-2.dll was not found"))?;
    if player().lock().map_err(|e| e.to_string())?.is_some() {
        return Ok(());
    }
    // 자식 창은 UI 스레드에서 만든다
    let win = app.get_webview_window("main").ok_or_else(|| crate::l!("창 없음", "No window"))?;
    let parent = win.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(win::create(parent));
    })
    .map_err(|e| e.to_string())?;
    let hwnd = rx.recv().map_err(|e| e.to_string())?.ok_or_else(|| crate::l!("영상 창을 만들 수 없습니다", "Can't create the video window"))?;

    let mpv = unsafe { (a.create)() };
    if mpv.is_null() {
        return Err(crate::l!("mpv를 시작할 수 없습니다", "Can't start mpv"));
    }
    let opt = |k: &str, v: &str| unsafe { (a.set_option_string)(mpv, cstr(k).as_ptr(), cstr(v).as_ptr()) };
    opt("wid", &hwnd.to_string());
    opt("vo", "gpu-next");
    opt("hwdec", "auto-safe");
    opt("keep-open", "yes");
    opt("idle", "yes");
    opt("osc", "no");
    opt("osd-level", "0");
    opt("input-default-bindings", "no");
    opt("input-vo-keyboard", "no");
    opt("input-cursor", "no");
    opt("cursor-autohide", "no");
    opt("terminal", "no");
    opt("sub-auto", "fuzzy");
    opt("sub-codepage", "auto");
    opt("audio-display", "no");
    opt("background-color", "#000000");
    let r = unsafe { (a.initialize)(mpv) };
    if r < 0 {
        return Err(err_text(a, r));
    }
    for (i, (name, fmt)) in [
        ("time-pos", FMT_DOUBLE),
        ("duration", FMT_DOUBLE),
        ("pause", FMT_FLAG),
        ("volume", FMT_DOUBLE),
        ("mute", FMT_FLAG),
        ("speed", FMT_DOUBLE),
        ("eof-reached", FMT_FLAG),
        ("width", FMT_DOUBLE),
        ("height", FMT_DOUBLE),
        ("demuxer-cache-time", FMT_DOUBLE),
    ]
    .iter()
    .enumerate()
    {
        unsafe { (a.observe_property)(mpv, i as u64, cstr(name).as_ptr(), *fmt) };
    }
    event_loop(app.clone(), mpv);
    *player().lock().map_err(|e| e.to_string())? = Some(Player { mpv, hwnd, bounds: (0, 0, 1, 1), visible: false, suspended: false });
    ensure_overlay(app)?;
    Ok(())
}

/// 영상 위 투명 조작 창
fn ensure_overlay(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("overlay").is_some() {
        return Ok(());
    }
    let main = app.get_webview_window("main").ok_or("main")?;
    tauri::WebviewWindowBuilder::new(app, "overlay", tauri::WebviewUrl::App("overlay.html".into()))
        .title("Aleph")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(false)
        .parent(&main)
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 영상 창과 조작 창을 마지막 영역에 맞춘다 (메인 창이 움직였을 때도 부른다)
pub fn layout(app: &AppHandle) {
    let Some((hwnd, (x, y, w, h), vis)) = player().lock().ok().and_then(|g| g.as_ref().map(|p| (p.hwnd, p.bounds, p.visible && !p.suspended))) else {
        return;
    };
    let _ = app.run_on_main_thread(move || win::place(hwnd, x, y, w, h, vis));
    if let (Some(ov), Some(main)) = (app.get_webview_window("overlay"), app.get_webview_window("main")) {
        if vis {
            if let Ok(pos) = main.inner_position() {
                let _ = ov.set_position(tauri::PhysicalPosition::new(pos.x + x, pos.y + y));
                let _ = ov.set_size(tauri::PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
                let _ = ov.show();
            }
        } else {
            let _ = ov.hide();
        }
    }
}

fn with<T>(f: impl FnOnce(&Api, &Player) -> Result<T, String>) -> Result<T, String> {
    let a = api().ok_or_else(|| crate::l!("libmpv 없음", "libmpv is not available"))?;
    let g = player().lock().map_err(|e| e.to_string())?;
    let p = g.as_ref().ok_or_else(|| crate::l!("플레이어가 아직 없습니다", "The player isn't ready yet"))?;
    f(a, p)
}

// ───────────── 명령 ─────────────

/// libmpv를 쓸 수 있는가 (없으면 웹 플레이어로)
#[tauri::command]
pub fn mpv_available() -> bool {
    api().is_some()
}

#[tauri::command(async)]
pub fn mpv_open(app: AppHandle, path: String, speed: f64, volume: f64) -> Result<(), String> {
    ensure(&app)?;
    with(|a, p| {
        let set = |k: &str, v: &str| unsafe { (a.set_property_string)(p.mpv, cstr(k).as_ptr(), cstr(v).as_ptr()) };
        set("speed", &speed.to_string());
        set("volume", &volume.to_string());
        set("pause", "no");
        // 압축 안의 파일은 지원하지 않는다 (실제 파일 경로만)
        command(a, p.mpv, &["loadfile", &path, "replace"])
    })
}

/// 영상 영역 위치 (창 안쪽 물리 픽셀)
#[tauri::command]
pub fn mpv_bounds(app: AppHandle, x: f64, y: f64, w: f64, h: f64, visible: bool) -> Result<(), String> {
    if let Ok(mut g) = player().lock() {
        let Some(p) = g.as_mut() else { return Ok(()) };
        p.bounds = (x.round() as i32, y.round() as i32, w.round() as i32, h.round() as i32);
        p.visible = visible;
    }
    layout(&app);
    Ok(())
}

/// 메인 화면에 대화상자·메뉴가 떠 있는 동안 영상과 조작 창을 잠시 숨긴다
#[tauri::command]
pub fn mpv_suspend(app: AppHandle, on: bool) {
    if let Ok(mut g) = player().lock() {
        if let Some(p) = g.as_mut() {
            p.suspended = on;
        }
    }
    layout(&app);
}

/// 속성 바꾸기 (pause, speed, volume, mute …)
#[tauri::command]
pub fn mpv_set(name: String, value: String) -> Result<(), String> {
    with(|a, p| {
        let r = unsafe { (a.set_property_string)(p.mpv, cstr(&name).as_ptr(), cstr(&value).as_ptr()) };
        if r < 0 { Err(err_text(a, r)) } else { Ok(()) }
    })
}

/// mpv 명령 (seek 등)
#[tauri::command]
pub fn mpv_command(args: Vec<String>) -> Result<(), String> {
    with(|a, p| {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        command(a, p.mpv, &refs)
    })
}

/// 재생을 멈추고 영상 창을 숨긴다
#[tauri::command]
pub fn mpv_stop(app: AppHandle) -> Result<(), String> {
    let _ = with(|a, p| command(a, p.mpv, &["stop"]));
    if let Ok(mut g) = player().lock() {
        if let Some(p) = g.as_mut() {
            p.visible = false;
        }
    }
    layout(&app);
    Ok(())
}

/// 지금 상태(길이·일시정지·음량·배속 …)를 다시 알려 준다. 조작 창이 나중에 열렸을 때 쓴다.
#[tauri::command]
pub fn mpv_refresh(app: AppHandle) -> Result<(), String> {
    with(|a, p| {
        for (name, fmt) in [
            ("duration", FMT_DOUBLE),
            ("time-pos", FMT_DOUBLE),
            ("pause", FMT_FLAG),
            ("volume", FMT_DOUBLE),
            ("mute", FMT_FLAG),
            ("speed", FMT_DOUBLE),
        ] {
            let value = if fmt == FMT_DOUBLE {
                let mut v = 0f64;
                let r = unsafe { (a.get_property)(p.mpv, cstr(name).as_ptr(), fmt, &mut v as *mut f64 as *mut c_void) };
                (r >= 0).then(|| serde_json::Number::from_f64(v).map(serde_json::Value::Number)).flatten()
            } else {
                let mut v: c_int = 0;
                let r = unsafe { (a.get_property)(p.mpv, cstr(name).as_ptr(), fmt, &mut v as *mut c_int as *mut c_void) };
                (r >= 0).then_some(serde_json::Value::Bool(v != 0))
            };
            let _ = app.emit("mpv-prop", PropMsg { name: name.to_string(), value });
        }
        Ok(())
    })
}
