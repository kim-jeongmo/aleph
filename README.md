<p align="center">
  <img src="public/logo.png" width="112" alt="Aleph 로고">
</p>

<h1 align="center">Aleph</h1>

<p align="center">광고 없이 뭐든 바로 보는 Windows용 만능 뷰어</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="LICENSE">MPL-2.0</a>
</p>

---

사진, 동영상, 음악, PDF, 오피스·한글 문서, 마크다운, 코드, 글꼴, 3D 모델까지.
탐색기에서 더블클릭하면 하나의 프로그램으로 바로 열립니다.

이름은 보르헤스의 단편 「알레프」에서 따왔습니다. 그 안을 들여다보면 세상의 모든 것이 보이는 한 점입니다.

## 약속

- **광고 없음.** 앞으로도 넣지 않습니다.
- **사용 정보 수집 없음.** 어떤 데이터도 밖으로 보내지 않습니다.
- **인터넷 연결 필요 없음.** 모든 처리는 내 PC 안에서 이루어집니다.
- **무료.**

## 무엇을 볼 수 있나요

| 종류 | 형식 |
|---|---|
| 사진 | JPG, PNG, GIF, WebP, AVIF, SVG, BMP, ICO, TIFF, TGA, DDS, HDR, EXR, QOI, HEIC·JXL·PSD·카메라 RAW (Windows 코덱 사용) |
| 동영상 | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPG, TS·M2TS 외 |
| 음악 | MP3, FLAC, WAV, OGG, Opus, M4A, AAC, WMA, AIFF (파형 표시) |
| 문서 | PDF, Word(DOCX), Excel(XLSX·XLS·ODS), PowerPoint(PPTX), EPUB, 한글(HWPX, HWP 본문) |
| 표 | CSV·TSV 표 보기, 정렬, 셀·행·열 편집 |
| 웹·글 | HTML (소스 보기 전환), 마크다운, 텍스트 (EUC-KR 등 인코딩 자동 감지) |
| 코드 | Rust, Python, C·C++, JavaScript 등 여러 언어 구문 강조, 바로 편집·저장 |
| 글꼴 | TTF, OTF, WOFF, WOFF2, TTC 미리보기 |
| 3D 모델 | GLB, glTF, OBJ, STL, PLY, FBX, 3MF, DAE |
| 압축 파일 | ZIP, 7Z, TAR, CBZ를 풀지 않고 폴더처럼 열기 |

## 주요 기능

- **탐색기 같은 화면.** 폴더 트리와 썸네일 그리드로 둘러보다가 바로 열어 봅니다. 앞뒤 파일로 넘기기도 됩니다.
- **빠른 썸네일.** Windows 탐색기의 썸네일 캐시와 코덱을 그대로 씁니다.
- **사진 편집.** 회전, 뒤집기, 크기 조절, 형식 변환을 할 수 있습니다. 덮어쓰면 원본은 휴지통으로 갑니다.
- **사진 정보.** EXIF와 촬영 위치(GPS)를 보여 줍니다.
- **탐색기 연동.** 파일 연결과 오른쪽 클릭 메뉴('Aleph로 보기')를 지원합니다.
- **9개 언어.** 한국어, English, 日本語, 简体中文, 繁體中文, Español, Français, Deutsch, Tiếng Việt.

## 설치

[Releases](https://github.com/kim-jeongmo/aleph/releases)에서 `Aleph_x.y.z_x64-setup.exe`를 받아 실행하세요.

- 아직 개발 중인 미리보기 버전입니다. 정식 버전은 Microsoft Store로 배포할 예정입니다.
- 설치 파일에 디지털 서명이 없어서 **"Windows의 PC 보호"** 창이 뜹니다. **추가 정보 → 실행**을 누르면 설치됩니다.
- 설치 후 **설정 → 파일 연결**에서 Aleph로 열 형식을 고르세요. 이미 다른 프로그램이 기본 앱인 형식은 Windows 설정의 기본 앱 화면에서 Aleph를 골라 주어야 합니다.

## 빌드

필요한 것:
- Windows 10/11
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)의 **C++를 사용한 데스크톱 개발** (Rust 설치 프로그램이 없으면 설치를 권합니다)
- [Rust](https://rustup.rs) 1.90 이상
- [Node.js](https://nodejs.org) 20 이상
- WebView2 (Windows 11에는 기본 포함)

설치 뒤에는 명령창을 새로 열어야 `cargo`가 인식됩니다. 첫 빌드는 10~20분쯤 걸립니다.

```
npm install
npm run tauri dev        # 개발 모드로 실행
npm run tauri build      # 설치 파일 만들기 (src-tauri/target/release/bundle)
```

`libmpv-2.dll`이 실행 파일 옆에 있으면 동영상을 mpv(FFmpeg)로 재생하고, 없으면 내장 웹 플레이어로 재생합니다.

폴더 구조와 개발 메모는 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

## 만든 기술

[Rust](https://www.rust-lang.org) + [Tauri 2](https://tauri.app), 프레임워크 없는 TypeScript.
함께 쓰는 오픈 소스 목록과 라이선스는 앱의 **정보 → 오픈 소스 라이선스**와 [THIRD_PARTY_NOTICES.txt](src-tauri/THIRD_PARTY_NOTICES.txt)에 있습니다.

## 라이선스

[Mozilla Public License 2.0](LICENSE).
자유롭게 쓰고, 고치고, 다시 배포할 수 있습니다. 단, Aleph의 파일을 고쳐서 배포하면 고친 파일의 소스도 같은 라이선스로 공개해야 합니다.
