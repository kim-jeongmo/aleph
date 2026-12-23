//! 썸네일 생성과, 브라우저가 못 그리는 이미지의 전체 디코딩

use crate::kinds;
use image::{
    DynamicImage, ExtendedColorType, ImageEncoder, RgbImage, RgbaImage,
    buffer::ConvertBuffer,
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
    },
};
use std::{panic::AssertUnwindSafe, path::Path};

pub type Encoded = (Vec<u8>, &'static str);

fn open_image(path: &Path) -> Option<DynamicImage> {
    let ps = path.to_string_lossy();
    if ps.contains(crate::archive::SEP) {
        // 압축 안 이미지는 메모리에서 디코딩
        let bytes = crate::archive::read_any(&ps, 512 * 1024 * 1024).ok()?;
        return image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?.decode().ok();
    }
    image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()
}

fn is_virtual(path: &Path) -> bool {
    path.to_string_lossy().contains(crate::archive::SEP)
}

fn encode(img: &RgbaImage, quality: u8) -> Option<Encoded> {
    let mut out = Vec::new();
    if img.pixels().all(|p| p[3] == 255) {
        let rgb: RgbImage = img.convert();
        JpegEncoder::new_with_quality(&mut out, quality).encode_image(&rgb).ok()?;
        Some((out, "image/jpeg"))
    } else {
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Adaptive)
            .write_image(img.as_raw(), img.width(), img.height(), ExtendedColorType::Rgba8)
            .ok()?;
        Some((out, "image/png"))
    }
}

fn guard<T>(f: impl FnOnce() -> Option<T>) -> Option<T> {
    std::panic::catch_unwind(AssertUnwindSafe(f)).ok().flatten()
}

/// 목록용 썸네일. 셸 썸네일을 먼저 쓰고, 실패하면 직접 디코딩한다.
pub fn make_thumb(path: &Path, size: u32) -> Option<Encoded> {
    let ext = kinds::ext_of_path(path);
    let img = guard(|| {
        #[cfg(windows)]
        if !is_virtual(path) {
            if let Some(i) = crate::shell::thumbnail(path, size) {
                return Some(i);
            }
        }
        if kinds::rust_decodable(&ext) || is_virtual(path) {
            return Some(open_image(path)?.thumbnail(size, size).to_rgba8());
        }
        None
    })?;
    encode(&img, 85)
}

/// 뷰어용 전체 이미지 (TIFF, TGA, HEIC, RAW 등)
pub fn decode_full(path: &Path) -> Option<Encoded> {
    let ext = kinds::ext_of_path(path);
    let img = guard(|| {
        if !kinds::is_system_image(&ext) {
            if let Some(d) = open_image(path) {
                return Some(d.to_rgba8());
            }
        }
        // 시스템 코덱(HEIF 확장, RAW 코덱 등)이 설치돼 있으면 그것으로 렌더링
        #[cfg(windows)]
        if let Some(i) = crate::shell::thumbnail(path, 4096) {
            return Some(i);
        }
        None
    })?;
    encode(&img, 95)
}
