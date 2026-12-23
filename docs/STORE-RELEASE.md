# Aleph 출시 방법: Microsoft Store (MSIX)

> 결정일: 2026-12-18
> Aleph는 **무료**로 배포하고, 코드 서명 인증서는 **사지 않는다**.
> Microsoft Store에 MSIX 패키지로 올리면 Store가 무료로 서명해 준다.
> 이 문서는 그 방법을 정리한 것이다. 아직 진행하지 않았고, 출시할 때 이 순서대로 처리한다.

## 1. 왜 이 방법인가

| 항목 | Store(MSIX) | 직접 배포(NSIS/MSI) |
|---|---|---|
| 코드 서명 | Store가 무료로 해 줌 | 인증서를 사야 함 (OV, 매년 갱신. 2026-03부터 최대 460일) |
| SmartScreen 경고 | 없음 | 서명이 없으면 매번 경고 |
| Win11 새 오른쪽 클릭 메뉴 | 패키지 안에 넣으면 바로 동작 | 서명된 스파스 패키지가 따로 필요 |
| 업데이트 | Store가 자동으로 | 직접 만들어야 함 |
| 개발자 계정 | 개인 계정 무료 | 해당 없음 |

**주의할 점**
- Store가 서명해 주는 것은 **MSIX로 낸 경우뿐**이다.
- MSI/EXE로 내면 제출하는 사람이 산 인증서로 직접 서명해야 한다. 그래서 MSI/EXE로 제출하면 안 된다.
- Store 밖에서 따로 내려받게 하는 설치 파일은 계속 서명이 없다. 공식 배포는 Store 하나로 하고, 홈페이지에서는 Store 링크를 건다.
- 지금 있는 NSIS/MSI 빌드(`npx tauri build`)는 내부 시험용으로만 쓴다.

## 2. 사용자가 직접 할 일 (계정이 필요한 일)

1. **Store 개발자 계정 가입 (개인, 무료)**
   - Microsoft 계정으로 storedeveloper.microsoft.com 에서 가입한다. 본인 확인 절차가 있을 수 있다.
   - **게시자 표시 이름**은 Store에 보이는 이름이라 개발사 이름 결정과 이어진다. 아직 개발사 이름이 정해지지 않았으니 가입 전에 정한다.
2. **앱 이름 예약**
   - Partner Center → 새 앱 → 'Aleph'를 예약한다.
   - 이미 쓰이는 이름이면 'Aleph Viewer'처럼 다른 이름을 정한다. 예약한 이름은 manifest의 DisplayName과 같아야 한다.
3. **개인정보처리방침 페이지 주소 준비**
   - Aleph는 수집하는 정보가 없다. 그렇다는 짧은 글이면 된다.
   - GitHub Pages처럼 무료로 올릴 수 있는 곳에 둔다.
4. **'제품 ID' 값을 개발자에게 전달**
   - Partner Center → 제품 관리 → 제품 ID 화면의 세 값이다: `Package/Identity/Name`, `Package/Identity/Publisher`, `PublisherDisplayName`.
   - manifest에 그대로 넣는다. Publisher는 `CN=` 뒤에 GUID가 붙은 형태다.

## 3. 개발 작업

### 3.1 MSIX 패키지 만들기

Tauri는 MSIX를 만들어 주지 않는다. 그래서 Windows SDK의 `makeappx.exe`로 직접 만든다.

- 이 PC에는 `C:\Program Files (x86)\Windows Kits\10\bin\<버전>\x64\`에 있다.
- 새 스크립트 `scripts/build-store-msix.ps1`를 만들고, 아래 순서로 처리한다.

**스크립트가 하는 일**
1. `npx tauri build --no-bundle`로 릴리즈 exe를 만든다. 설치 파일은 필요 없다.
2. 패키지 폴더(레이아웃)를 만든다.
   ```
   layout/
     aleph.exe
     aleph_shell.dll          # Win11 새 메뉴 (src-tauri/shellext)
     libmpv-2.dll             # 반드시 LGPL 빌드 (4장 참고)
     THIRD_PARTY_NOTICES.txt
     AppxManifest.xml
     Assets/                  # src-tauri/icons 의 Square44x44Logo, Square150x150Logo, StoreLogo 등
   ```
   - 작업 표시줄용 아이콘은 `Square44x44Logo.targetsize-16/24/32/48/256.png`와 `_altform-unplated` 크기별 파일도 넣는다. 넣지 않으면 아이콘 뒤에 판이 깔린다.
   - 원본 로고(`scripts/icon.svg`, `scripts/gen-logo.mjs`)에서 만든다.
3. `makeappx pack /d layout /p Aleph_<버전>_x64.msix`로 패키지를 만든다.
4. 제출할 때는 서명하지 않은 `.msix`(또는 `.msixupload`)를 그대로 올린다. Store가 서명한다.

### 3.2 AppxManifest.xml (Store판)

지금 쓰는 `src-tauri/shellext/AppxManifest.xml`(스파스 패키지)을 바탕으로, 앱 전체를 담는 정식 패키지로 바꾼다.

- **Identity**
  - Name과 Publisher는 2장 4번의 Partner Center 값을 넣는다.
  - Version은 `0.1.0.0` 형식이다. 네 번째 자리는 0이어야 하고, 제출할 때마다 올라가야 한다. `tauri.conf.json`의 version과 맞춘다.
- **Properties**
  - DisplayName은 예약한 이름, PublisherDisplayName은 계정의 표시 이름이다.
  - `AllowExternalContent`(스파스 전용)는 뺀다.
- **TargetDeviceFamily**: `Windows.Desktop`. MinVersion은 새 메뉴가 되는 버전 이상으로 하고, 실제 PC에서 확인해서 정한다.
- **Capabilities**
  - `rescap:runFullTrust`는 일반 데스크톱 앱에 필요하다.
  - 제한된 권한이라 제출할 때 사유를 적는다. 예: "Win32 데스크톱 앱".
- **Application**
  - `Executable="aleph.exe"`, `EntryPoint="Windows.FullTrustApplication"`.
  - VisualElements는 `AppListEntry="none"`을 빼서 시작 메뉴에 나오게 한다. 이름, 설명, 로고를 넣는다.
- **파일 연결** (`uap:FileTypeAssociation`)
  - 이미지/동영상/오디오/마크다운 등 그룹마다 하나씩 만들고, 확장자 목록은 `src-tauri/src/assoc.rs`의 그룹과 똑같이 맞춘다.
  - 실행 인자는 `uap10:Parameters="&quot;%1&quot;"`로 파일 경로가 넘어오게 한다.
  - 파일마다 보일 아이콘(Logo)을 넣는다.
- **Win11 새 메뉴**: 지금 manifest의 `desktop4:FileExplorerContextMenus`와 `com:SurrogateServer`(aleph_shell.dll, CLSID `7D3C9A52-…`)를 그대로 옮긴다.
- 시작 메뉴 이름, 설명, 파일 형식 이름을 여러 언어로 보이게 하려면 `resources.pri`를 만든다. `makepri`로 만들고, 9개 언어에 맞춘다.

### 3.3 앱 코드 수정 (Store판으로 실행될 때)

- **Store판인지 알아내기**
  - `GetCurrentPackageFullName`(Win32 API)이 성공하면 패키지로 실행 중인 것이다.
  - Rust 쪽 `is_packaged()` 명령으로 만들어 프론트에 알린다.
- **파일 연결 설정 화면**
  - Store판은 레지스트리에 직접 쓰지 않는다. `assoc_apply`, `--register`, `--unregister`를 쓰지 않게 한다.
  - '적용' 버튼 대신 'Windows 기본 앱 설정 열기' 버튼을 둔다. `ms-settings:defaultapps`를 연다.
  - 기본 앱은 사용자가 고르는 것이 Windows 정책이다.
- **오른쪽 클릭 메뉴 설정**
  - 옛 메뉴(레지스트리)와 새 메뉴(`modernmenu.rs`의 스파스 패키지 등록)는 Store판에서 쓰지 않는다. 새 메뉴는 패키지에 이미 들어 있다.
  - 옛 메뉴를 원하는 사용자를 위해 manifest에 넣을 수 있는지는 패키지를 만들 때 확인한다.
- **저장 위치**
  - 패키지 앱은 AppData에 쓰면 Windows가 패키지 전용 폴더로 돌려서 저장한다. 설정과 WebView2 데이터가 여기에 해당한다.
  - 앱을 지우면 함께 지워진다. 동작에는 문제가 없지만 실제로 확인한다.
- **자동 업데이트 기능**: Store가 하므로 따로 만들지 않는다.
- Store판과 직접 배포판(시험용)이 같은 코드로 빌드되게 한다. 실행 중에 Store판인지 확인해서 동작만 나눈다.

### 3.4 이 PC에서 확인하는 방법

1. **개발자 모드에서 서명 없이 등록**
   - `Add-AppxPackage -Register layout\AppxManifest.xml`. 지금 스파스 패키지와 같은 방식이다.
2. **.msix를 설치해서 확인하는 경우**
   - 시험용 자체 서명 인증서를 만든다. Subject는 manifest Publisher와 같게 한다.
   - 이 PC의 '신뢰할 수 있는 사용자' 저장소에 넣고 `signtool`로 서명한다. 이 인증서는 시험에만 쓰고 배포하지 않는다.
3. **확인할 것**
   - 시작 메뉴에서 실행
   - 파일 더블클릭(기본 앱으로 고른 뒤)
   - '연결 프로그램' 목록에 Aleph가 나오는지
   - Win11 새 메뉴 'Aleph로 보기'
   - 동영상(libmpv)
   - 설정이 저장되는지, 앱을 지운 뒤 깨끗이 지워지는지
4. **Windows App Certification Kit(WACK)**
   - 제출 전에 반드시 돌려서 통과시킨다. Windows SDK에 들어 있다.

## 4. 출시 전에 꼭 끝낼 것 (Store와 별개)

- **libmpv / FFmpeg**
  - 배포해도 되는 LGPL 빌드로 바꾼다: mpv `-Dgpl=false`, FFmpeg `--disable-gpl --disable-nonfree`.
  - 개발 중 시험한 shinchiro 빌드는 GPL이라 절대 넣지 않는다.
- **오픈 소스 라이선스**
  - `npm run licenses`를 돌려 '원문 없음' 0개인지 확인한다.
  - libmpv/FFmpeg 항목에 실제 버전과 빌드 설정을 적는다.
  - LGPL 소스를 받을 수 있는 곳(또는 소스 제공 약속)을 적는다.
- **개발사 이름**: 정해서 Store 게시자 이름, 앱 정보 창, manifest에 맞춘다. 정하기 전에는 아무 이름도 넣지 않는다.

## 5. Partner Center 제출 순서

1. 앱 이름 예약 (2장)
2. **가격 및 사용 가능 여부**: 무료, 판매할 국가/지역
3. **속성**
   - 분류(사진 및 비디오 또는 유틸리티)
   - 개인정보처리방침 주소
   - 시스템 요구 사항
4. **연령 등급**: 설문 작성 (IARC)
5. **패키지**: `.msix` 올리기. runFullTrust 사유를 적는다.
6. **스토어 목록**
   - 언어별 설명, 스크린샷, 앱 아이콘, 검색어
   - 앱이 지원하는 9개 언어로 만든다. 번역은 직역하지 말고 현지 Store 앱 설명 말투로 쓴다.
7. **제출 → 심사**: 보통 며칠 걸린다. 거절되면 사유를 보고 고쳐서 다시 낸다.
8. **업데이트**: 버전을 올린 새 `.msix`로 새 제출을 만든다. 사용자에게는 Store가 자동으로 배포한다.

## 6. 처리 순서 요약

1. 개발사(게시자) 이름 정하기
2. Store 개발자 계정 가입, 앱 이름 예약 → 제품 ID 전달 (사용자)
3. libmpv LGPL 빌드 준비
4. `scripts/build-store-msix.ps1` + Store용 AppxManifest 작성
5. 앱 코드에서 Store판일 때 동작 나누기 (파일 연결, 메뉴 설정)
6. 이 PC에서 설치 확인 + WACK 통과
7. 개인정보처리방침 페이지, Store 소개 문구·스크린샷(9개 언어)
8. Partner Center 제출

## 참고 자료

- [Get started with the Microsoft Store](https://learn.microsoft.com/windows/apps/publish/get-started)
- [Choose a distribution path](https://learn.microsoft.com/windows/apps/package-and-deploy/choose-distribution-path)
- [Code signing options for Windows app developers](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options)
- [App package requirements (MSIX)](https://learn.microsoft.com/windows/apps/publish/publish-your-app/msix/app-package-requirements)
- [Sign an MSIX package](https://learn.microsoft.com/windows/msix/package/sign-msix-package-guide)
