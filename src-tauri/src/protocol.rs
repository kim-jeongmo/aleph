//! `aleph://` 프로토콜 (Windows에서는 http://aleph.localhost/)
//!
//! - /f/<경로>     : 원본 파일 (Range 지원, 동영상 탐색 가능)
//! - /img/<경로>   : Rust/시스템 코덱으로 디코딩한 이미지
//! - /thumb/<경로>?s=크기 : 썸네일
//!
//! 경로는 세그먼트별로 퍼센트 인코딩된다. 그래서 HTML 문서 안의 상대 경로(이미지, CSS)가 그대로 동작한다.

use crate::{pool, thumb};
use percent_encoding::percent_decode_str;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use tauri::{
    UriSchemeResponder,
    http::{HeaderValue, Request, Response, StatusCode, header},
};

const MAX_CHUNK: u64 = 4 * 1024 * 1024;

fn decode_path(rest: &str) -> PathBuf {
    let s = percent_decode_str(rest).decode_utf8_lossy().into_owned();
    #[cfg(windows)]
    {
        PathBuf::from(s.replace('/', "\\"))
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(format!("/{s}"))
    }
}

fn qparam<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then_some(v)
    })
}

/// 앱 자신(메인 화면)에게만 CORS를 허용한다. 샌드박스된 HTML 문서(Origin: null)는
/// 다른 로컬 파일 내용을 읽을 수 없다. 즉 악성 HTML이 개인 파일을 빼돌리지 못한다.
fn allowed_origin(origin: Option<&str>) -> Option<&str> {
    let o = origin?;
    let ok = o == "http://tauri.localhost"
        || o == "https://tauri.localhost"
        || o == "tauri://localhost"
        || o.starts_with("http://localhost:");
    ok.then_some(o)
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(code).body(Vec::new()).unwrap()
}

fn image_response(r: Option<thumb::Encoded>, origin: Option<&str>) -> Response<Vec<u8>> {
    match r {
        Some((bytes, mime)) => {
            let mut b = Response::builder()
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, "max-age=31536000, immutable");
            if let Some(o) = allowed_origin(origin) {
                b = b.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o).header(header::VARY, "Origin");
            }
            b.body(bytes).unwrap()
        }
        None => status(StatusCode::NOT_FOUND),
    }
}

pub fn handle(req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let hdr = |n: header::HeaderName| req.headers().get(n).and_then(|v| v.to_str().ok()).map(str::to_string);
    let origin = hdr(header::ORIGIN);
    let range = hdr(header::RANGE);

    // fetch()로 Range를 보낼 때의 CORS 사전 확인
    if req.method() == tauri::http::Method::OPTIONS {
        let mut b = Response::builder().status(StatusCode::NO_CONTENT);
        if let Some(o) = allowed_origin(origin.as_deref()) {
            b = b
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o)
                .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD")
                .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
                .header(header::ACCESS_CONTROL_MAX_AGE, "86400")
                .header(header::VARY, "Origin");
        }
        responder.respond(b.body(Vec::new()).unwrap());
        return;
    }

    if let Some(rest) = path.strip_prefix("/thumb/") {
        let fp = decode_path(rest);
        let size = qparam(&query, "s").and_then(|v| v.parse().ok()).unwrap_or(256u32).clamp(32, 1024);
        pool::spawn(move || {
            responder.respond(image_response(thumb::make_thumb(&fp, size), origin.as_deref()));
        });
    } else if let Some(rest) = path.strip_prefix("/img/") {
        let fp = decode_path(rest);
        tauri::async_runtime::spawn_blocking(move || {
            responder.respond(image_response(thumb::decode_full(&fp), origin.as_deref()));
        });
    } else if let Some(rest) = path.strip_prefix("/pcm/") {
        let fp = decode_path(rest);
        let rate: u32 = qparam(&query, "rate").and_then(|v| v.parse().ok()).unwrap_or(16000).clamp(1000, 384_000);
        let ch: u16 = qparam(&query, "ch").and_then(|v| v.parse().ok()).unwrap_or(1).clamp(1, 8);
        tauri::async_runtime::spawn_blocking(move || {
            responder.respond(serve_pcm(&fp, rate, ch, range.as_deref(), origin.as_deref()));
        });
    } else if let Some(rest) = path.strip_prefix("/f/") {
        let fp = decode_path(rest);
        tauri::async_runtime::spawn_blocking(move || {
            responder.respond(serve_file(&fp, range.as_deref(), origin.as_deref()));
        });
    } else {
        responder.respond(status(StatusCode::NOT_FOUND));
    }
}

fn mime_for(p: &Path) -> String {
    let ext = crate::kinds::ext_of_path(p);
    let fixed = match ext.as_str() {
        "mkv" => Some("video/x-matroska"),
        "mov" => Some("video/quicktime"),
        "m4a" => Some("audio/mp4"),
        "opus" => Some("audio/ogg"),
        "flac" => Some("audio/flac"),
        "pdf" => Some("application/pdf"),
        "woff2" => Some("font/woff2"),
        "avif" => Some("image/avif"),
        _ => None,
    };
    match fixed {
        Some(m) => m.to_string(),
        None => mime_guess::from_path(p).first_or_octet_stream().essence_str().to_string(),
    }
}

/// "bytes=a-b" / "bytes=a-" / "bytes=-n" → 포함 범위 (start, end)
fn parse_range(r: &str, len: u64) -> Option<(u64, u64)> {
    let spec = r.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        let n = n.min(len);
        return Some((len - n, len - 1));
    }
    let start: u64 = a.parse().ok()?;
    if start >= len {
        return None;
    }
    let end = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()?.min(len - 1) };
    (end >= start).then_some((start, end))
}

fn serve_file(p: &Path, range: Option<&str>, origin: Option<&str>) -> Response<Vec<u8>> {
    let ps = p.to_string_lossy();
    if ps.contains(crate::archive::SEP) {
        return serve_virtual(p, &ps, range, origin);
    }
    let Ok(mut f) = File::open(p) else { return status(StatusCode::NOT_FOUND) };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mime = mime_for(p);
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("application/octet-stream")))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-cache");
    if let Some(o) = allowed_origin(origin) {
        b = b
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o)
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges")
            .header(header::VARY, "Origin");
    }

    if let Some(r) = range {
        let Some((start, end)) = parse_range(r, len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap();
        };
        let end = end.min(start + MAX_CHUNK - 1);
        let mut buf = vec![0u8; (end - start + 1) as usize];
        if f.seek(SeekFrom::Start(start)).is_err() || f.read_exact(&mut buf).is_err() {
            return status(StatusCode::INTERNAL_SERVER_ERROR);
        }
        return b
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
            .header(header::CONTENT_LENGTH, buf.len())
            .body(buf)
            .unwrap();
    }

    let mut buf = Vec::with_capacity(len as usize);
    if f.read_to_end(&mut buf).is_err() {
        return status(StatusCode::INTERNAL_SERVER_ERROR);
    }
    b.header(header::CONTENT_LENGTH, buf.len()).body(buf).unwrap()
}

/// 헤더 없는 16비트 PCM 파일 앞에 44바이트 WAV 헤더를 붙여 내보낸다.
/// 브라우저가 바로(전체를 읽지 않고) 재생·이동할 수 있도록 Range를 지원한다.
fn serve_pcm(p: &Path, rate: u32, ch: u16, range: Option<&str>, origin: Option<&str>) -> Response<Vec<u8>> {
    let Ok(mut f) = File::open(p) else { return status(StatusCode::NOT_FOUND) };
    let data_len = f.metadata().map(|m| m.len()).unwrap_or(0).min(u32::MAX as u64 - 44);
    let mut hdr = Vec::with_capacity(44);
    hdr.extend_from_slice(b"RIFF");
    hdr.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    hdr.extend_from_slice(b"WAVEfmt ");
    hdr.extend_from_slice(&16u32.to_le_bytes());
    hdr.extend_from_slice(&1u16.to_le_bytes());
    hdr.extend_from_slice(&ch.to_le_bytes());
    hdr.extend_from_slice(&rate.to_le_bytes());
    hdr.extend_from_slice(&(rate * ch as u32 * 2).to_le_bytes());
    hdr.extend_from_slice(&(ch * 2).to_le_bytes());
    hdr.extend_from_slice(&16u16.to_le_bytes());
    hdr.extend_from_slice(b"data");
    hdr.extend_from_slice(&(data_len as u32).to_le_bytes());
    let len = 44 + data_len;
    let (start, end) = match range.and_then(|r| parse_range(r, len)) {
        Some((s, e)) => (s, e.min(s + MAX_CHUNK - 1)),
        None if range.is_some() => {
            return Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{len}")).body(Vec::new()).unwrap();
        }
        None => (0, (MAX_CHUNK - 1).min(len - 1)),
    };
    let mut out = Vec::with_capacity((end - start + 1) as usize);
    if start < 44 {
        out.extend_from_slice(&hdr[start as usize..(end.min(43) + 1) as usize]);
    }
    if end >= 44 {
        let fs = start.max(44) - 44;
        let mut buf = vec![0u8; (end - 44 - fs + 1) as usize];
        if f.seek(SeekFrom::Start(fs)).is_err() || f.read_exact(&mut buf).is_err() {
            return status(StatusCode::INTERNAL_SERVER_ERROR);
        }
        out.extend_from_slice(&buf);
    }
    let mut b = Response::builder()
        .status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, "audio/wav")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
        .header(header::CONTENT_LENGTH, out.len());
    if let Some(o) = allowed_origin(origin) {
        b = b.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o).header(header::VARY, "Origin");
    }
    b.body(out).unwrap()
}

/// 압축 안 파일: 통째로 풀어서 (Range면 잘라서) 돌려준다
fn serve_virtual(p: &Path, ps: &str, range: Option<&str>, origin: Option<&str>) -> Response<Vec<u8>> {
    let Ok(data) = crate::archive::read_any(ps, u64::MAX) else { return status(StatusCode::NOT_FOUND) };
    let len = data.len() as u64;
    let mime = mime_for(p);
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("application/octet-stream")))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "max-age=3600");
    if let Some(o) = allowed_origin(origin) {
        b = b
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o)
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges")
            .header(header::VARY, "Origin");
    }
    if let Some(r) = range {
        let Some((start, end)) = parse_range(r, len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap();
        };
        let end = end.min(start + MAX_CHUNK - 1);
        let part = data[start as usize..=end as usize].to_vec();
        return b
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
            .header(header::CONTENT_LENGTH, part.len())
            .body(part)
            .unwrap();
    }
    b.header(header::CONTENT_LENGTH, data.len()).body(data).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=50-500", 100), Some((50, 99)));
    }

    #[test]
    fn origins() {
        assert!(allowed_origin(Some("http://tauri.localhost")).is_some());
        assert!(allowed_origin(Some("null")).is_none());
        assert!(allowed_origin(None).is_none());
    }
}
