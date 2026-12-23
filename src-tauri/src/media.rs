//! 동영상 보조 정보. MPEG-TS는 파일 안에 전체 길이가 없어서 앞뒤의 PTS로 계산한다.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const PROBE: u64 = 2 * 1024 * 1024;

/// 패킷 크기와 첫 동기 바이트 위치 (188: TS, 192: M2TS)
fn packet_layout(buf: &[u8]) -> Option<(usize, usize)> {
    for size in [188usize, 192] {
        let lead = if size == 192 { 4 } else { 0 };
        for start in 0..size.min(buf.len()) {
            let ok = (0..5).all(|k| buf.get(start + lead + k * size) == Some(&0x47));
            if ok {
                return Some((size, start + lead));
            }
        }
    }
    None
}

/// 버퍼 안의 동영상 PES PTS들 (90kHz)
fn video_pts(buf: &[u8]) -> Vec<u64> {
    let mut out = Vec::new();
    let Some((size, mut i)) = packet_layout(buf) else { return out };
    while i + 188 <= buf.len() {
        let p = &buf[i..i + 188];
        i += size;
        if p[0] != 0x47 || p[1] & 0x40 == 0 {
            continue; // 동기 바이트 아님 / 페이로드 시작 아님
        }
        let afc = (p[3] >> 4) & 3;
        let mut off = 4;
        if afc == 2 || afc == 0 {
            continue;
        }
        if afc == 3 {
            off += 1 + p[4] as usize;
        }
        if off + 14 > 188 {
            continue;
        }
        let pes = &p[off..];
        if pes[0] != 0 || pes[1] != 0 || pes[2] != 1 || !(0xE0..=0xEF).contains(&pes[3]) {
            continue;
        }
        if pes[7] >> 6 & 2 == 0 {
            continue; // PTS 없음
        }
        let b = &pes[9..14];
        let pts = (((b[0] as u64 >> 1) & 7) << 30)
            | ((b[1] as u64) << 22)
            | (((b[2] as u64) >> 1) << 15)
            | ((b[3] as u64) << 7)
            | ((b[4] as u64) >> 1);
        out.push(pts);
    }
    out
}

pub fn ts_duration(path: &str) -> Option<f64> {
    let mut f = File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let mut head = vec![0u8; PROBE.min(len) as usize];
    f.read_exact(&mut head).ok()?;
    let first = *video_pts(&head).iter().min()?;
    let tail_start = len.saturating_sub(PROBE);
    f.seek(SeekFrom::Start(tail_start)).ok()?;
    let mut tail = Vec::new();
    f.read_to_end(&mut tail).ok()?;
    let last = *video_pts(&tail).iter().max()?;
    // 33비트 PTS가 한 번 넘어간 경우
    let diff = if last >= first { last - first } else { last + (1u64 << 33) - first };
    let secs = diff as f64 / 90_000.0;
    (secs > 0.0 && secs < 60.0 * 60.0 * 48.0).then_some(secs)
}

#[tauri::command(async)]
pub fn media_duration(path: String) -> Option<f64> {
    ts_duration(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(pts: u64) -> Vec<u8> {
        let mut p = vec![0xFFu8; 188];
        p[0] = 0x47;
        p[1] = 0x40 | 0x01;
        p[2] = 0x00;
        p[3] = 0x10;
        let pes = [
            0, 0, 1, 0xE0, 0, 0, 0x80, 0x80, 5,
            (0x21 | ((pts >> 29) & 0x0E)) as u8,
            (pts >> 22) as u8,
            (((pts >> 14) & 0xFE) | 1) as u8,
            (pts >> 7) as u8,
            (((pts << 1) & 0xFE) | 1) as u8,
        ];
        p[4..4 + pes.len()].copy_from_slice(&pes);
        p
    }

    #[test]
    fn reads_pts() {
        let mut buf = Vec::new();
        for k in 0..10u64 {
            buf.extend(packet(90_000 + k * 3_000));
        }
        let pts = video_pts(&buf);
        assert_eq!(pts.first(), Some(&90_000));
        assert_eq!(pts.last(), Some(&(90_000 + 9 * 3_000)));
    }
}
