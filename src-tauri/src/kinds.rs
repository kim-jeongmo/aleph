//! 파일 형식 판별. 프런트엔드가 어떤 뷰어를 쓸지 결정하는 기준이 된다.

use serde::Serialize;
use std::{fs::File, io::Read, path::Path};

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Folder,
    Image,
    Video,
    Audio,
    Pdf,
    Html,
    Markdown,
    Text,
    Code,
    Font,
    Archive,
    Office,
    /// 3D 모델
    Model,
    Unknown,
}

/// WebView가 직접 그릴 수 있는 이미지
pub const WEB_IMAGE: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "pjpeg", "pjp", "png", "apng", "gif", "webp", "bmp", "dib", "ico",
    "cur", "svg", "avif",
];
/// Rust(image 크레이트)로 디코딩해서 보여주는 이미지
pub const DECODE_IMAGE: &[&str] = &[
    "tif", "tiff", "tga", "dds", "hdr", "exr", "pnm", "pbm", "pgm", "ppm", "pam", "qoi", "ff",
];
/// Windows 코덱(WIC/셸)에 맡기는 이미지 — HEIC, RAW 등
pub const SYSTEM_IMAGE: &[&str] = &[
    "heic", "heif", "hif", "jxl", "jxr", "wdp", "hdp", "psd", "cr2", "cr3", "crw", "nef", "nrw",
    "arw", "srf", "sr2", "dng", "orf", "rw2", "raf", "pef", "srw", "x3f", "3fr", "erf", "kdc",
    "mrw", "raw", "rwl", "iiq",
];
pub const VIDEO: &[&str] = &[
    "mp4", "m4v", "webm", "mov", "ogv", "mkv", "avi", "wmv", "flv", "3gp", "3g2", "mpg", "mpeg",
    "m2ts", "mts",
];
pub const AUDIO: &[&str] = &[
    "mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac", "weba", "wma", "aif", "aiff",
];
pub const HTML: &[&str] = &["html", "htm", "xhtml", "shtml"];
pub const MARKDOWN: &[&str] = &["md", "markdown", "mdown", "mkd", "mkdn", "mdx"];
pub const TEXT: &[&str] = &[
    "txt", "log", "text", "nfo", "diz", "csv", "tsv", "srt", "vtt", "smi", "ass", "ssa", "lrc",
    "env", "gitignore", "gitattributes", "editorconfig", "npmrc", "license",
];
pub const CODE: &[&str] = &[
    "rs", "toml", "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json", "jsonc", "json5",
    "xml", "xaml", "xsd", "xsl", "xslt", "yaml", "yml", "ini", "cfg", "conf", "properties", "py",
    "pyw", "pyi", "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "hxx", "inl", "cs", "java", "kt",
    "kts", "go", "rb", "php", "sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "psm1", "psd1",
    "sql", "css", "scss", "sass", "less", "vue", "svelte", "lua", "r", "swift", "dart", "gradle",
    "groovy", "scala", "pl", "pm", "hs", "ml", "clj", "ex", "exs", "erl", "elm", "zig", "nim",
    "vb", "vbs", "fs", "fsx", "asm", "s", "cmake", "proto", "graphql", "gql", "tex", "bib", "diff",
    "patch", "reg", "inf", "sln", "csproj", "vcxproj", "props", "targets", "plist", "lock",
    "dockerfile", "makefile", "mk", "nix", "tf", "hcl", "glsl", "hlsl", "wgsl", "vert", "frag",
    "cshtml", "razor", "jsp", "asp", "aspx", "ipynb", "manifest", "rc", "def",
];
pub const FONT: &[&str] = &["ttf", "otf", "woff", "woff2", "ttc"];
/// 3D 모델 (three.js로 보여준다)
pub const MODEL: &[&str] = &["glb", "gltf", "obj", "stl", "ply", "fbx", "3mf", "dae"];
const ARCHIVE: &[&str] = &[
    "zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "cab", "iso", "lzh",
    "alz", "egg", "cbz", "cbr", "cb7", "jar", "apk",
];
const OFFICE: &[&str] = &[
    "doc", "docx", "dot", "dotx", "xls", "xlsx", "xlsm", "ppt", "pptx", "pps", "ppsx", "odt", "ods",
    "odp", "rtf", "hwp", "hwpx", "hwt", "cell", "show", "epub",
];

/// 확장자 없는 유명 파일 이름
const NAMED_CODE: &[&str] = &["dockerfile", "makefile", "cmakelists.txt", "gemfile", "rakefile", "vagrantfile", "jenkinsfile"];
const NAMED_TEXT: &[&str] = &["license", "readme", "changelog", "authors", "copying", "notice"];

pub fn ext_of_name(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => name[i + 1..].to_ascii_lowercase(),
        Some(0) => name[1..].to_ascii_lowercase(), // ".gitignore" 같은 점 파일
        _ => String::new(),
    }
}

pub fn ext_of_path(p: &Path) -> String {
    p.file_name()
        .map(|n| ext_of_name(&n.to_string_lossy()))
        .unwrap_or_default()
}

fn has(list: &[&str], ext: &str) -> bool {
    list.contains(&ext)
}

pub fn classify(name: &str, ext: &str) -> Kind {
    let e = ext;
    if has(WEB_IMAGE, e) || has(DECODE_IMAGE, e) || has(SYSTEM_IMAGE, e) {
        Kind::Image
    } else if has(VIDEO, e) {
        Kind::Video
    } else if has(AUDIO, e) {
        Kind::Audio
    } else if e == "pdf" {
        Kind::Pdf
    } else if has(HTML, e) {
        Kind::Html
    } else if has(MARKDOWN, e) {
        Kind::Markdown
    } else if has(CODE, e) {
        Kind::Code
    } else if has(TEXT, e) {
        Kind::Text
    } else if has(FONT, e) {
        Kind::Font
    } else if has(MODEL, e) {
        Kind::Model
    } else if has(ARCHIVE, e) {
        Kind::Archive
    } else if has(OFFICE, e) {
        Kind::Office
    } else {
        let lower = name.to_ascii_lowercase();
        if NAMED_CODE.contains(&lower.as_str()) {
            Kind::Code
        } else if e.is_empty() && NAMED_TEXT.contains(&lower.as_str()) {
            Kind::Text
        } else {
            Kind::Unknown
        }
    }
}

/// .ts/.mts는 TypeScript 코드일 수도, 방송용 동영상(MPEG-TS)일 수도 있다. 내용을 보고 고른다.
pub fn refine(path: &Path, ext: &str, kind: Kind) -> Kind {
    // .obj는 3D(Wavefront, 글자)일 수도, C/C++ 빌드 결과물(바이너리)일 수도 있다
    if ext == "obj" {
        return if sniff_text(path) { Kind::Model } else { Kind::Unknown };
    }
    if ext != "ts" && ext != "mts" {
        return kind;
    }
    if is_mpeg_ts(path) { Kind::Video } else { Kind::Code }
}

fn is_mpeg_ts(p: &Path) -> bool {
    let Ok(mut f) = File::open(p) else { return false };
    let mut b = [0u8; 400];
    let Ok(n) = f.read(&mut b) else { return false };
    // 188바이트 패킷(TS) 또는 192바이트 패킷(M2TS/AVCHD)마다 0x47 동기 바이트
    (n > 376 && b[0] == 0x47 && b[188] == 0x47 && b[376] == 0x47)
        || (n > 388 && b[4] == 0x47 && b[196] == 0x47 && b[388] == 0x47)
}

/// image 크레이트로 디코딩 가능한 형식인가 (썸네일 대체 경로용)
pub fn rust_decodable(ext: &str) -> bool {
    matches!(
        ext,
        "jpg" | "jpeg" | "jpe" | "jfif" | "png" | "apng" | "gif" | "webp" | "bmp" | "dib" | "ico"
    ) || has(DECODE_IMAGE, ext)
}

pub fn is_system_image(ext: &str) -> bool {
    has(SYSTEM_IMAGE, ext)
}

/// 확장자를 모르는 파일이 사실 텍스트인지 앞부분을 보고 판단
pub fn sniff_text(p: &Path) -> bool {
    let Ok(mut f) = File::open(p) else { return false };
    let mut buf = [0u8; 8192];
    let Ok(n) = f.read(&mut buf) else { return false };
    if n == 0 {
        return true;
    }
    let b = &buf[..n];
    // UTF-16 BOM
    if b.starts_with(&[0xFF, 0xFE]) || b.starts_with(&[0xFE, 0xFF]) {
        return true;
    }
    if b.contains(&0) {
        return false;
    }
    let ctrl = b
        .iter()
        .filter(|&&c| c < 0x20 && !matches!(c, b'\n' | b'\r' | b'\t' | 0x0C | 0x1B))
        .count();
    ctrl * 100 / n < 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_unknown_text() {
        let dir = std::env::temp_dir().join(format!("aleph-sniff-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let txt = dir.join("go.mod");
        std::fs::write(&txt, "module example.com/x\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.0.0 // 한글 주석\n)\n").unwrap();
        let bin = dir.join("data.bin");
        std::fs::write(&bin, [0x4Du8, 0x5A, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]).unwrap();
        assert_eq!(classify("go.mod", &ext_of_name("go.mod")), Kind::Unknown);
        assert!(sniff_text(&txt));
        assert!(!sniff_text(&bin));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies() {
        assert_eq!(classify("a.JPG", &ext_of_name("a.JPG")), Kind::Image);
        assert_eq!(classify("clip.mp4", "mp4"), Kind::Video);
        assert_eq!(classify("README.md", "md"), Kind::Markdown);
        assert_eq!(classify("Dockerfile", ""), Kind::Code);
        assert_eq!(classify(".gitignore", &ext_of_name(".gitignore")), Kind::Text);
        assert_eq!(classify("문서.hwp", "hwp"), Kind::Office);
        assert_eq!(classify("x.bin", "bin"), Kind::Unknown);
        let dir = std::env::temp_dir();
        let ts = dir.join("aleph_test_video.ts");
        let mut buf = vec![0u8; 188 * 3];
        for i in 0..3 { buf[i * 188] = 0x47; }
        std::fs::write(&ts, &buf).unwrap();
        assert_eq!(refine(&ts, "ts", Kind::Code), Kind::Video);
        std::fs::write(&ts, b"export const a = 1;\n").unwrap();
        assert_eq!(refine(&ts, "ts", Kind::Code), Kind::Code);
        let _ = std::fs::remove_file(&ts);
    }
}
