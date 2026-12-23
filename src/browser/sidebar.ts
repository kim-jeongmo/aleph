// 왼쪽 사이드바: 즐겨찾기 + 드라이브 폴더 트리

import { api, type Place } from "../api";
import { icon } from "../icons";
import { t } from "../i18n";
import { formatSize, h } from "../util";
import { settings } from "../settings";

const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

class TreeNode {
  el: HTMLElement;
  row: HTMLElement;
  kids: HTMLElement;
  children: TreeNode[] | null = null;
  expanded = false;

  constructor(public name: string, public path: string, public depth: number, ic: string, private tree: Sidebar) {
    this.row = h("div", { class: "trow", style: { paddingLeft: `${6 + depth * 14}px` }, title: path });
    this.row.innerHTML = `<span class="chev">${icon("chevron", 12)}</span>${icon(ic, 18)}<span class="tlabel"></span>`;
    this.row.querySelector(".tlabel")!.textContent = name;
    this.kids = h("div", { class: "tkids" });
    this.el = h("div", { class: "tnode" }, this.row, this.kids);
    this.row.querySelector(".chev")!.addEventListener("click", (e) => { e.stopPropagation(); this.toggle(); });
    this.row.addEventListener("click", () => tree.events.navigate(this.path));
    this.row.addEventListener("dblclick", () => this.toggle());
  }

  async load() {
    if (this.children) return;
    try {
      const dirs = await api.listSubdirs(this.path, settings.showHidden);
      dirs.sort((a, b) => a.name.localeCompare(b.name, "ko", { numeric: true }));
      this.children = dirs.map((d) => new TreeNode(d.name, d.path, this.depth + 1, "folder", this.tree));
      this.kids.replaceChildren(...this.children.map((c) => c.el));
      if (!this.children.length) this.el.classList.add("leaf");
    } catch {
      this.children = [];
      this.el.classList.add("leaf");
    }
  }

  async toggle(force?: boolean) {
    const want = force ?? !this.expanded;
    if (want) await this.load();
    this.expanded = want;
    this.el.classList.toggle("open", want);
  }
}

export interface SidebarEvents { navigate(path: string): void }

export class Sidebar {
  private placesEl: HTMLElement;
  private treeEl: HTMLElement;
  private roots: TreeNode[] = [];
  private active: HTMLElement | null = null;
  private places: Place[] = [];
  private ready: Promise<void> | null = null;

  constructor(root: HTMLElement, public events: SidebarEvents) {
    this.placesEl = h("div", { class: "side-section" });
    this.treeEl = h("div", { class: "side-section tree" });
    root.append(
      h("div", { class: "side-title", text: t.places }), this.placesEl,
      h("div", { class: "side-title", text: t.thisPc }), this.treeEl,
    );
  }

  init(): Promise<void> {
    this.ready = this.load();
    return this.ready;
  }

  private async load() {
    this.places = await api.listPlaces();
    this.placesEl.replaceChildren();
    for (const p of this.places.filter((p) => !p.is_drive)) {
      const label = (t as any)[p.name] ?? p.name;
      const row = h("div", { class: "trow place", title: p.path, "data-path": p.path, "data-place": p.name });
      row.innerHTML = `${icon(p.name, 18)}<span class="tlabel"></span>`;
      row.querySelector(".tlabel")!.textContent = label;
      row.onclick = () => this.events.navigate(p.path);
      this.placesEl.append(row);
    }
    this.roots = this.places.filter((p) => p.is_drive).map((p) => {
      const node = new TreeNode(p.name, p.path, 0, p.icon, this);
      if (p.total && p.free != null) {
        // 드라이브 용량 막대
        const used = 1 - p.free / p.total;
        node.row.classList.add("drive-row");
        const label = node.row.querySelector(".tlabel")!;
        const wrap = h("span", { class: "drive-info" });
        label.replaceWith(wrap);
        wrap.append(label, h("span", { class: `cap${used > 0.9 ? " full" : ""}` }, h("span", { class: "cap-used", style: { width: `${(used * 100).toFixed(1)}%` } })));
        node.row.title = `${p.path}\n${t.driveFree(formatSize(p.free), formatSize(p.total))}`;
      }
      return node;
    });
    this.treeEl.replaceChildren(...this.roots.map((r) => r.el));
  }

  /** 현재 폴더를 트리에서 펼쳐 보여준다 */
  async reveal(path: string) {
    await this.ready?.catch(() => {});
    const target = norm(path);
    this.active?.classList.remove("active");
    this.active = null;

    const place = this.placesEl.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    if (place) { place.classList.add("active"); this.active = place; }

    let node = this.roots.find((r) => target === norm(r.path) || target.startsWith(norm(r.path) + "\\") || target.startsWith(norm(r.path) + "/"));
    if (!node) return;
    while (node && norm(node.path) !== target) {
      await node.toggle(true);
      const nextNode: TreeNode | undefined = node.children?.find((c) => {
        const np = norm(c.path);
        return target === np || target.startsWith(np + "\\") || target.startsWith(np + "/");
      });
      if (!nextNode) break;
      node = nextNode;
    }
    if (node && !place) {
      node.row.classList.add("active");
      this.active = node.row;
      node.row.scrollIntoView({ block: "nearest" });
    }
  }

  async reload() {
    await this.init();
  }
}
