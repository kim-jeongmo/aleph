// 오픈 소스 라이선스 화면: 앱에 들어간 구성 요소와 라이선스 원문
// 목록은 빌드 때 scripts/gen-licenses.mjs가 public/licenses.json으로 만든다 (열 때만 불러온다)

import { api } from "../api";
import { lang, t } from "../i18n";
import { icon } from "../icons";
import { h } from "../util";
import { modal } from "./overlay";

interface Item { name: string; version: string; license: string; url: string; authors?: string; note?: string; texts: number[] }
interface Data { items: Item[]; texts: string[] }

let cache: Promise<Data> | null = null;
const load = () => (cache ??= fetch("/licenses.json").then((r) => r.json() as Promise<Data>));

export async function openLicenses() {
  const search = h("input", { class: "input oss-search", type: "search", placeholder: t.ossSearch, spellcheck: false }) as HTMLInputElement;
  const count = h("span", { class: "oss-count" });
  const list = h("div", { class: "oss-list" });
  const m = modal(h("div", { class: "oss" },
    h("div", { class: "modal-title", text: t.ossLicenses }),
    h("div", { class: "oss-bar" }, h("label", { class: "oss-find", html: icon("search", 16) }, search), count),
    list,
    h("div", { class: "modal-actions" }, h("button", { class: "btn primary", text: t.close, onclick: () => m.close() })),
  ), { wide: true, className: "oss-modal" });

  const data = await load().catch(() => null);
  if (!data) { list.append(h("div", { class: "oss-empty", text: t.ossEmpty })); return; }

  const rows = data.items.map((it) => {
    const row = h("div", { class: "oss-item" });
    const head = h("button", { class: "oss-head" },
      h("span", { class: "oss-chev", html: icon("chevron", 14) }),
      h("span", { class: "oss-name", text: it.name }),
      h("span", { class: "oss-ver", text: it.version }),
      h("span", { class: "oss-lic", text: it.license }),
    );
    let body: HTMLElement | null = null;
    head.onclick = () => {
      if (!body) {
        // 펼칠 때만 원문을 그린다 (수백 개라서)
        const site = h("button", { class: "link oss-site", html: `${icon("external", 14)}<span>${t.ossSite}</span>`, onclick: () => api.openExternal(it.url) });
        body = h("div", { class: "oss-body" },
          h("div", { class: "oss-meta" }, h("span", { text: it.url }), site),
          it.note ? h("div", { class: "oss-note", text: it.note }) : "",
          ...it.texts.map((i) => h("pre", { class: "oss-text", text: data.texts[i] })),
        );
        row.append(body);
      }
      row.classList.toggle("open");
    };
    row.append(head);
    list.append(row);
    return { row, key: `${it.name} ${it.license}`.toLowerCase() };
  });

  const fmt = (n: number) => n.toLocaleString(lang);
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    let n = 0;
    for (const r of rows) {
      const on = !q || r.key.includes(q);
      r.row.hidden = !on;
      if (on) n++;
    }
    count.textContent = t.ossCount(fmt(n));
    list.classList.toggle("none", n === 0);
    list.dataset.empty = t.ossEmpty;
  };
  search.addEventListener("input", filter);
  filter();
  search.focus();
}
