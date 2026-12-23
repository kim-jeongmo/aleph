//! 사진의 EXIF 정보 (카메라, 촬영 설정, GPS 등)

use exif::{In, Reader, Tag, Value};
use serde::Serialize;
use std::{fs::File, io::BufReader};

#[derive(Serialize)]
pub struct ExifField {
    pub tag: String,
    pub value: String,
}

#[derive(Serialize, Default)]
pub struct ExifData {
    pub fields: Vec<ExifField>,
    /// (위도, 경도)
    pub gps: Option<(f64, f64)>,
}

fn dms(exif: &exif::Exif, tag: Tag, ref_tag: Tag) -> Option<f64> {
    let f = exif.get_field(tag, In::PRIMARY)?;
    let Value::Rational(ref v) = f.value else { return None };
    if v.len() < 3 {
        return None;
    }
    let deg = v[0].to_f64() + v[1].to_f64() / 60.0 + v[2].to_f64() / 3600.0;
    let r = exif.get_field(ref_tag, In::PRIMARY)?.display_value().to_string();
    Some(if r.contains('S') || r.contains('W') { -deg } else { deg })
}

#[tauri::command(async)]
pub fn read_exif(path: String) -> Result<ExifData, String> {
    let parsed = if path.contains(crate::archive::SEP) {
        let bytes = crate::archive::read_any(&path, 256 * 1024 * 1024)?;
        Reader::new().read_from_container(&mut std::io::Cursor::new(bytes))
    } else {
        let file = File::open(&path).map_err(|e| e.to_string())?;
        Reader::new().read_from_container(&mut BufReader::new(file))
    };
    let Ok(exif) = parsed else {
        return Ok(ExifData::default());
    };
    let mut fields = Vec::new();
    for f in exif.fields() {
        if f.ifd_num != In::PRIMARY || matches!(f.tag, Tag::MakerNote | Tag::JPEGInterchangeFormat | Tag::JPEGInterchangeFormatLength) {
            continue;
        }
        let mut value = f.display_value().with_unit(&exif).to_string();
        if value.len() > 200 {
            value.truncate(value.char_indices().take_while(|(i, _)| *i < 200).last().map(|(i, _)| i).unwrap_or(0));
            value.push('…');
        }
        let value = value.trim_matches('"').trim().to_string();
        if value.is_empty() {
            continue;
        }
        fields.push(ExifField { tag: f.tag.to_string(), value });
    }
    let gps = match (
        dms(&exif, Tag::GPSLatitude, Tag::GPSLatitudeRef),
        dms(&exif, Tag::GPSLongitude, Tag::GPSLongitudeRef),
    ) {
        (Some(a), Some(b)) if a != 0.0 || b != 0.0 => Some((a, b)),
        _ => None,
    };
    Ok(ExifData { fields, gps })
}
