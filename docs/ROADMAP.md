# Aleph 로드맵

> 광고 없이 뭐든 바로 보는 만능 뷰어

## 확정 사항 (2026-12-17)
- **아키텍처:** Rust + Tauri 2. 무거운 작업(디코딩, 썸네일, 인코딩 감지, 구문 강조)은 Rust가 맡고, 화면은 시스템 WebView2가 그린다.
- **지원 포맷:** 단계별로 확장한다.
- **성능:** 빠르고 가볍게를 지향한다. 수치 목표는 참고용이고, 만들면서 개선한다.
- **상용화 원칙:** GPL/AGPL 의존성을 금지한다 (MIT, Apache, BSD, ISC, Zlib만 사용. LGPL은 동적 링크일 때만). 광고와 사용 정보 수집은 없다.
- **브랜딩:** 이름 Aleph(보르헤스 『알레프』). 로고는 손으로 흘려 그린 계단 획 + 빛나는 점, 주황(#F29A1F) 바탕·먹색(#1F1F1F) 획·흰 점. `node scripts/gen-logo.mjs`로 `public/logo.svg`·`scripts/icon.svg`를 만들고, 1024px PNG(`scripts/icon-source.png`)로 바꾼 뒤 `npx tauri icon scripts/icon-source.png`. 아이콘을 바꾸면 `src-tauri/build.rs`를 건드려야 exe에 다시 들어간다.
- **미정:** 수익 모델(무료 또는 기업 유료), 편집 범위(현재 가벼운 편집으로 계획).

## 단계

### M0 뼈대 ✅
- Tauri 2 프로젝트, 단일 인스턴스, 창 상태 저장, 명령줄/드래그앤드롭/다시 실행 시 열기
- `aleph://` 프로토콜: 원본(Range 지원), 디코딩 이미지, 썸네일(LIFO 작업 풀)
- 형식 판별 엔진(`kinds.rs`)

### M1 이미지 뷰어 ✅
- 폴더 트리, 즐겨찾기, 가상 스크롤 썸네일 그리드, 정렬/필터, 기록(뒤로/앞으로)
- 셸 썸네일(탐색기 캐시 재사용) 우선, 실패하면 Rust 디코딩
- 확대/축소(커서 기준), 드래그 이동, 회전, 창 맞춤, 1:1, 이웃 이미지 미리 디코딩
- 필름스트립, 슬라이드쇼, 전체 화면, EXIF/GPS 정보 패널, 휴지통 삭제
- 1차 포맷: JPG PNG GIF WebP BMP ICO SVG AVIF TIFF TGA DDS HDR EXR PNM QOI
- HEIC/RAW/PSD/JXL은 Windows 코덱이 설치돼 있으면 표시

### M2 문서·미디어 (기본 ✅)
- 동영상(MP4/WebM/MOV 등), 오디오(MP3/FLAC/WAV/OGG/M4A, 시각화)
- PDF(WebView2 내장 뷰어), HTML(샌드박스, 스크립트는 사용자가 허용할 때만)
- Markdown(GFM, 코드 강조, 상대 링크/이미지), 텍스트/코드(200여 개 언어, EUC-KR 자동 감지)
- 글꼴 미리보기, 그 밖의 파일은 정보와 16진수 보기
- 남은 일: 대용량 로그 가상 스크롤, CSV 표 보기, Mermaid, 수식

### M3 확장
- ZIP/7Z/RAR 안의 파일 미리보기, CBZ 만화 보기 모드
- DOCX, XLSX, PPTX, EPUB
- MKV/AVI 등 모든 코덱 (LGPL libmpv, 선택 설치)
- 가벼운 편집: 회전 저장, 자르기, 크기 조절, 포맷 변환, 일괄 변환·이름 변경
- ✅ 탐색기 우클릭 메뉴, 파일 연결 (Windows 11 새 메뉴 '앱 확장'은 셸 확장 DLL 완성, 일반 PC 배포는 코드 서명된 MSIX 필요 → M4)

### M4 출시 준비
- HWP/HWPX
- 배포: Microsoft Store(MSIX)로 무료 배포 — Store가 무료 서명·자동 업데이트 (2026-12-18 결정, 인증서 구입 안 함). 방법은 docs/STORE-RELEASE.md
- 성능 튜닝, 브랜딩, 다국어 정리

## 개발 명령
```
npm install
npm run tauri dev      # 개발 실행
npm run tauri build    # 설치 파일 생성 (src-tauri/target/release/bundle)
cd src-tauri && cargo test
```

## 진행 상황 (2026-12-17)
- ✅ 압축 파일을 폴더처럼 열기: ZIP·CBZ(만화, 첫 장부터 바로)·7Z·TAR·TGZ. 한국어(CP949) 파일 이름 지원
- ✅ 문서 보기: DOCX·XLSX/XLS/ODS(시트 탭)·PPTX(슬라이드별 글·그림)·EPUB·HWPX·HWP 5.0(글, 배포용/암호 문서는 미리보기 글)
- ✅ 가벼운 사진 편집: 회전·뒤집기·크기 변경·JPG/PNG/WebP/BMP 변환 (덮어쓰면 원본은 휴지통)
- ✅ 동영상/음악 전용 재생 막대(배속 0.25~3×), .ts/.m2ts 재생(mpegts.js)
- 남음: RAR·ALZ·EGG, DOC/PPT/RTF(구형), HWP 표·그림 배치, MKV/AVI 등 코덱팩(libmpv, LGPL 동적 링크), 일괄 변환
- 출시 전 필수: Store용 MSIX 패키지(새 메뉴 포함, Store가 서명) — docs/STORE-RELEASE.md 참고
- ✅ 편집 모드: 사진(편집 화면) · 글 파일(txt/json/xml/md/코드, 인코딩·줄바꿈 유지, Ctrl+S)
- ✅ 여러 개 선택(Ctrl/Shift+클릭, Ctrl+A) · 사진 한꺼번에 편집(회전·크기·형식·저장 위치, 진행률)
- ✅ 빠른 툴팁, 다국어 9개 언어(ko·en·ja·zh-CN·zh-TW·es·fr·de·vi) + 설정에서 언어 선택
- ✅ libmpv 동영상 엔진: TS·FLV 등 재생 확인. 영상은 웹 화면 앞 자식 창, 재생 막대는 영상 위 투명 조작 창(포커스 안 받음)
- 출시 전 필수: LGPL libmpv 빌드 준비
- ✅ 3D 모델 보기 (three.js): GLB/GLTF·OBJ(+MTL)·STL·PLY(점구름)·FBX·3MF·DAE — 회전/확대, 와이어프레임, 바닥 격자, 자동 회전, 시점 초기화, 크기·정점·면
- ✅ 오디오 전체 파형: 클릭/드래그로 이동, 위치 시간 표시. 헤더 없는 PCM(.wav)도 재생·파형(표본율·채널 선택)
- ✅ 오픈 소스 라이선스 공지: 빌드 때 자동 생성, 앱 정보 창에서 목록·원문 보기, 설치 폴더에 THIRD_PARTY_NOTICES.txt
- ✅ 파형 백그라운드 분석: Rust(symphonia)가 앞에서부터 분석해 조금씩 그림, 재생은 즉시 시작, 확대/스크롤, 파일 크기 제한 없음
- 다음 후보: 3D 썸네일, 가우시안 스플랫
