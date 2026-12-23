//! 파일 시스템 명령: 폴더 목록, 즐겨찾기/드라이브, 파일 정보, 휴지통 등

use crate::kinds::{self, Kind};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn ms(t: std::io::Result<SystemTime>) -> f64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

#[cfg(windows)]
fn is_hidden(_name: &str, md: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM
    md.file_attributes() & 0x6 != 0
}

#[cfg(not(windows))]
fn is_hidden(name: &str, _md: &fs::Metadata) -> bool {
    name.starts_with('.')
}

#[derive(Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: f64,
    pub kind: Kind,
    pub ext: String,
}

#[tauri::command(async)]
pub fn list_dir(path: String, show_hidden: bool) -> Result<Vec<Entry>, String> {
    // 압축 파일은 폴더처럼 연다 (경로: 압축파일|안쪽경로)
    if path.contains(crate::archive::SEP) {
        return crate::archive::list_dir(&path);
    }
    let rd = fs::read_dir(&path).map_err(err)?;
    let mut out = Vec::with_capacity(256);
    for de in rd.flatten() {
        let Ok(mut md) = de.metadata() else { continue };
        if md.file_type().is_symlink() {
            match fs::metadata(de.path()) {
                Ok(m) => md = m,
                Err(_) => continue,
            }
        }
        let name = de.file_name().to_string_lossy().into_owned();
        if !show_hidden && is_hidden(&name, &md) {
            continue;
        }
        let is_dir = md.is_dir();
        let ext = if is_dir { String::new() } else { kinds::ext_of_name(&name) };
        let mut kind = if is_dir { Kind::Folder } else { kinds::classify(&name, &ext) };
        if !is_dir {
            kind = kinds::refine(&de.path(), &ext, kind);
        }
        out.push(Entry {
            path: de.path().to_string_lossy().into_owned(),
            size: if is_dir { 0 } else { md.len() },
            mtime: ms(md.modified()),
            name,
            is_dir,
            kind,
            ext,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct DirNode {
    pub name: String,
    pub path: String,
}

#[tauri::command(async)]
pub fn list_subdirs(path: String, show_hidden: bool) -> Result<Vec<DirNode>, String> {
    let rd = fs::read_dir(&path).map_err(err)?;
    let mut out = Vec::new();
    for de in rd.flatten() {
        let Ok(ft) = de.file_type() else { continue };
        let is_dir = ft.is_dir() || (ft.is_symlink() && de.path().is_dir());
        if !is_dir {
            continue;
        }
        let name = de.file_name().to_string_lossy().into_owned();
        if !show_hidden {
            if let Ok(md) = de.metadata() {
                if is_hidden(&name, &md) {
                    continue;
                }
            }
        }
        out.push(DirNode { name, path: de.path().to_string_lossy().into_owned() });
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Place {
    /// 즐겨찾기는 번역 키(desktop 등), 드라이브는 표시 이름
    pub name: String,
    pub path: String,
    /// place | drive | usb | network | cd
    pub icon: &'static str,
    pub is_drive: bool,
    /// 드라이브 전체/남은 용량 (바이트)
    pub total: Option<u64>,
    pub free: Option<u64>,
}

#[tauri::command(async)]
pub fn list_places() -> Vec<Place> {
    let mut out = Vec::new();
    let known: [(&str, Option<PathBuf>); 6] = [
        ("desktop", dirs::desktop_dir()),
        ("downloads", dirs::download_dir()),
        ("documents", dirs::document_dir()),
        ("pictures", dirs::picture_dir()),
        ("videos", dirs::video_dir()),
        ("music", dirs::audio_dir()),
    ];
    for (key, p) in known {
        if let Some(p) = p.filter(|p| p.is_dir()) {
            out.push(Place {
                name: key.into(),
                path: p.to_string_lossy().into_owned(),
                icon: "place",
                is_drive: false,
                total: None,
                free: None,
            });
        }
    }
    out.extend(drives());
    out
}

#[cfg(windows)]
fn drives() -> Vec<Place> {
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
    use windows::core::HSTRING;
    let mut out = Vec::new();
    let mask = unsafe { GetLogicalDrives() };
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root = format!("{letter}:\\");
        let h = HSTRING::from(root.as_str());
        let ty = unsafe { GetDriveTypeW(&h) };
        // 2=이동식 3=고정 4=네트워크 5=CD
        let icon = match ty {
            2 => "usb",
            4 => "network",
            5 => "cd",
            _ => "drive",
        };
        let mut label = String::new();
        if ty == 3 || ty == 2 {
            let mut buf = [0u16; 261];
            if unsafe { GetVolumeInformationW(&h, Some(&mut buf), None, None, None, None) }.is_ok() {
                let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
                label = String::from_utf16_lossy(&buf[..n]);
            }
        }
        let name = if label.is_empty() { format!("({letter}:)") } else { format!("{label} ({letter}:)") };
        let (mut total, mut free) = (None, None);
        if ty == 3 || ty == 2 {
            let (mut f, mut t) = (0u64, 0u64);
            if unsafe { GetDiskFreeSpaceExW(&h, Some(&mut f), Some(&mut t), None) }.is_ok() && t > 0 {
                total = Some(t);
                free = Some(f);
            }
        }
        out.push(Place { name, path: root, icon, is_drive: true, total, free });
    }
    out
}

#[cfg(not(windows))]
fn drives() -> Vec<Place> {
    let mut v = vec![Place { name: "/".into(), path: "/".into(), icon: "drive", is_drive: true, total: None, free: None }];
    if let Some(h) = dirs::home_dir() {
        v.insert(0, Place { name: "home".into(), path: h.to_string_lossy().into_owned(), icon: "place", is_drive: false, total: None, free: None });
    }
    v
}

#[derive(Serialize)]
pub struct FileInfo {
    pub name: String,
    pub path: String,
    pub dir: String,
    pub ext: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: f64,
    pub ctime: f64,
    pub kind: Kind,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub readonly: bool,
}

#[tauri::command(async)]
pub fn file_info(path: String) -> Result<FileInfo, String> {
    if let Some((arc, inner)) = crate::archive::split(&path) {
        return virtual_info(&path, arc, inner);
    }
    let p = PathBuf::from(&path);
    let md = fs::metadata(&p).map_err(err)?;
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let is_dir = md.is_dir();
    let ext = if is_dir { String::new() } else { kinds::ext_of_name(&name) };
    let mut kind = if is_dir { Kind::Folder } else { kinds::classify(&name, &ext) };
    if !is_dir {
        kind = kinds::refine(&p, &ext, kind);
    }
    if kind == Kind::Unknown && md.len() < 64 * 1024 * 1024 && kinds::sniff_text(&p) {
        kind = Kind::Text;
    }
    let (width, height) = if kind == Kind::Image {
        image::ImageReader::open(&p)
            .ok()
            .and_then(|r| r.with_guessed_format().ok())
            .and_then(|r| r.into_dimensions().ok())
            .map(|(w, h)| (Some(w), Some(h)))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };
    Ok(FileInfo {
        dir: p.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        name,
        path,
        ext,
        is_dir,
        size: md.len(),
        mtime: ms(md.modified()),
        ctime: ms(md.created()),
        kind,
        width,
        height,
        readonly: md.permissions().readonly(),
    })
}

/// 헥사 뷰용 원본 바이트 (최대 1MB씩)
#[tauri::command(async)]
pub fn read_bytes(path: String, offset: u64, len: u64) -> Result<tauri::ipc::Response, String> {
    let mut f = File::open(&path).map_err(err)?;
    f.seek(SeekFrom::Start(offset)).map_err(err)?;
    let mut buf = Vec::with_capacity(len.min(1 << 20) as usize);
    f.take(len.min(1 << 20)).read_to_end(&mut buf).map_err(err)?;
    Ok(tauri::ipc::Response::new(buf))
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let p = path.replace('/', "\\").replace('"', "");
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{p}\""))
            .spawn()
            .map_err(err)?;
    }
    #[cfg(not(windows))]
    {
        let dir = Path::new(&path).parent().unwrap_or(Path::new("/"));
        std::process::Command::new("xdg-open").arg(dir).spawn().map_err(err)?;
    }
    Ok(())
}

/// 시스템 기본 앱으로 열기
#[tauri::command]
pub fn open_default(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(crate::l!("파일이 없습니다", "The file doesn't exist"));
    }
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg(&path).spawn().map_err(err)?;
    #[cfg(not(windows))]
    std::process::Command::new("xdg-open").arg(&path).spawn().map_err(err)?;
    Ok(())
}

/// 문서 안의 웹 링크를 기본 브라우저로 연다 (http/https만 허용)
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(crate::l!("허용되지 않는 주소입니다", "That address isn't allowed"));
    }
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg(&url).spawn().map_err(err)?;
    #[cfg(not(windows))]
    std::process::Command::new("xdg-open").arg(&url).spawn().map_err(err)?;
    Ok(())
}

/// 휴지통으로 이동 (복원 가능)
#[tauri::command(async)]
pub fn move_to_trash(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{
            FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW,
            SHFileOperationW,
        };
        use windows::core::PCWSTR;
        let mut wide: Vec<u16> = path.replace('/', "\\").encode_utf16().collect();
        wide.extend([0, 0]); // 이중 널 종료
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
            ..Default::default()
        };
        let r = unsafe { SHFileOperationW(&mut op) };
        if r != 0 || op.fAnyOperationsAborted.as_bool() {
            return Err(crate::l!("휴지통으로 이동하지 못했습니다 (코드 {r})", "Couldn't move to the Recycle Bin (code {r})"));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(crate::l!("이 플랫폼에서는 아직 지원하지 않습니다", "Not supported on this platform yet"))
    }
}

/// 압축 안 항목의 파일 정보
fn virtual_info(path: &str, arc: &str, inner: &str) -> Result<FileInfo, String> {
    let (is_dir, size) = crate::archive::entry_size(path).ok_or_else(|| crate::l!("압축 안에 그 항목이 없습니다", "That item isn't in the archive"))?;
    let inner = inner.trim_matches(|c| c == '/' || c == '\\').replace('\\', "/");
    let (parent, name) = match inner.rsplit_once('/') {
        Some((p, n)) => (format!("{arc}{}{p}", crate::archive::SEP), n.to_string()),
        None if inner.is_empty() => {
            // 압축 파일 자체 = 폴더
            let p = PathBuf::from(arc);
            let dir = p.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            (dir, name)
        }
        None => (format!("{arc}{}", crate::archive::SEP), inner.clone()),
    };
    let ext = if is_dir { String::new() } else { kinds::ext_of_name(&name) };
    let kind = if is_dir { Kind::Folder } else { kinds::classify(&name, &ext) };
    let md = fs::metadata(arc).map_err(err)?;
    Ok(FileInfo {
        dir: parent,
        name,
        path: path.to_string(),
        ext,
        is_dir,
        size,
        mtime: ms(md.modified()),
        ctime: ms(md.created()),
        kind,
        width: None,
        height: None,
        readonly: true,
    })
}
