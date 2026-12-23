//! 텍스트, 코드, 마크다운.
//!
//! - 인코딩 자동 감지: BOM, UTF-8, 그 외 chardetng(한국어 힌트로 EUC-KR/CP949 우선)
//! - 구문 강조: syntect + two-face(bat의 구문 정의, TypeScript/TOML 등 포함)

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd, html};
use serde::Serialize;
use std::{
    fs::File,
    io::Read,
    path::Path,
    sync::OnceLock,
};
use syntect::{
    highlighting::ThemeSet,
    html::{ClassStyle, ClassedHTMLGenerator, css_for_theme_with_class_style},
    parsing::{SyntaxReference, SyntaxSet},
    util::LinesWithEndings,
};

const STYLE: ClassStyle = ClassStyle::SpacedPrefixed { prefix: "sy-" };
const MAX_TEXT: u64 = 32 * 1024 * 1024;
const MAX_HIGHLIGHT: usize = 2 * 1024 * 1024;
const MAX_LINE_FOR_HIGHLIGHT: usize = 4000;

static SYNTAX: OnceLock<SyntaxSet> = OnceLock::new();

fn syntaxes() -> &'static SyntaxSet {
    SYNTAX.get_or_init(two_face::syntax::extra_newlines)
}

pub struct Decoded {
    pub text: String,
    pub encoding: &'static str,
    pub truncated: bool,
    pub size: u64,
}

pub fn decode_bytes(buf: &[u8], truncated: bool) -> (String, &'static str) {
    if let Some((enc, bom)) = encoding_rs::Encoding::for_bom(buf) {
        let (cow, _) = enc.decode_without_bom_handling(&buf[bom..]);
        return (cow.into_owned(), enc.name());
    }
    match std::str::from_utf8(buf) {
        Ok(s) => return (s.to_owned(), "UTF-8"),
        // 잘린 파일의 끝에서 글자가 반쯤 잘린 경우
        Err(e) if truncated && e.error_len().is_none() => {
            return (String::from_utf8_lossy(&buf[..e.valid_up_to()]).into_owned(), "UTF-8");
        }
        Err(_) => {}
    }
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    det.feed(&buf[..buf.len().min(512 * 1024)], true);
    let enc = det.guess(Some(b"kr"), chardetng::Utf8Detection::Allow);
    let (cow, _) = enc.decode_without_bom_handling(buf);
    (cow.into_owned(), enc.name())
}

pub fn load_text(path: &Path, max: u64) -> std::io::Result<Decoded> {
    let ps = path.to_string_lossy();
    if ps.contains(crate::archive::SEP) {
        // 압축 안 파일
        let buf = crate::archive::read_any(&ps, u64::MAX).map_err(std::io::Error::other)?;
        let size = buf.len() as u64;
        let truncated = size > max;
        let slice = &buf[..(size.min(max) as usize)];
        let (text, encoding) = decode_bytes(slice, truncated);
        return Ok(Decoded { text, encoding, truncated, size });
    }
    let f = File::open(path)?;
    let size = f.metadata()?.len();
    let mut buf = Vec::with_capacity(size.min(max) as usize);
    f.take(max).read_to_end(&mut buf)?;
    let truncated = size > max;
    let (text, encoding) = decode_bytes(&buf, truncated);
    Ok(Decoded { text, encoding, truncated, size })
}

fn find_syntax<'a>(ss: &'a SyntaxSet, path: &Path, text: &str) -> &'a SyntaxReference {
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let ext = crate::kinds::ext_of_name(&name);
    let alias = match ext.as_str() {
        "jsonc" | "json5" | "ipynb" => "json",
        "mts" | "cts" => "ts",
        "svelte" | "vue" | "cshtml" | "razor" | "aspx" | "jsp" => "html",
        "xaml" | "csproj" | "vcxproj" | "props" | "targets" | "manifest" | "plist" | "xsd" | "xslt" => "xml",
        "psm1" | "psd1" => "ps1",
        "kts" => "kt",
        "mk" => "makefile",
        "gql" => "graphql",
        "vert" | "frag" => "glsl",
        _ => "",
    };
    ss.find_syntax_by_extension(&ext)
        .or_else(|| (!alias.is_empty()).then(|| ss.find_syntax_by_extension(alias)).flatten())
        .or_else(|| ss.find_syntax_by_extension(&name))
        .or_else(|| match name.as_str() {
            "dockerfile" => ss.find_syntax_by_name("Dockerfile"),
            "makefile" => ss.find_syntax_by_name("Makefile"),
            _ => None,
        })
        .or_else(|| ss.find_syntax_by_first_line(text.lines().next().unwrap_or("")))
        .unwrap_or_else(|| ss.find_syntax_plain_text())
}

fn highlight(ss: &SyntaxSet, syntax: &SyntaxReference, text: &str) -> Option<String> {
    let mut g = ClassedHTMLGenerator::new_with_class_style(syntax, ss, STYLE);
    for line in LinesWithEndings::from(text) {
        g.parse_html_for_line_which_includes_newline(line).ok()?;
    }
    Some(g.finalize())
}

fn escape_html(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '&' => o.push_str("&amp;"),
            '"' => o.push_str("&quot;"),
            _ => o.push(c),
        }
    }
    o
}

#[derive(Serialize)]
pub struct CodeDoc {
    /// 구문 강조된 HTML (None이면 text를 그대로 표시)
    pub html: Option<String>,
    pub text: Option<String>,
    pub lang: String,
    pub encoding: String,
    pub truncated: bool,
    pub size: u64,
    pub lines: usize,
}

#[tauri::command(async)]
pub fn load_code(path: String, plain: bool) -> Result<CodeDoc, String> {
    let p = Path::new(&path);
    let d = load_text(p, MAX_TEXT).map_err(|e| e.to_string())?;
    let lines = d.text.bytes().filter(|&b| b == b'\n').count() + 1;
    let ss = syntaxes();
    let syntax = find_syntax(ss, p, &d.text);
    let can_highlight = !plain
        && syntax.name != "Plain Text"
        && d.text.len() <= MAX_HIGHLIGHT
        && !d.text.lines().any(|l| l.len() > MAX_LINE_FOR_HIGHLIGHT);
    let html = if can_highlight { highlight(ss, syntax, &d.text) } else { None };
    let text = if html.is_none() { Some(d.text) } else { None };
    Ok(CodeDoc {
        html,
        text,
        lang: syntax.name.clone(),
        encoding: d.encoding.to_string(),
        truncated: d.truncated,
        size: d.size,
        lines,
    })
}

static CSS_DARK: OnceLock<String> = OnceLock::new();
static CSS_LIGHT: OnceLock<String> = OnceLock::new();

#[tauri::command(async)]
pub fn syntax_css(dark: bool) -> String {
    let make = |name: &str| {
        let ts = two_face::theme::extra();
        let theme = ts.get(if name == "dark" {
            two_face::theme::EmbeddedThemeName::OneHalfDark
        } else {
            two_face::theme::EmbeddedThemeName::OneHalfLight
        });
        css_for_theme_with_class_style(theme, STYLE).unwrap_or_else(|_| {
            let fallback = ThemeSet::load_defaults();
            css_for_theme_with_class_style(&fallback.themes["base16-ocean.dark"], STYLE).unwrap_or_default()
        })
    };
    if dark {
        CSS_DARK.get_or_init(|| make("dark")).clone()
    } else {
        CSS_LIGHT.get_or_init(|| make("light")).clone()
    }
}

#[derive(Serialize)]
pub struct MarkdownDoc {
    pub html: String,
    pub encoding: String,
    pub truncated: bool,
}

pub fn markdown_to_html(src: &str) -> String {
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_FOOTNOTES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_TASKLISTS);
    opts.insert(Options::ENABLE_HEADING_ATTRIBUTES);
    opts.insert(Options::ENABLE_GFM);

    let ss = syntaxes();
    let mut events = Vec::new();
    let mut code: Option<(String, String)> = None; // (언어, 내용)
    for ev in Parser::new_ext(src, opts) {
        match ev {
            Event::Start(Tag::CodeBlock(kind)) => {
                let lang = match kind {
                    CodeBlockKind::Fenced(l) => l.split([' ', ',', '{']).next().unwrap_or("").to_ascii_lowercase(),
                    CodeBlockKind::Indented => String::new(),
                };
                code = Some((lang, String::new()));
            }
            Event::End(TagEnd::CodeBlock) => {
                if let Some((lang, body)) = code.take() {
                    let syntax = (!lang.is_empty())
                        .then(|| ss.find_syntax_by_token(&lang))
                        .flatten();
                    let inner = syntax
                        .filter(|_| body.len() <= MAX_HIGHLIGHT)
                        .and_then(|s| highlight(ss, s, &body))
                        .unwrap_or_else(|| escape_html(&body));
                    let class = if lang.is_empty() { String::new() } else { format!(" class=\"lang-{}\"", escape_html(&lang)) };
                    events.push(Event::Html(format!("<pre class=\"md-code\"><code{class}>{inner}</code></pre>\n").into()));
                }
            }
            Event::Text(t) if code.is_some() => {
                if let Some((_, body)) = code.as_mut() {
                    body.push_str(&t);
                }
            }
            e => events.push(e),
        }
    }
    let mut raw = String::with_capacity(src.len() * 2);
    html::push_html(&mut raw, events.into_iter());

    // 문서 안의 스크립트/이벤트 핸들러 제거 (마크다운 내 HTML 허용하되 안전하게)
    ammonia::Builder::default()
        .add_tags(&["input", "details", "summary", "mark", "kbd", "sup", "sub", "span", "figure", "figcaption"])
        .add_tag_attributes("input", &["type", "checked", "disabled"])
        .add_tag_attributes("img", &["src", "alt", "title", "width", "height"])
        .add_tag_attributes("td", &["align", "style"])
        .add_tag_attributes("th", &["align", "style"])
        .add_generic_attributes(&["class", "id", "align", "title"])
        .add_url_schemes(&["data"])
        .link_rel(Some("noopener noreferrer"))
        .clean(&raw)
        .to_string()
}

#[tauri::command(async)]
pub fn render_markdown(path: String) -> Result<MarkdownDoc, String> {
    let d = load_text(Path::new(&path), MAX_TEXT).map_err(|e| e.to_string())?;
    Ok(MarkdownDoc { html: markdown_to_html(&d.text), encoding: d.encoding.to_string(), truncated: d.truncated })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_korean_legacy_encoding() {
        let (euc, _, _) = encoding_rs::EUC_KR.encode("안녕하세요. 한글 텍스트 인코딩 테스트입니다. 가나다라마바사");
        let (text, enc) = decode_bytes(&euc, false);
        assert_eq!(enc, "EUC-KR");
        assert!(text.contains("안녕하세요"));
    }

    #[test]
    fn utf8_passthrough() {
        let (t, e) = decode_bytes("hello 世界".as_bytes(), false);
        assert_eq!((t.as_str(), e), ("hello 世界", "UTF-8"));
    }

    #[test]
    fn markdown_is_sanitized_and_highlighted() {
        let html = markdown_to_html("# 제목\n\n<script>alert(1)</script>\n\n- [x] 완료\n\n```rust\nfn main() {}\n```\n");
        assert!(html.contains("<h1>제목</h1>"));
        assert!(!html.contains("<script"));
        assert!(html.contains("checkbox"));
        assert!(html.contains("sy-"));
    }

    #[test]
    fn finds_typescript() {
        let ss = syntaxes();
        let s = find_syntax(ss, Path::new("a.ts"), "");
        assert_eq!(s.name, "TypeScript");
    }
}

/// 글 파일 저장. 처음 열었던 인코딩(EUC-KR 등)과 BOM을 그대로 지킨다.
/// 임시 파일에 쓴 뒤 바꿔치기해서, 저장 도중 문제가 생겨도 원본이 깨지지 않는다.
#[tauri::command(async)]
pub fn save_text(path: String, text: String, encoding: String) -> Result<(), String> {
    if path.contains(crate::archive::SEP) {
        return Err("압축 파일 안의 파일은 저장할 수 없습니다".into());
    }
    let p = Path::new(&path);
    // 원래 파일의 BOM
    let mut head = [0u8; 3];
    let had_bom = File::open(p).and_then(|mut f| f.read(&mut head)).map(|n| n >= 3 && head == [0xEF, 0xBB, 0xBF]).unwrap_or(false);
    let enc = encoding_rs::Encoding::for_label(encoding.as_bytes()).unwrap_or(encoding_rs::UTF_8);
    let bytes: Vec<u8> = if enc == encoding_rs::UTF_16LE || enc == encoding_rs::UTF_16BE {
        let le = enc == encoding_rs::UTF_16LE;
        let mut v = if le { vec![0xFF, 0xFE] } else { vec![0xFE, 0xFF] };
        for u in text.encode_utf16() {
            v.extend(if le { u.to_le_bytes() } else { u.to_be_bytes() });
        }
        v
    } else if enc == encoding_rs::UTF_8 {
        let mut v = if had_bom { vec![0xEF, 0xBB, 0xBF] } else { Vec::new() };
        v.extend_from_slice(text.as_bytes());
        v
    } else {
        let (out, _, unmappable) = enc.encode(&text);
        if unmappable {
            return Err(format!("{} 인코딩으로 쓸 수 없는 글자가 있습니다. '새 이름으로 저장'으로 UTF-8 파일을 만들어 주세요", enc.name()));
        }
        out.into_owned()
    };
    let tmp = p.with_extension(format!("{}.aleph-tmp", crate::kinds::ext_of_path(p)));
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, p).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod save_tests {
    use super::*;

    #[test]
    fn keeps_euc_kr() {
        let p = std::env::temp_dir().join("aleph_save_test.txt");
        let (bytes, _, _) = encoding_rs::EUC_KR.encode("옛날 파일");
        std::fs::write(&p, &bytes).unwrap();
        let d = load_text(&p, 1 << 20).unwrap();
        assert_eq!(d.encoding, "EUC-KR");
        save_text(p.to_string_lossy().into(), "고친 글\r\n".into(), d.encoding.into()).unwrap();
        let again = std::fs::read(&p).unwrap();
        assert_eq!(encoding_rs::EUC_KR.decode(&again).0, "고친 글\r\n");
        let _ = std::fs::remove_file(&p);
    }
}
