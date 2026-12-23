# Windows 11 새 오른쪽 클릭 메뉴용 스파스 패키지(.msix)를 만든다.
# 매니페스트와 로고만 들어 있고, exe/dll은 설치 폴더를 가리킨다(ExternalLocation).
# 결과: src-tauri/shellext/AlephShellMenu.msix  (앱이 include_bytes로 포함)
# 주의: 서명 없는 패키지에는 COM 서버를 넣을 수 없다(0x80073D2B). 일반 PC에 설치하려면
# 코드 서명 인증서로 signtool 서명이 필요하다(M4). 그 전까지는 개발자 모드 PC에서
# AppxManifest.xml을 -Register로 등록해 시험한다(앱이 자동으로 함).
# 사용: powershell -ExecutionPolicy Bypass -File scripts\build-shell-msix.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$icons = Join-Path $root "src-tauri\icons"
$out = Join-Path $root "src-tauri\shellext\AlephShellMenu.msix"
$stage = Join-Path ([IO.Path]::GetTempPath()) "aleph-shell-msix"

# shellext/src/lib.rs 의 CLSID_VIEW 와 같아야 한다
$clsid = "7D3C9A52-4B1E-4F6A-9C2D-8E5F1A3B6C71"
$publisher = "CN=Aleph"

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw "Windows SDK의 makeappx.exe가 필요합니다" }

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory $stage | Out-Null
foreach ($f in "StoreLogo.png", "Square44x44Logo.png", "Square150x150Logo.png") {
  Copy-Item (Join-Path $icons $f) $stage
}

@"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4"
  xmlns:desktop5="http://schemas.microsoft.com/appx/manifest/desktop/windows10/5"
  xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10"
  xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10"
  IgnorableNamespaces="uap rescap desktop4 desktop5 uap10 com">
  <Identity Name="Aleph.ShellMenu" ProcessorArchitecture="neutral" Publisher="$publisher" Version="1.0.0.0" />
  <Properties>
    <DisplayName>Aleph</DisplayName>
    <PublisherDisplayName>Aleph</PublisherDisplayName>
    <Logo>StoreLogo.png</Logo>
    <uap10:AllowExternalContent>true</uap10:AllowExternalContent>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <rescap:Capability Name="unvirtualizedResources" />
  </Capabilities>
  <Applications>
    <Application Id="Aleph" Executable="aleph.exe" uap10:TrustLevel="mediumIL" uap10:RuntimeBehavior="win32App">
      <uap:VisualElements AppListEntry="none" DisplayName="Aleph" Description="Aleph" BackgroundColor="transparent"
        Square150x150Logo="Square150x150Logo.png" Square44x44Logo="Square44x44Logo.png" />
      <Extensions>
        <desktop4:Extension Category="windows.fileExplorerContextMenus">
          <desktop4:FileExplorerContextMenus>
            <desktop5:ItemType Type="*">
              <desktop5:Verb Id="AlephView" Clsid="$clsid" />
            </desktop5:ItemType>
            <desktop5:ItemType Type="Directory">
              <desktop5:Verb Id="AlephView" Clsid="$clsid" />
            </desktop5:ItemType>
          </desktop4:FileExplorerContextMenus>
        </desktop4:Extension>
        <com:Extension Category="windows.comServer">
          <com:ComServer>
            <com:SurrogateServer DisplayName="Aleph Shell Extension">
              <com:Class Id="$clsid" Path="aleph_shell.dll" ThreadingModel="STA" />
            </com:SurrogateServer>
          </com:ComServer>
        </com:Extension>
      </Extensions>
    </Application>
  </Applications>
</Package>
"@ | Set-Content -Encoding UTF8 (Join-Path $stage "AppxManifest.xml")

# 개발자 모드 등록(Add-AppxPackage -Register)용으로 매니페스트도 따로 둔다
Copy-Item (Join-Path $stage "AppxManifest.xml") (Join-Path $root "src-tauri\shellext\AppxManifest.xml") -Force

& $makeappx.FullName pack /d $stage /p $out /nv /o | Out-Host
if ($LASTEXITCODE -ne 0) { throw "makeappx 실패" }
Remove-Item $stage -Recurse -Force
"OK: $out"
