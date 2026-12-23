//! 오디오 파형 분석 — 백그라운드에서 파일 앞부분부터 차례로 풀어, 조금씩 화면에 보낸다.
//!
//! - 재생은 바로 시작되고(분석과 무관), 파형은 분석된 앞부분부터 채워진다.
//! - MP3·AAC/M4A·FLAC·OGG·WAV는 symphonia(MPL-2.0, 수정 없이 사용)로 풀고,
//!   헤더 없는 PCM(.wav인데 RIFF가 없음)은 표본을 그대로 읽는다.
//! - 새 파일을 열면 이전 분석은 멈춘다.

use serde::Serialize;
use std::fs::File;
use std::io::{BufReader, Read};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// 지금 분석 중인 작업 번호 (새 요청이 오면 바뀌고, 이전 작업은 스스로 멈춘다)
static CURRENT: AtomicU64 = AtomicU64::new(0);
/// 한 구간 길이(초)를 정할 때 목표로 하는 전체 구간 수
const TARGET_BUCKETS: f64 = 600_000.0;
/// 길이를 모를 때의 구간 길이
const DEFAULT_DT: f64 = 0.01;
const EMIT_EVERY: Duration = Duration::from_millis(250);

#[derive(Serialize, Clone)]
struct PeakChunk {
    id: u64,
    /// 구간 하나의 길이(초)
    dt: f64,
    /// 전체 길이(초), 모르면 0
    total: f64,
    /// 이 묶음의 첫 구간 번호
    offset: usize,
    /// 구간별 최대 소리 크기 0..1
    data: Vec<f32>,
    done: bool,
}

/// 구간별 최댓값을 모아 일정 간격으로 화면에 보낸다
struct Sink {
    app: AppHandle,
    id: u64,
    dt: f64,
    total: f64,
    spb: f64,
    rate: f64,
    frame: u64,
    cur: f32,
    pending: Vec<f32>,
    offset: usize,
    last: Instant,
}

impl Sink {
    fn new(app: AppHandle, id: u64, rate: u32, total_frames: Option<u64>) -> Self {
        let rate = rate.max(1) as f64;
        let total = total_frames.map(|n| n as f64 / rate).unwrap_or(0.0);
        let dt = if total > 0.0 { (total / TARGET_BUCKETS).max(1.0 / rate) } else { DEFAULT_DT };
        Sink { app, id, dt, total, spb: dt * rate, rate, frame: 0, cur: 0.0, pending: Vec::with_capacity(8192), offset: 0, last: Instant::now() }
    }

    fn alive(&self) -> bool {
        CURRENT.load(Ordering::Relaxed) == self.id
    }

    /// 한 프레임(모든 채널 중 최대 절댓값)
    #[inline]
    fn push(&mut self, v: f32) {
        if v > self.cur {
            self.cur = v;
        }
        self.frame += 1;
        let bucket_end = ((self.offset + self.pending.len() + 1) as f64 * self.spb) as u64;
        if self.frame >= bucket_end {
            self.pending.push(self.cur);
            self.cur = 0.0;
        }
    }

    fn maybe_emit(&mut self) {
        if self.last.elapsed() >= EMIT_EVERY && !self.pending.is_empty() {
            self.emit(false);
        }
    }

    fn emit(&mut self, done: bool) {
        if done && self.cur > 0.0 {
            self.pending.push(self.cur);
            self.cur = 0.0;
        }
        let data = std::mem::take(&mut self.pending);
        let n = data.len();
        let total = if self.total > 0.0 { self.total } else if done { self.frame as f64 / self.rate } else { 0.0 };
        let _ = self.app.emit("audio-peaks", PeakChunk { id: self.id, dt: self.dt, total, offset: self.offset, data, done });
        self.offset += n;
        self.last = Instant::now();
    }
}

/// 헤더 없는 16비트 PCM
fn run_raw(path: &str, rate: u32, channels: u32, sink: &mut Sink) -> Result<(), String> {
    let f = File::open(path).map_err(|e| e.to_string())?;
    let mut r = BufReader::with_capacity(1 << 20, f);
    let ch = channels.max(1) as usize;
    let mut buf = vec![0u8; 1 << 20];
    let mut carry: Vec<u8> = Vec::new();
    let _ = rate;
    loop {
        if !sink.alive() {
            return Ok(());
        }
        let n = r.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        carry.extend_from_slice(&buf[..n]);
        let frame_bytes = 2 * ch;
        let whole = carry.len() / frame_bytes * frame_bytes;
        for fr in carry[..whole].chunks_exact(frame_bytes) {
            let mut m = 0f32;
            for c in fr.chunks_exact(2) {
                let v = (i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).abs();
                if v > m {
                    m = v;
                }
            }
            sink.push(m);
        }
        carry.drain(..whole);
        sink.maybe_emit();
    }
    sink.emit(true);
    Ok(())
}

/// symphonia로 풀 수 있는 형식
fn run_decoded(path: &str, app: AppHandle, id: u64) -> Result<(), String> {
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::{CODEC_TYPE_NULL, DecoderOptions};
    use symphonia::core::errors::Error;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let file = File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    let ext = crate::kinds::ext_of_path(std::path::Path::new(path));
    hint.with_extension(&ext);
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| e.to_string())?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or("no audio track")?
        .clone();
    let rate = track.codec_params.sample_rate.unwrap_or(44_100);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;
    let mut sink = Sink::new(app, id, rate, track.codec_params.n_frames);
    let mut sbuf: Option<SampleBuffer<f32>> = None;
    loop {
        if !sink.alive() {
            return Ok(());
        }
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(_)) | Err(Error::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track.id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(Error::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *decoded.spec();
        let cap = decoded.capacity() as u64;
        if sbuf.as_ref().map(|b| b.capacity() < cap as usize).unwrap_or(true) {
            sbuf = Some(SampleBuffer::<f32>::new(cap, spec));
        }
        let sb = sbuf.as_mut().unwrap();
        sb.copy_interleaved_ref(decoded);
        let ch = spec.channels.count().max(1);
        for fr in sb.samples().chunks_exact(ch) {
            let mut m = 0f32;
            for &v in fr {
                let a = v.abs();
                if a > m {
                    m = a;
                }
            }
            sink.push(m.min(1.0));
        }
        sink.maybe_emit();
    }
    sink.emit(true);
    Ok(())
}

/// 파형 분석을 백그라운드로 시작한다. 결과는 "audio-peaks" 이벤트로 조금씩 온다.
/// raw_rate가 있으면 헤더 없는 16비트 PCM으로 읽는다.
#[tauri::command]
pub fn audio_peaks(app: AppHandle, path: String, raw_rate: Option<u32>, raw_channels: Option<u32>) -> u64 {
    let id = CURRENT.fetch_add(1, Ordering::Relaxed) + 1;
    std::thread::Builder::new()
        .name("aleph-peaks".into())
        .spawn(move || {
            let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match raw_rate {
                Some(rate) => {
                    let mut sink = Sink::new(app.clone(), id, rate, raw_total_frames(&path, raw_channels.unwrap_or(1)));
                    run_raw(&path, rate, raw_channels.unwrap_or(1), &mut sink)
                }
                None => run_decoded(&path, app.clone(), id),
            }));
            if !matches!(r, Ok(Ok(()))) && CURRENT.load(Ordering::Relaxed) == id {
                let _ = app.emit("audio-peaks-error", id);
            }
        })
        .ok();
    id
}

fn raw_total_frames(path: &str, channels: u32) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len() / (2 * channels.max(1) as u64))
}

/// 분석을 멈춘다 (다른 파일로 넘어갈 때)
#[tauri::command]
pub fn audio_peaks_cancel() {
    CURRENT.fetch_add(1, Ordering::Relaxed);
}
