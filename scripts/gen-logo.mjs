// Aleph 로고 생성: 손으로 흘려 그린 계단 획 + 빛나는 점 (주황 바탕, 먹색 획, 흰 점)
// 사용: node scripts/gen-logo.mjs  →  public/logo.svg, scripts/icon.svg
// 그다음 icon.svg를 1024px PNG(scripts/icon-source.png)로 만들고 `npx tauri icon scripts/icon-source.png`
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const BRAND = { bg: "#F29A1F", ink: "#1F1F1F", dot: "#FFFFFF" };

// 계단 중심선 (64×64 기준, 3칸) — 소설 『알레프』의 지하실 계단
const START = [9, 17];
const CURVES = [
  [[16, 14], [23, 14], [24.5, 19.5]],
  [[26, 25.5], [25, 27.5], [31, 27.5]],
  [[37, 27.5], [38.5, 29], [39.5, 34]],
  [[40.5, 39], [41, 40.5], [46, 41]],
];
const DOT = [51, 45];
const WIDTH = 5;

function bez(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}

// 중심선을 촘촘히 찍고 길이 비율로 다시 나눈다
function samples() {
  const pts = [];
  let p0 = START;
  for (const [p1, p2, p3] of CURVES) {
    for (let i = pts.length ? 1 : 0; i <= 200; i++) pts.push(bez(p0, p1, p2, p3, i / 200));
    p0 = p3;
  }
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = acc[acc.length - 1];
  const at = (s) => {
    let i = acc.findIndex((a) => a >= s);
    if (i <= 0) return pts[Math.max(0, i)];
    const f = (s - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
  };
  return { L, at };
}

// 붓 획: 시작은 살짝 눌러 들어가고, 가운데가 굵고, 끝으로 갈수록 가늘게 빠진다
function strokePath() {
  const { L, at } = samples();
  const N = 160, left = [], right = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, s = t * L;
    const a = at(s), b = at(Math.min(L, s + 0.4)), c = at(Math.max(0, s - 0.4));
    let nx = -(b[1] - c[1]), ny = b[0] - c[0];
    const n = Math.hypot(nx, ny) || 1;
    nx /= n; ny /= n;
    const r = (WIDTH / 2) * (0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, Math.pow(t, 0.75) * 1.02))) * (1 - 0.55 * t);
    left.push([a[0] + nx * r, a[1] + ny * r]);
    right.push([a[0] - nx * r, a[1] - ny * r]);
  }
  const all = left.concat(right.reverse());
  return "M" + all.map((q) => `${q[0].toFixed(2)} ${q[1].toFixed(2)}`).join("L") + "Z";
}

// 획+점이 판 가운데 오도록 (점의 빛 번짐까지 포함한 범위 기준)
const MARK = `<g transform="translate(32 33) scale(.94) translate(-33.75 -33.25)">
    <path d="${strokePath()}" fill="${BRAND.ink}"/>
    <circle cx="${DOT[0]}" cy="${DOT[1]}" r="7.5" fill="${BRAND.dot}" opacity=".3"/>
    <circle cx="${DOT[0]}" cy="${DOT[1]}" r="3.8" fill="${BRAND.dot}"/>
  </g>`;

const svg = (size, rx) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="${rx}" fill="${BRAND.bg}"/>
  ${MARK}
</svg>
`;

writeFileSync(join(root, "public/logo.svg"), svg(64, 14));
// 앱 아이콘: Windows 아이콘은 판 둘레에 약간 여백을 둔다
writeFileSync(join(root, "scripts/icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="-2 -2 68 68">
  <rect width="64" height="64" rx="14" fill="${BRAND.bg}"/>
  ${MARK}
</svg>
`);
console.log("logo.svg, icon.svg 생성");
