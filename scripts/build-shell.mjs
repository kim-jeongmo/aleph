// Windows 11 새 오른쪽 클릭 메뉴 DLL(aleph_shell.dll, src-tauri/shellext)을 앱과 같은 빌드 폴더에 만든다.
// tauri build의 beforeBuildCommand에서 먼저 실행된다. 같은 cargo 작업 공간이라
// release 빌드면 target/release, --debug 빌드면 target/debug 에 aleph.exe와 나란히 생긴다.
// 탐색기가 예전 DLL을 물고 있어 덮어쓰지 못하면 경고만 하고 넘어간다 (앱 빌드는 계속).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const debug = process.env.TAURI_ENV_DEBUG === "true";
const args = ["build", "-p", "aleph-shell", "--manifest-path", join(root, "src-tauri", "Cargo.toml")];
if (!debug) args.push("--release");

console.log(`[build-shell] aleph_shell.dll (${debug ? "debug" : "release"})`);
const r = spawnSync("cargo", args, { stdio: "inherit", shell: process.platform === "win32" });
if (r.status !== 0) {
  console.warn("[build-shell] 경고: aleph_shell.dll을 만들지 못했습니다. 탐색기가 쓰고 있으면 탐색기를 다시 시작한 뒤 빌드하세요.");
}
