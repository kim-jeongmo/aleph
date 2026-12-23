//! 문서 보기: Word(DOCX) · Excel(XLSX/XLS/ODS) · PowerPoint(PPTX) · EPUB · 한글(HWPX/HWP).
//!
//! 원본 모양을 똑같이 재현하는 것이 아니라, 내용(글·표·그림)을 깔끔하게 읽을 수 있게 HTML로 바꾼다.
//! 만든 HTML은 모두 직접 이스케이프하고, EPUB처럼 남이 만든 HTML은 ammonia로 걸러 낸다.

use crate::archive;
use quick_xml::events::Event;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Cursor, Read};

const MAX_FILE: u64 = 512 * 1024 * 1024;
const MAX_IMAGE: usize = 20 * 1024 * 1024;
const MAX_ROWS: usize = 3000;
const MAX_COLS: usize = 120;

#[derive(Serialize, Default)]
pub struct DocSheet {
    name: String,
    html: String,
}

#[derive(Serialize, Default)]
pub struct DocHtml {
    /// docx | sheet | slides | epub | hwp
    kind: String,
    html: String,
    sheets: Vec<DocSheet>,
    /// 일부만 보여주거나 제한이 있을 때 안내
    note: Option<String>,
}

// ───────────── 공통 도구 ─────────────

fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            _ => o.push(c),
        }
    }
    o
}

fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut o = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        o.push(T[(n >> 18) as usize & 63] as char);
        o.push(T[(n >> 12) as usize & 63] as char);
        o.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        o.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    o
}

fn data_url(name: &str, bytes: &[u8]) -> Option<String> {
    if bytes.len() > MAX_IMAGE {
        return None;
    }
    let mime = match crate::kinds::ext_of_name(name).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None, // EMF/WMF 등은 브라우저가 못 그린다
    };
    Some(format!("data:{mime};base64,{}", b64(bytes)))
}

/// 문서 파일 안(ZIP)의 파일들
struct Zip {
    z: zip::ZipArchive<Cursor<Vec<u8>>>,
}

impl Zip {
    fn open(bytes: Vec<u8>) -> Result<Self, String> {
        Ok(Self { z: zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| crate::l!("문서를 열 수 없습니다: {e}", "Can't open the document: {e}"))? })
    }
    fn read(&mut self, name: &str) -> Option<Vec<u8>> {
        let name = name.trim_start_matches('/');
        let mut f = self.z.by_name(name).ok()?;
        let mut v = Vec::new();
        f.read_to_end(&mut v).ok()?;
        Some(v)
    }
    fn names(&self) -> Vec<String> {
        self.z.file_names().filter_map(|n| n.ok().map(|n| n.into_owned())).collect()
    }
}

/// 단순화한 XML 사건: 이름은 접두사를 뗀 이름(local name)
#[derive(Debug)]
enum X {
    Start(String, Vec<(String, String)>),
    End(String),
    Text(String),
}

fn xml(bytes: &[u8]) -> Vec<X> {
    let mut r = quick_xml::Reader::from_reader(bytes);
    r.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let attrs = |e: &quick_xml::events::BytesStart| -> Vec<(String, String)> {
        e.attributes()
            .flatten()
            .map(|a| {
                let k = String::from_utf8_lossy(a.key.local_name().as_ref()).into_owned();
                let v = a.unescape_value().map(|v| v.into_owned()).unwrap_or_default();
                (k, v)
            })
            .collect()
    };
    loop {
        match r.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => out.push(X::Start(String::from_utf8_lossy(e.local_name().as_ref()).into_owned(), attrs(&e))),
            Ok(Event::Empty(e)) => {
                let n = String::from_utf8_lossy(e.local_name().as_ref()).into_owned();
                out.push(X::Start(n.clone(), attrs(&e)));
                out.push(X::End(n));
            }
            Ok(Event::End(e)) => out.push(X::End(String::from_utf8_lossy(e.local_name().as_ref()).into_owned())),
            Ok(Event::Text(e)) => {
                if let Ok(t) = e.decode() {
                    out.push(X::Text(t.into_owned()));
                }
            }
            Ok(Event::CData(e)) => out.push(X::Text(String::from_utf8_lossy(&e.into_inner()).into_owned())),
            Ok(Event::GeneralRef(e)) => {
                let s = match e.resolve_char_ref() {
                    Ok(Some(c)) => c.to_string(),
                    _ => match e.decode().as_deref() {
                        Ok("amp") => "&".into(),
                        Ok("lt") => "<".into(),
                        Ok("gt") => ">".into(),
                        Ok("quot") => "\"".into(),
                        Ok("apos") => "'".into(),
                        _ => String::new(),
                    },
                };
                out.push(X::Text(s));
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn attr<'a>(a: &'a [(String, String)], k: &str) -> Option<&'a str> {
    a.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

/// 관계 파일(.rels): Id → 대상 경로(문서 기준으로 푼 경로)
fn rels(zip: &mut Zip, rels_path: &str, base_dir: &str) -> HashMap<String, String> {
    let mut m = HashMap::new();
    let Some(b) = zip.read(rels_path) else { return m };
    for ev in xml(&b) {
        if let X::Start(n, a) = ev {
            if n == "Relationship" {
                if let (Some(id), Some(t)) = (attr(&a, "Id"), attr(&a, "Target")) {
                    m.insert(id.to_string(), join(base_dir, t));
                }
            }
        }
    }
    m
}

/// "word" + "media/a.png" → "word/media/a.png", "../media/x" 처리
fn join(base: &str, rel: &str) -> String {
    if let Some(abs) = rel.strip_prefix('/') {
        return abs.to_string();
    }
    let mut parts: Vec<&str> = base.split('/').filter(|s| !s.is_empty()).collect();
    for seg in rel.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn img_tag(zip: &mut Zip, path: &str) -> String {
    match zip.read(path).and_then(|b| data_url(path, &b)) {
        Some(u) => format!(r#"<img src="{u}" alt="">"#),
        None => String::new(),
    }
}

// ───────────── Word (DOCX) ─────────────

fn docx(bytes: Vec<u8>) -> Result<DocHtml, String> {
    let mut zip = Zip::open(bytes)?;
    let body = zip.read("word/document.xml").ok_or_else(|| crate::l!("Word 문서 본문이 없습니다", "The Word document has no body"))?;
    let rel = rels(&mut zip, "word/_rels/document.xml.rels", "word");
    let mut html = String::new();
    let mut para = String::new();
    let mut ptag = "p";
    let mut list = false;
    let (mut b, mut i, mut u, mut s) = (false, false, false, false);
    let mut in_text = false;
    let mut depth_tbl = 0;
    for ev in xml(&body) {
        match ev {
            X::Start(n, a) => match n.as_str() {
                "p" => {
                    para.clear();
                    ptag = "p";
                    list = false;
                }
                "pStyle" => {
                    let v = attr(&a, "val").unwrap_or("").to_ascii_lowercase();
                    ptag = if v == "title" {
                        "h1"
                    } else if let Some(d) = v.strip_prefix("heading").and_then(|d| d.parse::<u8>().ok()) {
                        ["h1", "h2", "h3", "h4", "h5", "h6"][(d.clamp(1, 6) - 1) as usize]
                    } else {
                        "p"
                    };
                }
                "numPr" => list = true,
                "r" => (b, i, u, s) = (false, false, false, false),
                "b" => b = attr(&a, "val").map(|v| v != "0" && v != "false").unwrap_or(true),
                "i" => i = attr(&a, "val").map(|v| v != "0" && v != "false").unwrap_or(true),
                "u" => u = attr(&a, "val").map(|v| v != "none").unwrap_or(true),
                "strike" => s = true,
                "t" => in_text = true,
                "tab" => para.push('\t'),
                "br" | "cr" => para.push_str("<br>"),
                "blip" => {
                    if let Some(t) = attr(&a, "embed").and_then(|id| rel.get(id)).cloned() {
                        para.push_str(&img_tag(&mut zip, &t));
                    }
                }
                "tbl" => {
                    depth_tbl += 1;
                    html.push_str("<table>");
                }
                "tr" => html.push_str("<tr>"),
                "tc" => html.push_str("<td>"),
                _ => {}
            },
            X::Text(t) if in_text => {
                let mut x = esc(&t);
                if b {
                    x = format!("<b>{x}</b>");
                }
                if i {
                    x = format!("<i>{x}</i>");
                }
                if u {
                    x = format!("<u>{x}</u>");
                }
                if s {
                    x = format!("<s>{x}</s>");
                }
                para.push_str(&x);
            }
            X::End(n) => match n.as_str() {
                "t" => in_text = false,
                "p" => {
                    if list {
                        html.push_str(&format!("<p class=\"li\">• {para}</p>"));
                    } else if para.is_empty() {
                        html.push_str("<p class=\"empty\"></p>");
                    } else {
                        html.push_str(&format!("<{ptag}>{para}</{ptag}>"));
                    }
                    para.clear();
                }
                "tc" => html.push_str("</td>"),
                "tr" => html.push_str("</tr>"),
                "tbl" => {
                    depth_tbl -= 1;
                    html.push_str("</table>");
                }
                _ => {}
            },
            _ => {}
        }
    }
    let _ = depth_tbl;
    Ok(DocHtml { kind: "docx".into(), html, ..Default::default() })
}

// ───────────── Excel (XLSX/XLSM/XLS/ODS) ─────────────

fn col_name(mut c: usize) -> String {
    let mut s = String::new();
    loop {
        s.insert(0, (b'A' + (c % 26) as u8) as char);
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    s
}

/// 엑셀 날짜 일련번호(1899-12-30 기준 일수) → "YYYY-MM-DD[ HH:MM]"
fn excel_date(v: f64) -> String {
    let days = v.floor() as i64 - 25569; // 1970-01-01까지의 일수
    let secs = ((v - v.floor()) * 86400.0).round() as i64;
    // 그레고리력 일수 → 연월일 (Howard Hinnant 알고리즘)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    if secs == 0 {
        format!("{y:04}-{m:02}-{d:02}")
    } else {
        format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", secs / 3600, secs / 60 % 60)
    }
}

fn sheets(bytes: Vec<u8>) -> Result<DocHtml, String> {
    use calamine::{Data, Reader, open_workbook_auto_from_rs};
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|e| crate::l!("표 문서를 열 수 없습니다: {e}", "Can't open the spreadsheet: {e}"))?;
    let mut out = DocHtml { kind: "sheet".into(), ..Default::default() };
    let mut cut = false;
    for name in wb.sheet_names().to_owned() {
        let Ok(range) = wb.worksheet_range(&name) else { continue };
        let (h, w) = range.get_size();
        let (sr, sc) = range.start().map(|(r, c)| (r as usize, c as usize)).unwrap_or((0, 0));
        let rows = h.min(MAX_ROWS);
        let cols = w.min(MAX_COLS);
        cut |= h > MAX_ROWS || w > MAX_COLS;
        let mut t = String::from("<table class=\"sheet\"><thead><tr><th class=\"corner\"></th>");
        for c in 0..cols {
            t.push_str(&format!("<th>{}</th>", col_name(sc + c)));
        }
        t.push_str("</tr></thead><tbody>");
        for (ri, row) in range.rows().take(rows).enumerate() {
            t.push_str(&format!("<tr><th>{}</th>", sr + ri + 1));
            for cell in row.iter().take(cols) {
                let (txt, num) = match cell {
                    Data::Empty => (String::new(), false),
                    Data::String(s) => (s.clone(), false),
                    Data::Float(f) => (if f.fract() == 0.0 && f.abs() < 1e15 { format!("{}", *f as i64) } else { format!("{f}") }, true),
                    Data::Int(i) => (i.to_string(), true),
                    Data::Bool(b) => (if *b { "TRUE".into() } else { "FALSE".into() }, false),
                    Data::DateTime(d) => (excel_date(d.as_f64()), true),
                    Data::DateTimeIso(s) | Data::DurationIso(s) => (s.clone(), true),
                    Data::Error(e) => (format!("{e:?}"), false),
                };
                t.push_str(if num { "<td class=\"n\">" } else { "<td>" });
                t.push_str(&esc(&txt));
                t.push_str("</td>");
            }
            t.push_str("</tr>");
        }
        t.push_str("</tbody></table>");
        out.sheets.push(DocSheet { name, html: t });
    }
    if cut {
        out.note = Some(crate::l!("큰 시트는 앞부분({MAX_ROWS}행 × {MAX_COLS}열)만 표시합니다", "Large sheets show only the first {MAX_ROWS} rows × {MAX_COLS} columns"));
    }
    Ok(out)
}

// ───────────── PowerPoint (PPTX) ─────────────

fn slide_no(name: &str) -> Option<u32> {
    name.strip_prefix("ppt/slides/slide")?.strip_suffix(".xml")?.parse().ok()
}

fn pptx(bytes: Vec<u8>) -> Result<DocHtml, String> {
    let mut zip = Zip::open(bytes)?;
    let mut slides: Vec<(u32, String)> = zip.names().into_iter().filter_map(|n| slide_no(&n).map(|k| (k, n))).collect();
    slides.sort();
    if slides.is_empty() {
        return Err(crate::l!("슬라이드가 없습니다", "There are no slides"));
    }
    let mut html = String::new();
    for (k, name) in slides {
        let Some(x) = zip.read(&name) else { continue };
        let rel = rels(&mut zip, &format!("ppt/slides/_rels/slide{k}.xml.rels"), "ppt/slides");
        let mut paras: Vec<String> = Vec::new();
        let mut imgs = String::new();
        let mut cur = String::new();
        let mut in_t = false;
        let mut in_p = false;
        for ev in xml(&x) {
            match ev {
                X::Start(n, a) => match n.as_str() {
                    "p" => {
                        in_p = true;
                        cur.clear();
                    }
                    "t" => in_t = true,
                    "br" => cur.push_str("<br>"),
                    "blip" => {
                        if let Some(t) = attr(&a, "embed").and_then(|id| rel.get(id)).cloned() {
                            imgs.push_str(&img_tag(&mut zip, &t));
                        }
                    }
                    _ => {}
                },
                X::Text(t) if in_t && in_p => cur.push_str(&esc(&t)),
                X::End(n) => match n.as_str() {
                    "t" => in_t = false,
                    "p" => {
                        in_p = false;
                        if !cur.trim().is_empty() {
                            paras.push(std::mem::take(&mut cur));
                        }
                    }
                    _ => {}
                },
                _ => {}
            }
        }
        html.push_str(&format!("<section class=\"slide\"><div class=\"slide-no\">{k}</div>"));
        let mut it = paras.into_iter();
        if let Some(title) = it.next() {
            html.push_str(&format!("<h2>{title}</h2>"));
        }
        let rest: Vec<String> = it.collect();
        if !rest.is_empty() {
            html.push_str("<ul>");
            for p in rest {
                html.push_str(&format!("<li>{p}</li>"));
            }
            html.push_str("</ul>");
        }
        if !imgs.is_empty() {
            html.push_str(&format!("<div class=\"slide-imgs\">{imgs}</div>"));
        }
        html.push_str("</section>");
    }
    Ok(DocHtml {
        kind: "slides".into(),
        html,
        note: Some(crate::l!("슬라이드의 글과 그림을 차례로 보여줍니다 (배치·애니메이션은 원본과 다를 수 있습니다)", "Shows each slide's text and pictures in order (layout and animation may differ from the original)")),
        ..Default::default()
    })
}

// ───────────── EPUB ─────────────

fn epub(bytes: Vec<u8>) -> Result<DocHtml, String> {
    let mut zip = Zip::open(bytes)?;
    let container = zip.read("META-INF/container.xml").ok_or_else(|| crate::l!("EPUB 구조가 올바르지 않습니다", "The EPUB structure is invalid"))?;
    let opf_path = xml(&container)
        .into_iter()
        .find_map(|e| match e {
            X::Start(n, a) if n == "rootfile" => attr(&a, "full-path").map(str::to_string),
            _ => None,
        })
        .ok_or_else(|| crate::l!("EPUB 목차 파일이 없습니다", "The EPUB package file is missing"))?;
    let opf_dir = opf_path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    let opf = zip.read(&opf_path).ok_or_else(|| crate::l!("EPUB 목차 파일이 없습니다", "The EPUB package file is missing"))?;
    let mut manifest: HashMap<String, String> = HashMap::new();
    let mut spine = Vec::new();
    for ev in xml(&opf) {
        if let X::Start(n, a) = ev {
            match n.as_str() {
                "item" => {
                    if let (Some(id), Some(h)) = (attr(&a, "id"), attr(&a, "href")) {
                        manifest.insert(id.to_string(), join(&opf_dir, &percent(h)));
                    }
                }
                "itemref" => {
                    if let Some(id) = attr(&a, "idref") {
                        spine.push(id.to_string());
                    }
                }
                _ => {}
            }
        }
    }
    let mut html = String::new();
    for id in spine {
        let Some(path) = manifest.get(&id).cloned() else { continue };
        let Some(b) = zip.read(&path) else { continue };
        let text = String::from_utf8_lossy(&b).into_owned();
        let body = body_of(&text);
        let dir = path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        let body = inline_images(&mut zip, body, &dir);
        html.push_str("<section class=\"chapter\">");
        html.push_str(&clean_html(&body));
        html.push_str("</section>");
    }
    Ok(DocHtml { kind: "epub".into(), html, ..Default::default() })
}

fn percent(s: &str) -> String {
    percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned()
}

fn body_of(x: &str) -> &str {
    let lower = x.to_ascii_lowercase();
    let start = lower.find("<body").and_then(|i| lower[i..].find('>').map(|j| i + j + 1)).unwrap_or(0);
    let end = lower.rfind("</body>").unwrap_or(x.len());
    if start <= end { &x[start..end] } else { x }
}

/// <img src="..">, <image xlink:href=".."> 를 data URL로
fn inline_images(zip: &mut Zip, body: &str, dir: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    loop {
        let next = ["src=\"", "href=\""].iter().filter_map(|k| rest.find(k).map(|i| (i, k.len()))).min();
        let Some((i, kl)) = next else {
            out.push_str(rest);
            break;
        };
        let vstart = i + kl;
        let Some(vlen) = rest[vstart..].find('"') else {
            out.push_str(rest);
            break;
        };
        let val = &rest[vstart..vstart + vlen];
        out.push_str(&rest[..vstart]);
        let is_img = matches!(crate::kinds::ext_of_name(val).as_str(), "png" | "jpg" | "jpeg" | "gif" | "svg" | "webp" | "bmp");
        match (is_img, zip_image(zip, dir, val)) {
            (true, Some(u)) => out.push_str(&u),
            _ => out.push_str(val),
        }
        rest = &rest[vstart + vlen..];
    }
    // SVG 안의 <image>는 HTML에서 <img>로
    out.replace("<image ", "<img ").replace("xlink:href=", "src=")
}

fn zip_image(zip: &mut Zip, dir: &str, rel: &str) -> Option<String> {
    let p = join(dir, &percent(rel));
    let b = zip.read(&p)?;
    data_url(&p, &b)
}

fn clean_html(h: &str) -> String {
    ammonia::Builder::default()
        .add_url_schemes(&["data"])
        .add_generic_attributes(&["class"])
        .link_rel(Some("noopener noreferrer"))
        .clean(h)
        .to_string()
}

// ───────────── 한글 HWPX (OWPML, ZIP+XML) ─────────────

fn hwpx(bytes: Vec<u8>) -> Result<DocHtml, String> {
    let mut zip = Zip::open(bytes)?;
    // 그림 ID → 파일 경로 (content.hpf 매니페스트)
    let mut bin: HashMap<String, String> = HashMap::new();
    if let Some(hpf) = zip.read("Contents/content.hpf") {
        for ev in xml(&hpf) {
            if let X::Start(n, a) = ev {
                if n == "item" {
                    if let (Some(id), Some(h)) = (attr(&a, "id"), attr(&a, "href")) {
                        bin.insert(id.to_string(), h.to_string());
                    }
                }
            }
        }
    }
    let mut sections: Vec<String> = zip
        .names()
        .into_iter()
        .filter(|n| n.starts_with("Contents/section") && n.ends_with(".xml"))
        .collect();
    sections.sort_by_key(|n| n.trim_start_matches("Contents/section").trim_end_matches(".xml").parse::<u32>().unwrap_or(0));
    if sections.is_empty() {
        return Err(crate::l!("한글 문서 본문이 없습니다", "The HWPX document has no body"));
    }
    let mut html = String::new();
    for s in sections {
        let Some(x) = zip.read(&s) else { continue };
        let mut para = String::new();
        let mut in_t = false;
        for ev in xml(&x) {
            match ev {
                X::Start(n, a) => match n.as_str() {
                    "p" => para.clear(),
                    "t" => in_t = true,
                    "lineBreak" => para.push_str("<br>"),
                    "tab" => para.push('\t'),
                    "tbl" => html.push_str("<table>"),
                    "tr" => html.push_str("<tr>"),
                    "tc" => html.push_str("<td>"),
                    "img" => {
                        if let Some(p) = attr(&a, "binaryItemIDRef").and_then(|id| bin.get(id)).cloned() {
                            para.push_str(&img_tag(&mut zip, &p));
                        }
                    }
                    _ => {}
                },
                X::Text(t) if in_t => para.push_str(&esc(&t)),
                X::End(n) => match n.as_str() {
                    "t" => in_t = false,
                    "p" => {
                        if para.is_empty() {
                            html.push_str("<p class=\"empty\"></p>");
                        } else {
                            html.push_str(&format!("<p>{para}</p>"));
                        }
                        para.clear();
                    }
                    "tc" => html.push_str("</td>"),
                    "tr" => html.push_str("</tr>"),
                    "tbl" => html.push_str("</table>"),
                    _ => {}
                },
                _ => {}
            }
        }
    }
    Ok(DocHtml { kind: "hwp".into(), html, ..Default::default() })
}

// ───────────── 한글 HWP 5.0 (복합 문서 + 레코드) ─────────────

const HWPTAG_PARA_HEADER: u32 = 66;
const HWPTAG_PARA_TEXT: u32 = 67;

/// PARA_TEXT의 UTF-16 글자들 → 문자열 (조절 문자는 건너뛴다)
fn hwp_text(data: &[u8]) -> String {
    let u: Vec<u16> = data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let mut s = String::new();
    let mut i = 0;
    while i < u.len() {
        let c = u[i];
        match c {
            // 한 글자짜리 조절 문자
            0 | 10 | 13 | 24..=31 => {
                if c == 10 {
                    s.push('\n');
                } else if c == 30 || c == 31 {
                    s.push(' ');
                }
                i += 1;
            }
            9 => {
                s.push('\t');
                i += 8;
            }
            // 인라인/확장 조절 문자: 8칸(16바이트)
            1..=8 | 11 | 12 | 14..=23 => i += 8,
            _ => {
                let end = (i..u.len()).find(|&k| u[k] < 32).unwrap_or(u.len());
                s.push_str(&String::from_utf16_lossy(&u[i..end]));
                i = end;
            }
        }
    }
    s
}

fn hwp(bytes: Vec<u8>) -> Result<DocHtml, String> {
    let mut cf = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|e| crate::l!("한글 문서를 열 수 없습니다: {e}", "Can't open the HWP document: {e}"))?;
    let mut header = Vec::new();
    cf.open_stream("/FileHeader").map_err(|_| crate::l!("한글 5.0 문서가 아닙니다", "Not an HWP 5.0 document"))?.read_to_end(&mut header).map_err(|e| e.to_string())?;
    if !header.starts_with(b"HWP Document File") {
        return Err(crate::l!("한글 5.0 문서가 아닙니다", "Not an HWP 5.0 document"));
    }
    let props = u32::from_le_bytes(header.get(36..40).and_then(|s| s.try_into().ok()).unwrap_or([0; 4]));
    let compressed = props & 1 != 0;
    let password = props & 2 != 0;
    let distribution = props & 4 != 0;

    // 암호·배포용 문서는 본문이 암호화되어 있어 미리보기 글만 보여준다
    if password || distribution {
        let mut prv = Vec::new();
        if let Ok(mut s) = cf.open_stream("/PrvText") {
            let _ = s.read_to_end(&mut prv);
        }
        let text = String::from_utf16_lossy(&prv.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>());
        let html = text.split(['\r', '\n']).map(|l| format!("<p>{}</p>", esc(l))).collect::<String>();
        return Ok(DocHtml {
            kind: "hwp".into(),
            html,
            note: Some(if password { crate::l!("암호가 걸린 문서라 미리보기 글만 표시합니다", "This document is password-protected, so only its preview text is shown") } else { crate::l!("배포용 문서라 미리보기 글만 표시합니다", "This is a distribution-only document, so only its preview text is shown") }.into()),
            ..Default::default()
        });
    }

    let mut html = String::new();
    for n in 0.. {
        let Ok(mut st) = cf.open_stream(format!("/BodyText/Section{n}")) else { break };
        let mut raw = Vec::new();
        st.read_to_end(&mut raw).map_err(|e| e.to_string())?;
        let data = if compressed {
            let mut d = Vec::new();
            flate2::read::DeflateDecoder::new(&raw[..]).read_to_end(&mut d).map_err(|e| crate::l!("본문 압축 해제 실패: {e}", "Couldn't decompress the body: {e}"))?;
            d
        } else {
            raw
        };
        let mut i = 0;
        let mut had_text = false;
        while i + 4 <= data.len() {
            let h = u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
            i += 4;
            let tag = h & 0x3FF;
            let mut size = (h >> 20) as usize;
            if size == 0xFFF {
                if i + 4 > data.len() {
                    break;
                }
                size = u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]) as usize;
                i += 4;
            }
            let end = (i + size).min(data.len());
            match tag {
                HWPTAG_PARA_HEADER => {
                    if !had_text {
                        // 글이 없는 문단 = 빈 줄
                    }
                    had_text = false;
                }
                HWPTAG_PARA_TEXT => {
                    let t = hwp_text(&data[i..end]);
                    let lines: Vec<String> = t.split('\n').map(|l| esc(l.trim_end())).collect();
                    html.push_str(&format!("<p>{}</p>", lines.join("<br>")));
                    had_text = true;
                }
                _ => {}
            }
            i = end;
        }
    }
    if html.is_empty() {
        return Err(crate::l!("본문 글을 찾지 못했습니다", "No body text was found"));
    }
    Ok(DocHtml {
        kind: "hwp".into(),
        html,
        note: Some(crate::l!("한글(HWP) 문서의 글을 보여줍니다 (표·그림 배치는 원본과 다를 수 있습니다)", "Shows the text of the HWP document (table and picture layout may differ from the original)")),
        ..Default::default()
    })
}

// ───────────── 명령 ─────────────

#[tauri::command(async)]
pub fn render_document(path: String) -> Result<DocHtml, String> {
    let ext = crate::kinds::ext_of_name(&path.rsplit(['\\', '/', archive::SEP]).next().unwrap_or(&path).to_string());
    let bytes = archive::read_any(&path, MAX_FILE)?;
    std::panic::catch_unwind(move || match ext.as_str() {
        "docx" | "dotx" | "docm" => docx(bytes),
        "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" => sheets(bytes),
        "pptx" | "ppsx" | "pptm" => pptx(bytes),
        "epub" => epub(bytes),
        "hwpx" => hwpx(bytes),
        "hwp" => hwp(bytes),
        _ => Err(crate::l!("아직 이 문서 형식은 볼 수 없습니다", "This document type can't be viewed yet")),
    })
    .unwrap_or_else(|_| Err(crate::l!("문서를 읽는 중 문제가 생겼습니다", "Something went wrong while reading the document")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64() {
        assert_eq!(b64(b"Man"), "TWFu");
        assert_eq!(b64(b"Ma"), "TWE=");
        assert_eq!(b64(b"M"), "TQ==");
    }

    #[test]
    fn joins() {
        assert_eq!(join("ppt/slides", "../media/a.png"), "ppt/media/a.png");
        assert_eq!(join("word", "media/i.png"), "word/media/i.png");
        assert_eq!(join("x", "/abs/y"), "abs/y");
        assert_eq!(col_name(0), "A");
        assert_eq!(col_name(27), "AB");
        assert_eq!(excel_date(45000.0), "2023-03-15");
        assert_eq!(excel_date(45000.5), "2023-03-15 12:00");
    }

    #[test]
    fn hwp_controls() {
        // "가" + 확장 조절 문자(8칸) + "나" + 문단 끝
        let mut u: Vec<u16> = vec![0xAC00];
        u.extend([11u16, 0, 0, 0, 0, 0, 0, 11]);
        u.push(0xB098);
        u.push(13);
        let bytes: Vec<u8> = u.iter().flat_map(|c| c.to_le_bytes()).collect();
        assert_eq!(hwp_text(&bytes), "가나");
    }

    #[test]
    fn docx_roundtrip() {
        use std::io::Write;
        let mut buf = Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let o = zip::write::SimpleFileOptions::default();
            w.start_file("word/document.xml", o).unwrap();
            w.write_all(r#"<w:document xmlns:w="x"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>제목 &amp; 소개</w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>굵게</w:t></w:r></w:p></w:body></w:document>"#.as_bytes()).unwrap();
            w.finish().unwrap();
        }
        let d = docx(buf.into_inner()).unwrap();
        assert!(d.html.contains("<h1>제목 &amp; 소개</h1>"), "{}", d.html);
        assert!(d.html.contains("<b>굵게</b>"));
    }
}
