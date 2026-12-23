//! Windows 11 새 오른쪽 클릭 메뉴 등록.
//!
//! 새 메뉴는 앱 패키지에 들어 있는 IExplorerCommand만 보여준다.
//! 그래서 aleph_shell.dll(shellext 크레이트)을 '스파스 패키지'로 등록한다:
//! 매니페스트와 로고만 %LOCALAPPDATA%\Aleph\ShellMenu 에 두고, 실제 파일(exe, dll)은
//! 설치 폴더를 그대로 가리킨다(ExternalLocation).
//!
//! 지금은 서명 없는 패키지로 등록한다(-AllowUnsigned, 게시자에 '서명 안 함' OID 포함).
//! 정식 배포 때는 코드 서명 인증서로 서명한 패키지로 바꾼다 (ROADMAP M4).

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const PKG_NAME: &str = "Aleph.ShellMenu";
const DLL: &str = "aleph_shell.dll";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn pkg_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("Aleph").join("ShellMenu"))
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

fn powershell(script: &str) -> Result<String, String> {
    let out = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {script}"),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() && stderr.is_empty() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(if stderr.is_empty() { format!("exit {}", out.status) } else { stderr })
    }
}

/// 패키지 매니페스트 (scripts/build-shell-msix.ps1이 만든다)
const MANIFEST: &str = include_str!("../shellext/AppxManifest.xml");

/// Windows 개발자 모드가 켜져 있는가 (서명 없는 패키지 등록 조건)
fn developer_mode() -> bool {
    let out = Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock", "/v", "AllowDevelopmentWithoutDevLicense"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    out.map(|o| String::from_utf8_lossy(&o.stdout).contains("0x1")).unwrap_or(false)
}

/// 새 메뉴 확장을 등록한다. exe_dir에 aleph_shell.dll이 있어야 한다.
///
/// Windows는 COM 서버가 든 패키지를 서명 없이는 설치하지 못하게 한다.
/// 코드 서명 전(M4 전)에는 개발자 모드 PC에서만 매니페스트를 직접 등록해 쓸 수 있다.
pub fn register(exe_dir: &Path, _description: &str) -> Result<(), String> {
    if !exe_dir.join(DLL).is_file() {
        return Err(crate::l!("{DLL} 파일이 프로그램 폴더에 없습니다", "{DLL} is missing from the program folder"));
    }
    if !developer_mode() {
        return Err("needs-signing".into());
    }
    let dir = pkg_dir().ok_or_else(|| crate::l!("LOCALAPPDATA 폴더를 찾을 수 없습니다", "Can't find the LOCALAPPDATA folder"))?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let assets: [(&str, &[u8]); 3] = [
        ("StoreLogo.png", include_bytes!("../icons/StoreLogo.png")),
        ("Square44x44Logo.png", include_bytes!("../icons/Square44x44Logo.png")),
        ("Square150x150Logo.png", include_bytes!("../icons/Square150x150Logo.png")),
    ];
    for (name, bytes) in assets {
        std::fs::write(dir.join(name), bytes).map_err(|e| e.to_string())?;
    }
    let man = dir.join("AppxManifest.xml");
    std::fs::write(&man, MANIFEST).map_err(|e| e.to_string())?;
    // 이전 등록(다른 경로였을 수 있음)을 지우고 새로 등록
    let script = format!(
        "$ErrorActionPreference='Stop'; Get-AppxPackage -Name {name} | Remove-AppxPackage; \
         Add-AppxPackage -Register {man} -ExternalLocation {ext}",
        name = ps_quote(PKG_NAME),
        man = ps_quote(&man.to_string_lossy()),
        ext = ps_quote(&exe_dir.to_string_lossy()),
    );
    powershell(&script).map(|_| ())
}

/// 새 메뉴 확장을 지운다
pub fn unregister() -> Result<(), String> {
    let script = format!("$ErrorActionPreference='Stop'; Get-AppxPackage -Name {} | Remove-AppxPackage", ps_quote(PKG_NAME));
    let r = powershell(&script).map(|_| ());
    if let Some(dir) = pkg_dir() {
        let _ = std::fs::remove_dir_all(dir);
    }
    r
}
