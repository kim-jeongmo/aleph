// 빠른 툴팁: title이 있는 모든 단추에 마우스를 올리면 0.35초 뒤 설명을 보여준다.
// (Windows 기본 툴팁은 늦게 뜨고 눈에 잘 안 띈다)

let tip: HTMLElement | null = null;
let timer: number | undefined;
let target: HTMLElement | null = null;

function el(): HTMLElement {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "tooltip";
    tip.setAttribute("role", "tooltip");
    document.body.append(tip);
  }
  return tip;
}

function hide() {
  clearTimeout(timer);
  target = null;
  tip?.classList.remove("show");
}

function show(t: HTMLElement) {
  const text = t.dataset.tip;
  if (!text || !t.isConnected) return;
  const box = el();
  box.textContent = text;
  box.classList.add("show");
  const r = t.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  // 아래에 두되, 화면 아래쪽(조작 바 등)이면 위에
  let y = r.bottom + 8;
  if (y + b.height > innerHeight - 8 || r.top > innerHeight * 0.6) y = r.top - b.height - 8;
  const x = Math.min(innerWidth - b.width - 8, Math.max(8, r.left + r.width / 2 - b.width / 2));
  box.style.left = `${x}px`;
  box.style.top = `${Math.max(8, y)}px`;
}

export function initTooltips() {
  document.addEventListener("mouseover", (e) => {
    const t = (e.target as HTMLElement)?.closest?.("[title], [data-tip]") as HTMLElement | null;
    if (!t || t === target) return;
    // 기본 툴팁이 같이 뜨지 않게 title을 옮긴다
    if (t.hasAttribute("title")) {
      const v = t.getAttribute("title");
      t.removeAttribute("title");
      if (v) t.dataset.tip = v;
    }
    hide();
    target = t;
    // 단추는 빨리, 파일 이름 같은 나머지는 탐색기처럼 조금 늦게
    timer = window.setTimeout(() => show(t), t.closest("button") ? 350 : 900);
  });
  document.addEventListener("mouseout", (e) => {
    if (target && !target.contains(e.relatedTarget as Node)) hide();
  });
  for (const ev of ["mousedown", "wheel", "keydown", "blur"]) window.addEventListener(ev, hide, true);
}
