# 개발 안내

## 구조

```
src-tauri/            Rust 백엔드 (Tauri 2)
  src/main.rs         앱 시작, 단일 인스턴스, 명령 등록
  src/protocol.rs     aleph:// 프로토콜: 원본(Range), 디코딩 이미지, 썸네일
  src/shell.rs        Windows 셸 썸네일 (탐색기 캐시·코덱 재사용)
  src/thumb.rs        썸네일/전체 디코딩 (image 크레이트 대체 경로)
  src/pool.rs         썸네일 LIFO 작업 풀 (보이는 칸 먼저)
  src/fsops.rs        폴더 목록, 즐겨찾기/드라이브, 파일 정보, 휴지통
  src/text.rs         인코딩 감지(EUC-KR 등), 구문 강조, 마크다운
  src/exifinfo.rs     EXIF / GPS
  src/kinds.rs        형식 판별 (.ts는 내용을 보고 코드/동영상 구분)
  src/assoc.rs        파일 연결·탐색기 오른쪽 클릭 메뉴 (HKCU만 사용, --register / --unregister)
  src/archive.rs      압축 파일을 폴더처럼 (ZIP·CBZ·7Z·TAR, 가상 경로 "압축파일|안쪽/경로")
  src/docs.rs         문서 → HTML (DOCX·XLSX/XLS/ODS·PPTX·EPUB·HWPX·HWP)
  src/edit.rs         사진 편집 (회전·뒤집기·크기·형식 변환, 덮어쓰면 원본은 휴지통)
  src/media.rs        MPEG-TS 전체 길이 계산 (.ts 재생 막대용)
  src/player.rs       동영상 엔진 libmpv (실행 중 DLL 불러오기, 영상은 자식 창, 조작은 투명 조작 창)
overlay.html          동영상 위 투명 조작 창 (src/overlay-page.ts)
  src/l10n.rs         Rust 쪽 메시지 언어 (l! 매크로: 한국어/영어)
  src/modernmenu.rs   Windows 11 새 메뉴 등록 (앱 패키지 + shellext)
  shellext/           Windows 11 새 메뉴용 셸 확장 DLL (IExplorerCommand) → aleph_shell.dll
src/                  프런트엔드 (TypeScript, 프레임워크 없음)
  main.ts             화면 구성, 이동, 단축키
  browser/            가상 스크롤 썸네일 그리드, 폴더 트리
  viewer/             이미지·미디어·문서 뷰어
  ui/                 정보 패널, 설정 창, 메뉴/모달/토스트
  icon-paths.ts       Fluent 아이콘 (scripts/gen-icons.mjs로 생성)
  locales/            화면 문구: ko(기준)·en·ja·zh-CN·zh-TW·es·fr·de·vi. 새 언어는 파일 하나 + i18n.ts LANGS 한 줄
docs/ROADMAP.md       개발 계획과 단계
```

## 개발

```
npm install
npm run tauri dev       # 개발 실행
npx tauri build --debug --no-bundle   # 테스트용 실행 파일 (src-tauri/target/debug/aleph.exe)
cd src-tauri && cargo build -p aleph-shell   # Windows 11 메뉴 DLL (exe 옆에 있어야 함)
powershell -File scripts/build-shell-msix.ps1  # 메뉴 패키지 매니페스트 다시 만들기 (Windows SDK 필요)
npm run tauri build     # 설치 파일 (src-tauri/target/release/bundle)
cd src-tauri && cargo test
```

## 라이선스 원칙
Aleph 자체 코드는 MPL-2.0입니다. 의존성으로는 GPL/AGPL을 쓰지 않습니다. MIT, Apache-2.0, BSD, ISC, Zlib, MPL-2.0(수정 없이)을 쓰고, LGPL은 동적 링크일 때만 허용합니다.

오픈 소스 라이선스 공지는 빌드할 때 `scripts/gen-licenses.mjs`가 자동으로 만든다: 앱의 정보 > 오픈 소스 라이선스 화면(`public/licenses.json`)과 설치 폴더의 `THIRD_PARTY_NOTICES.txt`. 직접 다시 만들려면 `npm run licenses`.

주요 라이브러리 (모두 상용 사용 가능):
- mpegts.js (Apache-2.0) — .ts/.m2ts 재생 (libmpv가 없을 때)
- three.js (MIT) — 3D 모델 보기
- symphonia (MPL-2.0, 수정 없이 사용) — 오디오 파형 분석
- zip (MIT), sevenz-rust2 (Apache-2.0), tar·flate2 (MIT/Apache) — 압축
- calamine (MIT), quick-xml (MIT), cfb (MIT) — 문서

포함한 외부 자산:
- Fluent UI System Icons — MIT, © Microsoft
- Pretendard 글꼴 (src/assets/fonts) — SIL Open Font License 1.1, 앱 동봉·상용 무료 (글꼴 단독 판매만 금지)

### Windows 11 새 오른쪽 클릭 메뉴
Windows 11 새 메뉴는 앱 패키지에 등록된 셸 확장만 보여준다. Windows는 COM 서버가 든 패키지를
서명 없이 설치하지 못하게 하므로, 지금은 **개발자 모드 PC에서만** 등록된다
('앱 확장' 안에 'Aleph로 보기'). 일반 PC에서는 '추가 옵션 표시'와 '연결 프로그램'에 나타난다.
정식 배포는 Microsoft Store MSIX로 하며, Store가 무료로 서명해 준다 (`docs/STORE-RELEASE.md`).

### 동영상 엔진 (libmpv)
`libmpv-2.dll`이 aleph.exe 옆에 있으면 모든 동영상을 mpv(FFmpeg)로 재생하고, 없으면 웹 플레이어로 재생한다.
**출시용은 반드시 LGPL로 빌드한 libmpv**(mpv `-Dgpl=false`, FFmpeg `--disable-gpl --disable-nonfree`)를 DLL로 함께 배포한다.
흔히 받는 mpv 개발 빌드는 GPL 부품이 들어 있어 상용 배포에 쓰면 안 된다(시험용으로만).
