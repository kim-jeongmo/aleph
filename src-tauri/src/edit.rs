//! 가벼운 사진 편집: 회전·뒤집기·크기 변경·형식 변환 후 저장.
//!
//! 덮어쓸 때는 원본을 휴지통으로 먼저 옮기므로 언제든 되돌릴 수 있다.

use image::{DynamicImage, ImageDecoder, ImageEncoder, imageops::FilterType};
use serde::Deserialize;
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub struct EditOptions {
    /// 0, 90, 180, 270 (시계 방향)
    rotate: i32,
    #[serde(default)]
    flip_h: bool,
    #[serde(default)]
    flip_v: bool,
    /// 새 크기 (없으면 그대로)
    width: Option<u32>,
    height: Option<u32>,
    /// 한꺼번에 편집: 긴 쪽을 이 크기로 (작은 사진은 키우지 않음)
    #[serde(default)]
    max_edge: Option<u32>,
    /// 한꺼번에 편집: 비율(%)
    #[serde(default)]
    scale: Option<f32>,
    /// 같은 이름의 파일이 있으면 덮어쓰지 않고 " (2)"처럼 번호를 붙인다
    #[serde(default)]
    unique: bool,
    /// keep | jpg | png | webp | bmp
    format: String,
    #[serde(default = "default_quality")]
    quality: u8,
}

fn default_quality() -> u8 {
    92
}

fn load(path: &Path) -> Result<DynamicImage, String> {
    let reader = image::ImageReader::open(path).map_err(|e| e.to_string())?.with_guessed_format().map_err(|e| e.to_string())?;
    let mut dec = reader.into_decoder().map_err(|_| crate::l!("이 형식은 편집할 수 없습니다", "This format can't be edited"))?;
    // 휴대폰 사진의 EXIF 방향을 먼저 반영해야 보이는 그대로 저장된다
    let orient = dec.orientation().ok();
    let mut img = DynamicImage::from_decoder(dec).map_err(|e| e.to_string())?;
    if let Some(o) = orient {
        img.apply_orientation(o);
    }
    Ok(img)
}

fn out_format(src: &Path, fmt: &str) -> Result<&'static str, String> {
    let ext = crate::kinds::ext_of_path(src);
    // '원래 형식'인데 그 형식으로는 쓸 수 없으면(TGA·TIFF·HEIC 등) 손실 없는 PNG로
    let keep_ok = matches!(ext.as_str(), "jpg" | "jpeg" | "jpe" | "jfif" | "png" | "webp" | "bmp");
    let f = if fmt == "keep" { if keep_ok { ext.as_str() } else { "png" } } else { fmt };
    Ok(match f {
        "jpg" | "jpeg" | "jpe" | "jfif" => "jpg",
        "png" => "png",
        "webp" => "webp",
        "bmp" => "bmp",
        _ => return Err(crate::l!("이 형식으로는 저장할 수 없습니다. JPG·PNG·WebP·BMP 중에서 고르세요", "Can't save in this format. Choose JPG, PNG, WebP or BMP")),
    })
}

fn encode(img: &DynamicImage, fmt: &str, quality: u8, dest: &Path) -> Result<(), String> {
    let f = File::create(dest).map_err(|e| e.to_string())?;
    let mut w = BufWriter::new(f);
    let r = match fmt {
        "jpg" => {
            // JPG는 투명을 못 담는다: 투명한 부분은 흰 바탕으로
            let rgba = img.to_rgba8();
            let rgb = image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
                let p = rgba.get_pixel(x, y).0;
                let a = p[3] as u32;
                let mix = |c: u8| ((c as u32 * a + 255 * (255 - a)) / 255) as u8;
                image::Rgb([mix(p[0]), mix(p[1]), mix(p[2])])
            });
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut w, quality.clamp(10, 100))
                .write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        }
        "png" => {
            let rgba = img.to_rgba8();
            image::codecs::png::PngEncoder::new(&mut w).write_image(rgba.as_raw(), rgba.width(), rgba.height(), image::ExtendedColorType::Rgba8)
        }
        "webp" => {
            let rgba = img.to_rgba8();
            image::codecs::webp::WebPEncoder::new_lossless(&mut w).write_image(rgba.as_raw(), rgba.width(), rgba.height(), image::ExtendedColorType::Rgba8)
        }
        "bmp" => {
            let rgb = img.to_rgb8();
            image::codecs::bmp::BmpEncoder::new(&mut w).write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        }
        _ => unreachable!(),
    };
    r.map_err(|e| e.to_string())
}

/// 편집해서 저장한다. dest가 원본과 같으면 원본은 휴지통으로 간다. 저장한 경로를 돌려준다.
#[tauri::command(async)]
pub fn image_save(path: String, dest: String, opts: EditOptions) -> Result<String, String> {
    if path.contains(crate::archive::SEP) {
        return Err(crate::l!("압축 파일 안의 사진은 편집할 수 없습니다", "Photos inside archives can't be edited"));
    }
    let src = PathBuf::from(&path);
    let fmt = out_format(&src, &opts.format)?;
    let mut img = load(&src)?;
    img = match opts.rotate.rem_euclid(360) {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    if opts.flip_h {
        img = img.fliph();
    }
    if opts.flip_v {
        img = img.flipv();
    }
    if let Some(edge) = opts.max_edge.filter(|e| *e > 0) {
        let long = img.width().max(img.height());
        if long > edge {
            let k = edge as f64 / long as f64;
            let (w, h) = (((img.width() as f64 * k).round() as u32).max(1), ((img.height() as f64 * k).round() as u32).max(1));
            img = img.resize_exact(w, h, FilterType::Lanczos3);
        }
    } else if let Some(s) = opts.scale.filter(|s| *s > 0.0 && (*s - 100.0).abs() > f32::EPSILON) {
        let (w, h) = (((img.width() as f32 * s / 100.0).round() as u32).max(1), ((img.height() as f32 * s / 100.0).round() as u32).max(1));
        if w > 30000 || h > 30000 {
            return Err(crate::l!("너무 큰 크기입니다", "That size is too large"));
        }
        img = img.resize_exact(w, h, FilterType::Lanczos3);
    } else if let (Some(w), Some(h)) = (opts.width, opts.height) {
        if w > 0 && h > 0 && (w, h) != (img.width(), img.height()) {
            if w > 30000 || h > 30000 {
                return Err(crate::l!("너무 큰 크기입니다", "That size is too large"));
            }
            img = img.resize_exact(w, h, FilterType::Lanczos3);
        }
    }

    // 확장자를 형식에 맞춘다 (예: 사진.png → 사진.jpg)
    let mut dest = PathBuf::from(&dest);
    let want_ext = crate::kinds::ext_of_path(&dest);
    let same_family = matches!((want_ext.as_str(), fmt), ("jpeg" | "jpe" | "jfif", "jpg")) || want_ext == fmt;
    if !same_family {
        dest.set_extension(fmt);
    }
    if opts.unique && dest.exists() {
        let stem = dest.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let parent = dest.parent().map(Path::to_path_buf).unwrap_or_default();
        let mut n = 2;
        while dest.exists() {
            dest = parent.join(format!("{stem} ({n}).{fmt}"));
            n += 1;
        }
    }
    let tmp = dest.with_extension(format!("{fmt}.aleph-tmp"));
    encode(&img, fmt, opts.quality, &tmp).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    if dest.exists() {
        // 덮어쓰기: 원래 파일은 휴지통으로 (되돌릴 수 있게)
        if let Err(e) = crate::fsops::move_to_trash(dest.to_string_lossy().into_owned()) {
            let _ = std::fs::remove_file(&tmp);
            return Err(crate::l!("원본을 휴지통으로 옮기지 못했습니다: {e}", "Couldn't move the original to the Recycle Bin: {e}"));
        }
    }
    std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotate_and_convert() {
        let dir = std::env::temp_dir().join("aleph_edit_test");
        let _ = std::fs::create_dir_all(&dir);
        let src = dir.join("a.png");
        image::RgbaImage::from_pixel(40, 20, image::Rgba([10, 20, 30, 255])).save(&src).unwrap();
        let out = image_save(
            src.to_string_lossy().into(),
            dir.join("b.png").to_string_lossy().into(),
            EditOptions { rotate: 90, flip_h: false, flip_v: false, width: None, height: None, max_edge: None, scale: None, unique: false, format: "jpg".into(), quality: 90 },
        )
        .unwrap();
        assert!(out.ends_with("b.jpg"));
        let img = image::open(&out).unwrap();
        assert_eq!((img.width(), img.height()), (20, 40));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
