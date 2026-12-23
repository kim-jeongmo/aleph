//! 압축 파일을 폴더처럼 열기 (ZIP·CBZ·7Z·TAR·TGZ).
//!
//! 압축 안의 항목은 `압축파일경로|안쪽/경로` 형태의 가상 경로로 다룬다.
//! `|`는 Windows 파일 이름에 쓸 수 없는 글자라 실제 경로와 헷갈리지 않는다.

use crate::fsops::Entry;
use crate::kinds::{self, Kind};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

pub const SEP: char = '|';
/// 한 항목을 메모리로 풀 때의 상한
const MAX_ENTRY: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Zip,
    SevenZ,
    Tar,
    TarGz,
}

/// 확장자로 압축 형식 판별 (폴더처럼 열 수 있는 것만)
pub fn format_of(path: &str) -> Option<Format> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        return Some(Format::TarGz);
    }
    match kinds::ext_of_path(Path::new(path)).as_str() {
        "zip" | "cbz" | "jar" | "apk" => Some(Format::Zip),
        "7z" | "cb7" => Some(Format::SevenZ),
        "tar" => Some(Format::Tar),
        _ => None,
    }
}

/// `archive|inner` → (archive, inner)
pub fn split(path: &str) -> Option<(&str, &str)> {
    path.split_once(SEP)
}

#[derive(Clone, Debug)]
pub struct Item {
    /// '/' 구분, 앞뒤 '/' 없음
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    index: usize,
}

fn norm(name: &str) -> String {
    name.replace('\\', "/").trim_matches('/').to_string()
}

/// ZIP 안의 이름: UTF-8이 아니면 한국어 Windows에서 만든 CP949로 본다
fn decode_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::EUC_KR.decode(raw).0.into_owned(),
    }
}

fn read_items(path: &str, fmt: Format) -> Result<Vec<Item>, String> {
    let mut out = Vec::new();
    match fmt {
        Format::Zip => {
            let f = File::open(path).map_err(|e| e.to_string())?;
            let mut z = zip::ZipArchive::new(BufReader::new(f)).map_err(|e| e.to_string())?;
            for i in 0..z.len() {
                let Ok(e) = z.by_index_raw(i) else { continue };
                out.push(Item { path: norm(&decode_name(e.name_raw())), is_dir: e.is_dir(), size: e.size(), index: i });
            }
        }
        Format::SevenZ => {
            let a = sevenz_rust2::Archive::open(path).map_err(|e| e.to_string())?;
            for (i, e) in a.files.iter().enumerate() {
                out.push(Item { path: norm(&e.name), is_dir: e.is_directory, size: e.size, index: i });
            }
        }
        Format::Tar | Format::TarGz => {
            let f = File::open(path).map_err(|e| e.to_string())?;
            let r: Box<dyn Read> = if fmt == Format::TarGz { Box::new(flate2::read::GzDecoder::new(f)) } else { Box::new(f) };
            let mut t = tar::Archive::new(r);
            for (i, e) in t.entries().map_err(|e| e.to_string())?.enumerate() {
                let Ok(e) = e else { continue };
                let p = e.path().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
                let is_dir = e.header().entry_type().is_dir();
                out.push(Item { path: norm(&p), is_dir, size: e.size(), index: i });
            }
        }
    }
    out.retain(|i| !i.path.is_empty());
    Ok(out)
}

type Key = (String, u128);
fn cache() -> &'static Mutex<HashMap<Key, Arc<Vec<Item>>>> {
    static C: OnceLock<Mutex<HashMap<Key, Arc<Vec<Item>>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn mtime_ms(path: &str) -> u128 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 압축 안 전체 목록 (최근 것 몇 개는 기억해 둔다)
pub fn items(path: &str) -> Result<Arc<Vec<Item>>, String> {
    let fmt = format_of(path).ok_or_else(|| crate::l!("지원하지 않는 압축 형식입니다", "This archive type isn't supported"))?;
    let key = (path.to_lowercase(), mtime_ms(path));
    if let Some(v) = cache().lock().ok().and_then(|c| c.get(&key).cloned()) {
        return Ok(v);
    }
    let v = Arc::new(read_items(path, fmt)?);
    if let Ok(mut c) = cache().lock() {
        if c.len() > 16 {
            c.clear();
        }
        c.insert(key, v.clone());
    }
    Ok(v)
}

/// 압축 안 한 항목의 내용
pub fn read_entry(path: &str, inner: &str) -> Result<Vec<u8>, String> {
    let fmt = format_of(path).ok_or_else(|| crate::l!("지원하지 않는 압축 형식입니다", "This archive type isn't supported"))?;
    let inner = norm(inner);
    let list = items(path)?;
    let item = list.iter().find(|i| i.path == inner && !i.is_dir).ok_or_else(|| crate::l!("압축 안에 그 파일이 없습니다", "That file isn't in the archive"))?;
    if item.size > MAX_ENTRY {
        return Err(crate::l!("파일이 너무 큽니다", "The file is too large"));
    }
    match fmt {
        Format::Zip => {
            let f = File::open(path).map_err(|e| e.to_string())?;
            let mut z = zip::ZipArchive::new(BufReader::new(f)).map_err(|e| e.to_string())?;
            let mut e = z.by_index(item.index).map_err(|e| e.to_string())?;
            let mut buf = Vec::with_capacity(item.size as usize);
            e.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            Ok(buf)
        }
        Format::SevenZ => {
            let mut r = sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty()).map_err(|e| e.to_string())?;
            let name = r.archive().files[item.index].name.clone();
            r.read_file(&name).map_err(|e| e.to_string())
        }
        Format::Tar | Format::TarGz => {
            let f = File::open(path).map_err(|e| e.to_string())?;
            let rd: Box<dyn Read> = if fmt == Format::TarGz { Box::new(flate2::read::GzDecoder::new(f)) } else { Box::new(f) };
            let mut t = tar::Archive::new(rd);
            for (i, e) in t.entries().map_err(|e| e.to_string())?.enumerate() {
                let mut e = e.map_err(|e| e.to_string())?;
                if i == item.index {
                    let mut buf = Vec::with_capacity(item.size as usize);
                    e.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    return Ok(buf);
                }
            }
            Err(crate::l!("압축 안에 그 파일이 없습니다", "That file isn't in the archive"))
        }
    }
}

/// 가상 경로(`archive|inner`)의 바로 아래 항목들 — 폴더는 이름에서 만들어 낸다
pub fn list_dir(vpath: &str) -> Result<Vec<Entry>, String> {
    let (arc, inner) = split(vpath).unwrap_or((vpath, ""));
    let dir = norm(inner);
    let list = items(arc)?;
    let mtime = mtime_ms(arc) as f64;
    let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
    let mut folders: HashMap<String, ()> = HashMap::new();
    let mut out = Vec::new();
    for it in list.iter() {
        let Some(rest) = it.path.strip_prefix(&prefix) else { continue };
        if rest.is_empty() {
            continue;
        }
        match rest.split_once('/') {
            Some((first, _)) => {
                folders.insert(first.to_string(), ());
            }
            None if it.is_dir => {
                folders.insert(rest.to_string(), ());
            }
            None => {
                let ext = kinds::ext_of_name(rest);
                out.push(Entry {
                    name: rest.to_string(),
                    path: format!("{arc}{SEP}{prefix}{rest}"),
                    is_dir: false,
                    size: it.size,
                    mtime,
                    kind: kinds::classify(rest, &ext),
                    ext,
                });
            }
        }
    }
    for name in folders.into_keys() {
        out.push(Entry {
            path: format!("{arc}{SEP}{prefix}{name}"),
            name,
            is_dir: true,
            size: 0,
            mtime,
            kind: Kind::Folder,
            ext: String::new(),
        });
    }
    Ok(out)
}

/// 가상 경로의 크기 (파일 정보용)
pub fn entry_size(vpath: &str) -> Option<(bool, u64)> {
    let (arc, inner) = split(vpath)?;
    let inner = norm(inner);
    if inner.is_empty() {
        return Some((true, 0));
    }
    let list = items(arc).ok()?;
    if let Some(i) = list.iter().find(|i| i.path == inner) {
        return Some((i.is_dir, i.size));
    }
    let pre = format!("{inner}/");
    list.iter().any(|i| i.path.starts_with(&pre)).then_some((true, 0))
}

/// 실제 파일이든 압축 안 파일이든 내용을 읽는다
pub fn read_any(path: &str, max: u64) -> Result<Vec<u8>, String> {
    if let Some((arc, inner)) = split(path) {
        let v = read_entry(arc, inner)?;
        if v.len() as u64 > max {
            return Err(crate::l!("파일이 너무 큽니다", "The file is too large"));
        }
        Ok(v)
    } else {
        let f = File::open(path).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        f.take(max).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn zip_as_folder() {
        let p = std::env::temp_dir().join("aleph_arc_test.zip");
        {
            let f = File::create(&p).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            w.start_file("만화/001.txt", o).unwrap();
            w.write_all(b"hello").unwrap();
            w.start_file("readme.md", o).unwrap();
            w.write_all(b"# hi").unwrap();
            w.finish().unwrap();
        }
        let ps = p.to_string_lossy().to_string();
        let root = list_dir(&format!("{ps}|")).unwrap();
        assert!(root.iter().any(|e| e.is_dir && e.name == "만화"));
        assert!(root.iter().any(|e| !e.is_dir && e.name == "readme.md"));
        let sub = list_dir(&format!("{ps}|만화")).unwrap();
        assert_eq!(sub.len(), 1);
        assert_eq!(read_any(&sub[0].path, 1 << 20).unwrap(), b"hello");
        let _ = std::fs::remove_file(&p);
    }
}
