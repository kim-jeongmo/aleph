//! Aleph 탐색기 오른쪽 클릭 메뉴 확장 (Windows 11 새 메뉴).
//!
//! Windows 11의 새 메뉴는 예전 레지스트리 동사(shell\verb)를 보여주지 않고,
//! 앱 패키지에 등록된 IExplorerCommand만 보여준다. 이 DLL이 그 IExplorerCommand다.
//! 앱(aleph.exe)과 같은 폴더에 두고, 앱이 '스파스 패키지'로 등록한다 (assoc.rs).
//! Explorer가 dllhost.exe(서로게이트)에서 이 DLL을 불러 쓴다.

#![allow(non_snake_case)]

use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, Ordering};
use windows::Win32::Foundation::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::System::SystemServices::DLL_PROCESS_ATTACH;
use windows::Win32::UI::Shell::*;
use windows::core::*;

#[path = "../../src/kinds.rs"]
#[allow(dead_code)]
mod kinds;

/// 이 값은 앱 패키지 매니페스트(assoc.rs)와 같아야 한다
pub const CLSID_VIEW: GUID = GUID::from_u128(0x7d3c9a52_4b1e_4f6a_9c2d_8e5f1a3b6c71);

static MODULE: AtomicIsize = AtomicIsize::new(0);

#[unsafe(no_mangle)]
extern "system" fn DllMain(hinst: HINSTANCE, reason: u32, _reserved: *mut c_void) -> BOOL {
    if reason == DLL_PROCESS_ATTACH {
        MODULE.store(hinst.0 as isize, Ordering::Relaxed);
    }
    TRUE
}

/// DLL 옆의 aleph.exe
fn exe_path() -> Option<PathBuf> {
    let mut buf = [0u16; 1024];
    let h = HMODULE(MODULE.load(Ordering::Relaxed) as *mut c_void);
    let n = unsafe { GetModuleFileNameW(Some(h), &mut buf) } as usize;
    if n == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buf[..n])).with_file_name("aleph.exe"))
}

fn korean() -> bool {
    use windows::Win32::Globalization::GetUserDefaultUILanguage;
    (unsafe { GetUserDefaultUILanguage() } & 0x3ff) == 0x12
}

fn dup(s: &str) -> Result<PWSTR> {
    let h = HSTRING::from(s);
    unsafe { SHStrDupW(&h) }
}

/// 선택한 항목들의 파일 경로
fn paths(items: Option<&IShellItemArray>, max: u32) -> Vec<String> {
    let Some(arr) = items else { return Vec::new() };
    let n = unsafe { arr.GetCount() }.unwrap_or(0).min(max);
    let mut out = Vec::new();
    for i in 0..n {
        let Ok(item) = (unsafe { arr.GetItemAt(i) }) else { continue };
        let Ok(p) = (unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }) else { continue };
        let s = unsafe { p.to_string() }.unwrap_or_default();
        unsafe { CoTaskMemFree(Some(p.0 as *const c_void)) };
        if !s.is_empty() {
            out.push(s);
        }
    }
    out
}

/// Aleph가 볼 수 있는 항목인가 (폴더 포함)
fn viewable(path: &str) -> bool {
    let p = Path::new(path);
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = kinds::ext_of_name(&name);
    match kinds::classify(&name, &ext) {
        kinds::Kind::Archive | kinds::Kind::Office => false,
        kinds::Kind::Unknown => p.is_dir(),
        _ => true,
    }
}

#[implement(IExplorerCommand)]
struct ViewCommand;

impl IExplorerCommand_Impl for ViewCommand_Impl {
    fn GetTitle(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        dup(if korean() { "Aleph로 보기" } else { "View with Aleph" })
    }

    fn GetIcon(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        let exe = exe_path().ok_or_else(|| Error::from(E_FAIL))?;
        dup(&format!("{},0", exe.display()))
    }

    fn GetToolTip(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLSID_VIEW)
    }

    fn GetState(&self, items: Ref<'_, IShellItemArray>, _ok_to_be_slow: BOOL) -> Result<u32> {
        let first = paths(items.as_ref(), 1);
        let show = first.first().map(|p| viewable(p)).unwrap_or(false);
        Ok(if show { ECS_ENABLED.0 as u32 } else { ECS_HIDDEN.0 as u32 })
    }

    fn Invoke(&self, items: Ref<'_, IShellItemArray>, _bc: Ref<'_, IBindCtx>) -> Result<()> {
        let exe = exe_path().ok_or_else(|| Error::from(E_FAIL))?;
        // 여러 개를 골랐으면 첫 항목을 연다 (같은 폴더의 나머지는 뷰어에서 넘겨 볼 수 있다)
        if let Some(p) = paths(items.as_ref(), 1).into_iter().next() {
            std::process::Command::new(exe).arg(p).spawn().map_err(|_| Error::from(E_FAIL))?;
        }
        Ok(())
    }

    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<'_, IUnknown>, riid: *const GUID, ppv: *mut *mut c_void) -> Result<()> {
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let cmd: IExplorerCommand = ViewCommand.into();
        unsafe { cmd.query(riid, ppv).ok() }
    }

    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}

#[unsafe(no_mangle)]
extern "system" fn DllGetClassObject(clsid: *const GUID, riid: *const GUID, ppv: *mut *mut c_void) -> HRESULT {
    if ppv.is_null() || clsid.is_null() {
        return E_POINTER;
    }
    unsafe {
        *ppv = std::ptr::null_mut();
        if *clsid != CLSID_VIEW {
            return CLASS_E_CLASSNOTAVAILABLE;
        }
        let f: IClassFactory = Factory.into();
        f.query(riid, ppv)
    }
}

#[unsafe(no_mangle)]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}
