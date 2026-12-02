import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  prepareCanvasScriptCommands,
  prepareLegacyCanvasStrokes,
  type CanvasScriptCommand,
  type CanvasScriptStroke,
} from "./canvas-script-commands";

type CanvasViewport = { x: number; y: number; width: number; height: number };
type DrawOptions = { animate: boolean; durationMs?: number };
type DrawStatus = "completed" | "cancelled";
type DrawResult = { status: DrawStatus; elementIds: string[] };
type PreparedDrawing = ReturnType<typeof prepareCanvasScriptCommands>;

export type CanvasScriptApi = {
  getViewport(): CanvasViewport;
  draw(commands: readonly CanvasScriptCommand[], options: DrawOptions): Promise<DrawResult>;
  drawStroke(stroke: CanvasScriptStroke): string;
  drawStrokes(strokes: readonly CanvasScriptStroke[]): string[];
  setDrawQueue(strokes: readonly CanvasScriptStroke[], options?: Partial<DrawOptions>): Promise<DrawStatus>;
  cancelDrawQueue(): void;
};

declare global {
  interface Window {
    zestSendCanvas?: CanvasScriptApi;
  }
}

const intervalMs = 100;
const maxPlaybackBatch = 32;

type DrawJob = {
  elements: readonly OrderedExcalidrawElement[];
  options: Required<DrawOptions>;
  startedAt: number;
  submitted: number;
  timer?: number;
  resolve: (result: DrawResult) => void;
  reject: (reason: unknown) => void;
};

function playbackOptions(input: unknown, pointCount: number, elementCount: number, legacy: boolean): Required<DrawOptions> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Expected drawing options.");
  const options = input as Partial<DrawOptions>;
  const animate = options.animate === undefined && legacy ? true : options.animate;
  if (typeof animate !== "boolean") throw new TypeError("animate must be a boolean.");
  const defaultDuration = Math.min(12_000, Math.max(600, (Math.max(pointCount, elementCount) - 1) * 24));
  const durationMs = options.durationMs === undefined ? defaultDuration : options.durationMs;
  if ((animate || !legacy) && (!Number.isFinite(durationMs) || durationMs <= 0)) {
    throw new RangeError("durationMs must be a positive finite number.");
  }
  return { animate, durationMs: animate ? durationMs : 0 };
}

export function installCanvasScriptApi({ editor, commitScene, getSurface, isVisible, isSessionActive }: {
  editor: ExcalidrawImperativeAPI;
  commitScene: ExcalidrawImperativeAPI["updateScene"];
  getSurface: () => HTMLElement | null;
  isVisible: () => boolean;
  isSessionActive: () => boolean;
}) {
  let job: DrawJob | undefined;

  function isActive() {
    return window.zestSendCanvas === script && isSessionActive();
  }

  function assertActive() {
    if (!isActive()) throw new Error("This canvas is no longer active. Open the board and use window.zestSendCanvas again.");
  }

  function getViewport(): CanvasViewport {
    assertActive();
    const surface = getSurface();
    const { scrollX, scrollY, zoom, isLoading } = editor.getAppState();
    if (!isVisible() || !surface?.isConnected || isLoading) throw new Error("Open the canvas before starting a drawing.");
    const { width, height } = surface.getBoundingClientRect();
    if (!width || !height) throw new Error("The canvas viewport is still loading.");
    return { x: -scrollX, y: -scrollY, width: width / zoom.value, height: height / zoom.value };
  }

  function append(elements: readonly OrderedExcalidrawElement[]) {
    if (!elements.length) return;
    commitScene({
      elements: [...editor.getSceneElementsIncludingDeleted(), ...elements.map((element) => ({ ...element, index: null }))],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }

  function release(current: DrawJob) {
    if (current.timer !== undefined) window.clearTimeout(current.timer);
    if (job === current) job = undefined;
  }

  function complete(current: DrawJob, status: DrawStatus) {
    release(current);
    current.resolve({ status, elementIds: current.elements.slice(0, current.submitted).map((element) => element.id) });
  }

  function stop() {
    if (job) complete(job, "cancelled");
  }

  function run(current: DrawJob) {
    if (job !== current) return;
    if (!isActive()) {
      complete(current, "cancelled");
      return;
    }

    const state = editor.getAppState();
    const editing = isVisible() && (state.newElement || state.multiElement || state.editingTextElement
      || state.editingLinearElement || state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating);
    try {
      if (!editing) {
        const { elements, options, startedAt, submitted } = current;
        const target = options.animate
          ? Math.min(elements.length, Math.floor((performance.now() - startedAt) / options.durationMs * elements.length))
          : elements.length;
        const end = options.animate ? Math.min(target, submitted + maxPlaybackBatch) : target;
        if (end > submitted) {
          append(elements.slice(submitted, end));
          current.submitted = end;
        }
        if (current.submitted === elements.length) {
          complete(current, "completed");
          return;
        }
      }
      current.timer = window.setTimeout(() => run(current), intervalMs);
    } catch (error) {
      release(current);
      current.reject(error);
    }
  }

  function start(drawing: PreparedDrawing, input: unknown, legacy: boolean): Promise<DrawResult> {
    const options = playbackOptions(input, drawing.pointCount, drawing.elements.length, legacy);
    stop();
    if (!drawing.elements.length) return Promise.resolve({ status: "completed", elementIds: [] });
    return new Promise((resolve, reject) => {
      const current: DrawJob = { elements: drawing.elements, options, startedAt: performance.now(), submitted: 0, resolve, reject };
      job = current;
      run(current);
    });
  }

  function drawStrokes(strokes: readonly CanvasScriptStroke[]): string[] {
    getViewport();
    const { elements } = prepareLegacyCanvasStrokes(strokes);
    append(elements);
    return elements.map((element) => element.id);
  }

  const script = Object.freeze<CanvasScriptApi>({
    getViewport,
    async draw(commands, options) {
      getViewport();
      return start(prepareCanvasScriptCommands(commands), options, false);
    },
    drawStroke(stroke) {
      return drawStrokes([stroke])[0]!;
    },
    drawStrokes,
    setDrawQueue(strokes, options = {}) {
      getViewport();
      return start(prepareLegacyCanvasStrokes(strokes), options, true).then(({ status }) => status);
    },
    cancelDrawQueue() {
      assertActive();
      stop();
    },
  });

  window.zestSendCanvas = script;
  return {
    stop,
    dispose() {
      stop();
      if (window.zestSendCanvas === script) delete window.zestSendCanvas;
    },
  };
}
