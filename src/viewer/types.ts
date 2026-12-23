import type { Entry } from "../api";

/** 각 형식별 뷰어가 구현하는 인터페이스 */
export interface SubViewer {
  destroy(): void;
  /** 키 입력을 먼저 받는다. 처리했으면 true */
  key?(e: KeyboardEvent): boolean;
  /** 상태 표시줄에 보여줄 추가 정보 */
  status?(): string;
  /** 편집 모드로 (글 파일) */
  edit?(): void;
  /** 편집 중인가 */
  readonly editing?: boolean;
  /** 키를 먼저 받아야 하는 상태인가 (CSV 표에서 칸을 고른 상태 등) */
  readonly capturing?: boolean;
  /** 저장 안 한 변경이 있는가 */
  readonly dirty?: boolean;
  /** 이미지 뷰어만: 확대/회전 조작 */
  zoom?: ZoomControls;
}

export interface ZoomControls {
  zoomBy(factor: number): void;
  fit(): void;
  actual(): void;
  rotate(deg: number): void;
  readonly scale: number;
}

export interface ViewerContext {
  entry: Entry;
  stage: HTMLElement;
  /** 상태가 바뀌었을 때(확대율 등) 호출 */
  changed(): void;
  /** 다른 파일로 이동 (마크다운 링크 등) */
  openPath(path: string): void;
  next(): void;
  prev(): void;
}
