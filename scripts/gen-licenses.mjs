// 오픈 소스 라이선스 목록 생성
// 배포물에 실제로 들어가는 것만 모은다: Windows용 Rust 의존성(일반 의존성만), 번들되는 npm 패키지,
// 패키지가 아닌 구성 요소(아이콘, 글꼴, libmpv/FFmpeg).
// 결과: public/licenses.json (앱의 '오픈 소스 라이선스' 화면), src-tauri/THIRD_PARTY_NOTICES.txt (설치 폴더)
// 사용: node scripts/gen-licenses.mjs  (npm run build 때 자동 실행)
// 주의: Cargo/npm 의존성은 자동으로 따라가지만, 아래 '패키지가 아닌 구성 요소'(아이콘·글꼴·DLL 등)는
//       직접 관리한다. 그런 리소스를 추가·교체·삭제하면 이 파일의 수동 항목과 scripts/licenses/ 원문도 같이 고칠 것.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = "x86_64-pc-windows-msvc";
const ROOTS = ["aleph", "aleph-shell"]; // 우리 크레이트 (목록에서는 뺀다)

// ───────────── 라이선스 원문 모으기 ─────────────
const texts = [];
const textIndex = new Map();
function addText(s) {
  const body = s.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "").trim();
  const key = createHash("sha1").update(body.replace(/\s+/g, " ")).digest("hex");
  if (!textIndex.has(key)) { textIndex.set(key, texts.length); texts.push(body); }
  return textIndex.get(key);
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense|ofl)([-._].*)?$/i;
function licenseFiles(dir) {
  const out = [];
  const scan = (d, depth) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth === 0 && /^licen[cs]es?$/i.test(n)) scan(p, 1); continue; }
      if ((LICENSE_FILE.test(n) || depth === 1) && st.size < 200_000 && !/\.(rs|js|ts|json|toml|html)$/i.test(n)) out.push(p);
    }
  };
  scan(dir, 0);
  return out.sort();
}

// 원문 종류 판별 → 원문 파일이 없는 패키지에 같은 종류의 표준 원문을 붙인다
const KINDS = [
  ["Apache-2.0", /Apache License\s+Version 2\.0/i],
  ["MPL-2.0", /Mozilla Public License,? Version 2\.0/i],
  ["MIT", /Permission is hereby granted, free of charge/i],
  ["Unlicense", /free and unencumbered software released into the public domain/i],
  ["Unicode-3.0", /UNICODE LICENSE V3/i],
  ["Zlib", /This software is provided ['‘]as-is['’], without any express or implied/i],
  ["BSD-3-Clause", /Neither the name of/i],
  ["BSD-2-Clause", /Redistribution and use in source and binary forms/i],
  ["ISC", /Permission to use, copy, modify, and\/or distribute this software for any/i],
  ["0BSD", /Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee is hereby granted\.\s*THE SOFTWARE/i],
  ["CC0-1.0", /CC0 1\.0 Universal/i],
];
const canonical = new Map();
function remember(text) {
  for (const [id, re] of KINDS) if (re.test(text) && !canonical.has(id)) canonical.set(id, text);
}
const mitText = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const items = [];
const pending = []; // 원문 파일이 없는 항목: 나중에 표준 원문을 붙인다

function push(item, files) {
  const idx = [];
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    if (!s.trim()) continue;
    remember(s);
    idx.push(addText(s));
  }
  item.texts = [...new Set(idx)];
  items.push(item);
  if (!item.texts.length) pending.push(item);
}

// ───────────── Rust ─────────────
const meta = JSON.parse(execFileSync("cargo", [
  "metadata", "--format-version", "1", "--filter-platform", TARGET,
  "--manifest-path", join(root, "src-tauri/Cargo.toml"),
], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const seen = new Set();
const stack = meta.packages.filter((p) => ROOTS.includes(p.name) && meta.workspace_members.includes(p.id)).map((p) => p.id);
while (stack.length) {
  const id = stack.pop();
  if (seen.has(id)) continue;
  // 절차적 매크로는 컴파일할 때만 실행되고 프로그램에는 들어가지 않는다 (그 의존성도 마찬가지)
  if (pkgs.get(id)?.targets.some((t) => t.kind.includes("proc-macro"))) continue;
  seen.add(id);
  for (const d of nodes.get(id)?.deps ?? []) {
    // 일반 의존성만 (빌드·개발 의존성은 배포물에 들어가지 않는다)
    if (d.dep_kinds.some((k) => k.kind === null)) stack.push(d.pkg);
  }
}
for (const id of seen) {
  const p = pkgs.get(id);
  if (!p || ROOTS.includes(p.name)) continue;
  const dir = dirname(p.manifest_path);
  const files = licenseFiles(dir);
  if (p.license_file) {
    const f = join(dir, p.license_file);
    if (existsSync(f) && !files.includes(f)) files.push(f);
  }
  push({
    name: p.name, version: p.version, license: p.license || "",
    url: p.repository || p.homepage || `https://crates.io/crates/${p.name}`,
    authors: (p.authors || []).join(", "),
    source: "rust",
  }, files);
}

// ───────────── npm (앱에 번들되는 것) ─────────────
const pkgJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const npmSeen = new Set();
function npmDir(name, from) {
  for (let d = from; ; d = dirname(d)) {
    const c = join(d, "node_modules", name);
    if (existsSync(join(c, "package.json"))) return c;
    if (dirname(d) === d || d === root) break;
  }
  const c = join(root, "node_modules", name);
  return existsSync(join(c, "package.json")) ? c : null;
}
// 여러 라이선스 중 고를 수 있는 패키지: Aleph가 고른 라이선스 (GPL 쪽은 쓰지 않는다)
const CHOSEN = { jszip: "MIT" };
function walkNpm(name, from) {
  const dir = npmDir(name, from);
  if (!dir || npmSeen.has(dir)) return;
  npmSeen.add(dir);
  const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const repo = typeof p.repository === "string" ? p.repository : p.repository?.url;
  push({
    name: p.name, version: p.version,
    license: CHOSEN[p.name] ?? (typeof p.license === "string" ? p.license : p.license?.type || ""),
    ...(CHOSEN[p.name] ? { note: `Dual-licensed ${p.license}; used under ${CHOSEN[p.name]}.` } : {}),
    url: (p.homepage || repo || `https://www.npmjs.com/package/${p.name}`).replace(/^git\+/, "").replace(/\.git$/, ""),
    authors: typeof p.author === "string" ? p.author : p.author?.name || "",
    source: "npm",
  }, licenseFiles(dir));
  for (const d of Object.keys(p.dependencies || {})) walkNpm(d, dir);
}
for (const d of Object.keys(pkgJson.dependencies || {})) walkNpm(d, root);

// ───────────── 패키지가 아닌 구성 요소 ─────────────
const fluent = JSON.parse(readFileSync(join(root, "node_modules/@fluentui/svg-icons/package.json"), "utf8"));
items.push({
  name: "Fluent UI System Icons", version: fluent.version, license: "MIT",
  url: "https://github.com/microsoft/fluentui-system-icons", authors: "Microsoft Corporation", source: "asset",
  texts: [addText(mitText("2020 Microsoft Corporation"))],
});
items.push({
  name: "Pretendard", version: "", license: "OFL-1.1",
  url: "https://github.com/orioncactus/pretendard", authors: "Kil Hyung-jin", source: "asset",
  texts: [addText(readFileSync(join(root, "scripts/licenses/Pretendard-OFL.txt"), "utf8"))],
});
const lgpl = addText(readFileSync(join(root, "scripts/licenses/LGPL-2.1.txt"), "utf8"));
items.push({
  name: "libmpv", version: "", license: "LGPL-2.1-or-later",
  url: "https://github.com/mpv-player/mpv", authors: "mpv developers", source: "asset",
  note: "Dynamically loaded (libmpv-2.dll). You may replace this DLL with your own build.",
  texts: [lgpl],
});
items.push({
  name: "FFmpeg", version: "", license: "LGPL-2.1-or-later",
  url: "https://ffmpeg.org", authors: "FFmpeg developers", source: "asset",
  note: "Part of libmpv-2.dll, built without GPL and non-free components.",
  texts: [lgpl],
});

// 원문 파일이 없는 패키지: 라이선스 표기에서 아는 종류의 표준 원문을 붙인다
let missing = 0;
for (const it of pending) {
  const ids = it.license.split(/\s+(?:OR|AND|WITH)\s+|\/|[()]/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    if (id === "MIT") out.push(addText(mitText(it.authors || `${it.name} contributors`)));
    else if (canonical.has(id)) out.push(addText(canonical.get(id)));
  }
  if (!out.length) { missing++; console.warn(`! 원문 없음: ${it.name} ${it.version} (${it.license})`); }
  it.texts = [...new Set(out)];
}

items.sort((a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en", { numeric: true }));
for (const it of items) delete it.source;

writeFileSync(join(root, "public/licenses.json"), JSON.stringify({ items, texts }));

// 설치 폴더용 텍스트: 구성 요소 목록 → 라이선스 원문(같은 원문은 한 번만)
const lines = [
  "Aleph — Third-party software notices",
  "",
  "Aleph includes the open source components listed below.",
  "Each component is distributed under its own license; the full texts follow the list.",
  "",
  "=".repeat(78),
];
for (const it of items) {
  lines.push(`${it.name}${it.version ? " " + it.version : ""}`);
  lines.push(`  License: ${it.license || "see text"}`);
  lines.push(`  Source:  ${it.url}`);
  if (it.note) lines.push(`  Note:    ${it.note}`);
  if (it.texts.length) lines.push(`  Text:    ${it.texts.map((i) => "#" + (i + 1)).join(", ")}`);
  lines.push("");
}
texts.forEach((s, i) => {
  lines.push("=".repeat(78), `License text #${i + 1}`, "=".repeat(78), "", s, "");
});
writeFileSync(join(root, "src-tauri/THIRD_PARTY_NOTICES.txt"), lines.join("\r\n"));

const size = (p) => (statSync(join(root, p)).size / 1024).toFixed(0) + " KB";
console.log(`라이선스: 구성 요소 ${items.length}개, 원문 ${texts.length}개, 원문 없음 ${missing}개`);
console.log(`  public/licenses.json ${size("public/licenses.json")}, THIRD_PARTY_NOTICES.txt ${size("src-tauri/THIRD_PARTY_NOTICES.txt")}`);
