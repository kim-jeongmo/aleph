// 3D 모델 뷰어 (three.js, MIT): GLB/GLTF · OBJ(+MTL) · STL · PLY · FBX · 3MF · DAE
// three.js는 3D 파일을 열 때만 불러온다 (평소 앱 시작은 가볍게)

import { fileUrl } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { escapeHtml, h } from "../util";
import type { SubViewer, ViewerContext } from "./types";

type Three = typeof import("three");

function tool(ic: string, label: string, onclick: () => void, on = false) {
  const b = h("button", { class: `tool${on ? " on" : ""}`, title: label, onclick });
  b.innerHTML = `${icon(ic, 16)}<span>${escapeHtml(label)}</span>`;
  return b;
}

const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

export class ModelViewer implements SubViewer {
  private el: HTMLElement;
  private canvasHost: HTMLElement;
  private infoEl: HTMLElement;
  private dead = false;
  private cleanup: (() => void)[] = [];
  private api: {
    reset(): void; setWire(v: boolean): void; setGrid(v: boolean): void; setSpin(v: boolean): void;
  } | null = null;
  private wire = false;
  private grid = true;
  private spin = false;

  constructor(private ctx: ViewerContext) {
    this.canvasHost = h("div", { class: "model-canvas" }, h("div", { class: "loading-spin" }));
    this.infoEl = h("div", { class: "model-info" });
    const wireBtn = tool("wireframe", t.wireframe, () => { this.wire = !this.wire; wireBtn.classList.toggle("on", this.wire); this.api?.setWire(this.wire); });
    const gridBtn = tool("floorGrid", t.floorGrid, () => { this.grid = !this.grid; gridBtn.classList.toggle("on", this.grid); this.api?.setGrid(this.grid); }, true);
    const spinBtn = tool("rotate3d", t.autoRotate, () => { this.spin = !this.spin; spinBtn.classList.toggle("on", this.spin); this.api?.setSpin(this.spin); });
    const resetBtn = tool("resetView", t.resetView, () => this.api?.reset());
    resetBtn.title = `${t.resetView} (0)`;
    this.el = h("div", { class: "doc-stage model-stage" },
      h("div", { class: "doc-tools" }, wireBtn, gridBtn, spinBtn, resetBtn),
      this.canvasHost, this.infoEl);
    ctx.stage.append(this.el);
    this.start().catch((e) => {
      if (this.dead) return;
      console.error(e);
      this.canvasHost.replaceChildren(h("div", { class: "empty-msg" },
        h("div", { class: "empty-ic", html: icon("model", 44) }),
        h("div", { class: "empty-title", text: t.loadFailed }),
        h("div", { class: "empty-sub", text: String(e?.message ?? e) })));
    });
  }

  private async start() {
    const THREE: Three = await import("three");
    const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
    const { RoomEnvironment } = await import("three/examples/jsm/environments/RoomEnvironment.js");
    if (this.dead) return;

    const e = this.ctx.entry;
    const url = fileUrl(e.path);
    const object = await this.load(THREE, e.ext, url);
    if (this.dead) return;
    // 법선(면 방향)이 없는 모델은 계산해서 매끄럽게
    object.traverse((o: any) => {
      if (o.isMesh && o.geometry?.attributes?.position && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    });

    // 장면
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 0.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    scene.add(object);

    // 크기에 맞춰 가운데로, 바닥에 올려놓기
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    object.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));
    const radius = Math.max(size.length() / 2, 1e-6);

    const grid = new THREE.GridHelper(radius * 4, 20, 0x888888, 0x888888);
    (grid.material as any).opacity = 0.25;
    (grid.material as any).transparent = true;
    scene.add(grid);

    const camera = new THREE.PerspectiveCamera(40, 1, radius / 100, radius * 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.autoRotateSpeed = 2;
    const home = () => {
      const target = new THREE.Vector3(0, size.y / 2, 0);
      camera.position.copy(target).add(new THREE.Vector3(1, 0.7, 1.2).normalize().multiplyScalar(radius * 2.6));
      controls.target.copy(target);
      controls.update();
    };
    home();

    this.canvasHost.replaceChildren(renderer.domElement);
    const resize = () => {
      const w = this.canvasHost.clientWidth, hh = this.canvasHost.clientHeight;
      if (!w || !hh) return;
      renderer.setSize(w, hh, false);
      camera.aspect = w / hh;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(this.canvasHost);
    resize();

    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    // 정보: 크기 · 정점 · 면
    let verts = 0, tris = 0;
    object.traverse((o: any) => {
      const g = o.geometry;
      if (!g?.attributes?.position) return;
      verts += g.attributes.position.count;
      if (o.isMesh) tris += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    });
    this.infoEl.innerHTML = "";
    this.infoEl.append(
      h("span", { text: `${t.modelSize} ${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)}` }),
      h("span", { text: `${t.vertices} ${Math.round(verts).toLocaleString()}` }),
      tris ? h("span", { text: `${t.triangles} ${Math.round(tris).toLocaleString()}` }) : "",
    );

    this.api = {
      reset: home,
      setWire: (v) => object.traverse((o: any) => {
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        mats.forEach((m: any) => { if ("wireframe" in m) m.wireframe = v; });
      }),
      setGrid: (v) => { grid.visible = v; },
      setSpin: (v) => { controls.autoRotate = v; },
    };
    this.cleanup.push(() => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      object.traverse((o: any) => {
        o.geometry?.dispose?.();
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        mats.forEach((m: any) => { Object.values(m).forEach((v: any) => v?.isTexture && v.dispose()); m.dispose?.(); });
      });
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    });
    this.ctx.changed();
  }

  /** 형식별 로더 */
  private async load(THREE: Three, ext: string, url: string): Promise<import("three").Object3D> {
    // 색이 없는 형식(STL·PLY)에 쓰는 기본 재질
    const plain = (geo: import("three").BufferGeometry) => {
      geo.computeVertexNormals();
      const hasColor = !!geo.getAttribute("color");
      return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: hasColor ? 0xffffff : 0xb8bcc4, vertexColors: hasColor, metalness: 0.1, roughness: 0.55 }));
    };
    switch (ext) {
      case "glb": case "gltf": {
        const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
        return (await new GLTFLoader().loadAsync(url)).scene;
      }
      case "obj": {
        const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
        const loader = new OBJLoader();
        // 같은 이름의 .mtl이 있으면 재질도 쓴다
        let hasMtl = false;
        try {
          const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
          const mtl = await new MTLLoader().loadAsync(url.replace(/\.obj$/i, ".mtl"));
          mtl.preload();
          loader.setMaterials(mtl);
          hasMtl = true;
        } catch { /* 재질 파일 없음 */ }
        const obj = await loader.loadAsync(url);
        if (!hasMtl) {
          // 재질이 없으면 STL처럼 차분한 회색으로 (기본 흰색은 너무 밝다)
          const mat = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, metalness: 0.1, roughness: 0.55 });
          obj.traverse((o: any) => { if (o.isMesh) o.material = mat; });
        }
        return obj;
      }
      case "stl": {
        const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
        return plain(await new STLLoader().loadAsync(url));
      }
      case "ply": {
        const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
        const geo = await new PLYLoader().loadAsync(url);
        // 면이 없는 점구름
        if (!geo.index && geo.getAttribute("position").count && !geo.getAttribute("normal")) {
          const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.01, vertexColors: !!geo.getAttribute("color"), color: 0xffffff, sizeAttenuation: true }));
          return pts;
        }
        return plain(geo);
      }
      case "fbx": {
        const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
        return new FBXLoader().loadAsync(url);
      }
      case "3mf": {
        const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
        const g = await new ThreeMFLoader().loadAsync(url);
        g.rotation.x = -Math.PI / 2; // 3MF는 Z가 위
        return g;
      }
      case "dae": {
        const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
        const c = await new ColladaLoader().loadAsync(url);
        if (!c) throw new Error(t.loadFailed);
        return c.scene;
      }
    }
    throw new Error(t.unknownType);
  }

  key(e: KeyboardEvent): boolean {
    if (e.key === "0" || e.key === "Home") { this.api?.reset(); return true; }
    return false;
  }

  status() {
    return this.ctx.entry.ext.toUpperCase();
  }

  destroy() {
    this.dead = true;
    this.cleanup.forEach((f) => f());
    this.el.remove();
  }
}
