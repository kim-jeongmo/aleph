// 릴리스 빌드에서 콘솔 창 숨김
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod assoc;
mod exifinfo;
mod fsops;
mod archive;
mod audio;
mod docs;
mod edit;
mod kinds;
mod l10n;
mod media;
#[cfg(windows)]
mod player;
#[cfg(windows)]
mod modernmenu;
mod pool;
mod protocol;
#[cfg(windows)]
mod shell;
mod text;
mod thumb;

use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// 명령줄로 받은 "처음 열 경로" (탐색기에서 더블클릭 등)
pub struct LaunchState(pub Mutex<Option<String>>);

fn path_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().skip(1).find(|a| !a.starts_with('-'))
}

/// 창 배경 재질: Windows 11이면 Mica, 아니면 단색
pub struct Material(pub &'static str);

#[tauri::command]
fn window_material(state: tauri::State<'_, Material>) -> &'static str {
    state.0
}

#[tauri::command]
fn take_launch_path(state: tauri::State<'_, LaunchState>) -> Option<String> {
    state.0.lock().ok().and_then(|mut g| g.take())
}

fn main() {
    // 설치/제거 프로그램이 부르는 명령: 창을 띄우지 않고 끝낸다
    #[cfg(windows)]
    if let Some(code) = std::env::args().nth(1).and_then(|a| assoc::cli(&a)) {
        std::process::exit(code);
    }
    let launch = path_arg(std::env::args());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // 이미 실행 중이면 새 창을 띄우지 않고 기존 창에서 연다
            if let Some(p) = path_arg(argv) {
                let _ = app.emit("open-path", p);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    // 보이기 여부와 테두리는 저장하지 않는다 (테두리는 앱이 직접 그림)
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .manage(LaunchState(Mutex::new(launch)))
        .on_window_event(|w, e| {
            // 메인 창이 움직이면 영상 위 조작 창도 따라간다
            #[cfg(windows)]
            if w.label() == "main" && matches!(e, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                player::layout(w.app_handle());
            }
        })
        .setup(|app| {
            let mut material = "solid";
            if let Some(w) = app.get_webview_window("main") {
                // 예전 버전이 저장한 창 상태가 테두리를 되살리지 않게
                let _ = w.set_decorations(false);
            }
            #[cfg(windows)]
            {
                use tauri::window::{Effect, EffectsBuilder};
                if assoc::is_win11() {
                    if let Some(w) = app.get_webview_window("main") {
                        if w.set_effects(EffectsBuilder::new().effect(Effect::Mica).build()).is_ok() {
                            material = "mica";
                        }
                    }
                }
                // 릴리스 빌드만: 프로그램 위치가 바뀌었으면 파일 연결 경로를 고친다
                #[cfg(not(debug_assertions))]
                std::thread::spawn(assoc::refresh_if_moved);
            }
            app.manage(Material(material));
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("aleph", |_ctx, request, responder| {
            protocol::handle(request, responder);
        })
        .invoke_handler(tauri::generate_handler![
            take_launch_path,
            l10n::set_ui_lang,
            window_material,
            #[cfg(windows)]
            assoc::assoc_status,
            #[cfg(windows)]
            assoc::assoc_apply,
            #[cfg(windows)]
            assoc::open_default_apps,
            fsops::list_dir,
            fsops::list_subdirs,
            fsops::list_places,
            fsops::file_info,
            fsops::read_bytes,
            fsops::reveal_in_explorer,
            fsops::open_default,
            fsops::open_external,
            fsops::move_to_trash,
            media::media_duration,
            audio::audio_peaks,
            audio::audio_peaks_cancel,
            #[cfg(windows)]
            player::mpv_available,
            #[cfg(windows)]
            player::mpv_open,
            #[cfg(windows)]
            player::mpv_bounds,
            #[cfg(windows)]
            player::mpv_set,
            #[cfg(windows)]
            player::mpv_command,
            #[cfg(windows)]
            player::mpv_stop,
            #[cfg(windows)]
            player::mpv_suspend,
            #[cfg(windows)]
            player::mpv_refresh,
            docs::render_document,
            edit::image_save,
            text::load_code,
            text::save_text,
            text::syntax_css,
            text::render_markdown,
            exifinfo::read_exif,
        ])
        .run(tauri::generate_context!())
        .expect("Aleph 실행 실패");
}
