import * as Y from "yjs";

type CanvasPoint = { x: number; y: number };

export type CanvasScriptStroke = {
  points: CanvasPoint[];
  color?: string;
  size?: number;
};

export type CanvasScriptApi = {
  getViewport(): { x: number; y: number; width: number; height: number };
  drawStroke(stroke: CanvasScriptStroke): string;
  drawStrokes(strokes: CanvasScriptStroke[]): string[];
  setDrawQueue(strokes: CanvasScriptStroke[], options?: DrawQueueOptions): Promise<DrawQueueResult>;
  cancelDrawQueue(): void;
};

type DrawQueueResult = "completed" | "cancelled";
type DrawQueueOptions = { animate?: boolean; durationMs?: number };
type PreparedStroke = Required<CanvasScriptStroke>;

declare global {
  interface Window {
    zestSendCanvas?: CanvasScriptApi;
  }
}

// The collaboration provider sends each Yjs transaction as one data-channel message.
const maxBatchStrokes = 64;
const maxBatchPoints = 1_024;
const maxPlaybackFrameMs = 50;
const cancelQueueByDoc = new WeakMap<Y.Doc, () => void>();
let nextStrokeId = 0;

export function normalizeCanvasColor(value: string): string | null {
  const trimmed = value.trim();
  const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  return /^#[\da-f]{6}$/i.test(candidate) ? candidate.toUpperCase() : null;
}

export function createCanvasStroke(author: number, color: string, size: number, coordinates: number[] = []) {
  const id = `${author}-${Date.now()}-${++nextStrokeId}`;
  const points = new Y.Array<number>();
  if (coordinates.length) points.push(coordinates);
  const stroke = new Y.Map<unknown>(Object.entries({ author, color, deleted: false, id, points, size }));
  return { id, points, stroke };
}

function prepareStrokes(input: CanvasScriptStroke[], limitBatch: boolean) {
  if (!Array.isArray(input)) throw new TypeError("Expected an array of strokes.");
  if (limitBatch && input.length > maxBatchStrokes) throw new RangeError(`Draw at most ${maxBatchStrokes} strokes per call.`);

  let pointCount = 0;
  const prepared: PreparedStroke[] = [];
  for (const [strokeIndex, item] of input.entries()) {
    if (!Array.isArray(item?.points) || !item.points.length) {
      throw new TypeError(`Stroke ${strokeIndex} must include at least one point.`);
    }
    pointCount += item.points.length;
    if (limitBatch && pointCount > maxBatchPoints) throw new RangeError(`Draw at most ${maxBatchPoints} points per call.`);

    const color = item.color === undefined ? "#38BDF8" : typeof item.color === "string" && normalizeCanvasColor(item.color);
    if (!color) throw new TypeError(`Stroke ${strokeIndex} color must have six hex digits.`);
    const size = item.size === undefined ? 4 : item.size;
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(size * 10)) {
      throw new TypeError(`Stroke ${strokeIndex} size must be a positive finite number.`);
    }

    const points: CanvasPoint[] = [];
    for (const [pointIndex, point] of item.points.entries()) {
      const { x, y } = point ?? {};
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new TypeError(`Stroke ${strokeIndex}, point ${pointIndex} must have finite x and y coordinates.`);
      }
      points.push({ x, y });
    }
    prepared.push({ color, points, size });
  }
  return { prepared, pointCount };
}

function appendVertex(coordinates: number[], points: CanvasPoint[], index: number) {
  const { x, y } = points[index]!;
  coordinates.push(x, y);
  // Repeating the interior vertices preserves sharp corners in the smooth stroke renderer.
  if (index > 0 && index < points.length - 1) coordinates.push(x, y);
}

export function cancelCanvasDrawQueue(doc: Y.Doc): void {
  cancelQueueByDoc.get(doc)?.();
}

function runDrawQueue(
  doc: Y.Doc,
  strokes: Y.Array<Y.Map<unknown>>,
  queue: PreparedStroke[],
  pointCount: number,
  durationMs: number,
  onFeatureUsed: () => void,
): Promise<DrawQueueResult> {
  return new Promise((resolve) => {
    let frame: number | undefined;
    let previousTimestamp: number | undefined;
    let elapsed = 0;
    let drawnPoints = 0;
    let strokeIndex = 0;
    let pointIndex = 0;
    let activeStroke: ReturnType<typeof createCanvasStroke> | null = null;

    const finish = (result: DrawQueueResult) => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      doc.off("destroy", cancel);
      cancelQueueByDoc.delete(doc);
      resolve(result);
    };
    const cancel = () => finish("cancelled");

    const drawProgress = (progress: number) => {
      const targetCount = Math.floor(progress) + 1;
      const framePointLimit = drawnPoints + maxBatchPoints;
      const firstFrame = drawnPoints === 0;

      doc.transact(() => {
        let startedStrokes = 0;
        while (drawnPoints < targetCount && drawnPoints < framePointLimit && startedStrokes < maxBatchStrokes) {
          const { color, points, size } = queue[strokeIndex]!;
          const coordinates: number[] = [];
          appendVertex(coordinates, points, pointIndex);
          if (!activeStroke) {
            activeStroke = createCanvasStroke(doc.clientID, color, size, coordinates);
            strokes.push([activeStroke.stroke]);
            startedStrokes += 1;
          } else if (!activeStroke.stroke.get("deleted")) {
            activeStroke.points.push(coordinates);
          }

          drawnPoints += 1;
          pointIndex += 1;
          if (pointIndex === points.length) {
            strokeIndex += 1;
            pointIndex = 0;
            activeStroke = null;
          }
        }

        const fraction = progress - Math.floor(progress);
        if (activeStroke && drawnPoints === targetCount && fraction && !activeStroke.stroke.get("deleted")) {
          const { points } = queue[strokeIndex]!;
          const from = points[pointIndex - 1]!;
          const to = points[pointIndex]!;
          if (from.x !== to.x || from.y !== to.y) {
            activeStroke.points.push([
              (1 - fraction) * from.x + fraction * to.x,
              (1 - fraction) * from.y + fraction * to.y,
            ]);
          }
        }
      });

      if (firstFrame) onFeatureUsed();
    };

    const drawFrame = (timestamp: number) => {
      frame = undefined;
      // Keep the replay visible after a suspended tab or a slow frame.
      elapsed += Math.min(timestamp - (previousTimestamp ?? timestamp), maxPlaybackFrameMs);
      previousTimestamp = timestamp;
      drawProgress(Math.min(elapsed / durationMs, 1) * (pointCount - 1));
      if (cancelQueueByDoc.get(doc) !== cancel) return;
      if (drawnPoints === pointCount) finish("completed");
      else frame = window.requestAnimationFrame(drawFrame);
    };

    cancelQueueByDoc.set(doc, cancel);
    doc.on("destroy", cancel);
    if (durationMs > 0) {
      frame = window.requestAnimationFrame(drawFrame);
    } else {
      // Draw the complete queue now, with the same limit per collaboration update.
      while (drawnPoints < pointCount && cancelQueueByDoc.get(doc) === cancel) {
        drawProgress(pointCount - 1);
      }
      if (cancelQueueByDoc.get(doc) === cancel) finish("completed");
    }
  });
}

export function installCanvasScriptApi(
  doc: Y.Doc,
  strokes: Y.Array<Y.Map<unknown>>,
  surface: SVGSVGElement,
  onFeatureUsed: () => void,
): () => void {
  function ensureActive() {
    if (window.zestSendCanvas !== api || doc.isDestroyed) {
      throw new Error("This canvas is no longer active. Open the Canvas and use window.zestSendCanvas again.");
    }
  }

  function drawStrokes(input: CanvasScriptStroke[]): string[] {
    ensureActive();
    const { prepared } = prepareStrokes(input, true);
    if (!prepared.length) return [];
    ensureActive();
    const created = prepared.map(({ color, points, size }) => {
      const coordinates: number[] = [];
      points.forEach((_, index) => appendVertex(coordinates, points, index));
      return createCanvasStroke(doc.clientID, color, size, coordinates);
    });
    doc.transact(() => strokes.push(created.map(({ stroke }) => stroke)));
    onFeatureUsed();
    return created.map(({ id }) => id);
  }

  const api: CanvasScriptApi = Object.freeze({
    getViewport() {
      ensureActive();
      const { x, y, width, height } = surface.viewBox.baseVal;
      return { x, y, width, height };
    },
    drawStroke(stroke: CanvasScriptStroke) {
      return drawStrokes([stroke])[0]!;
    },
    drawStrokes,
    setDrawQueue(input: CanvasScriptStroke[], options: DrawQueueOptions = {}) {
      ensureActive();
      const { prepared, pointCount } = prepareStrokes(input, false);
      const { animate = true, durationMs = Math.min(12_000, Math.max(600, (pointCount - 1) * 24)) } = options;
      if (typeof animate !== "boolean") throw new TypeError("animate must be a boolean.");
      if (animate && (!Number.isFinite(durationMs) || durationMs <= 0)) {
        throw new RangeError("durationMs must be a positive finite number.");
      }
      ensureActive();
      cancelCanvasDrawQueue(doc);
      if (!pointCount) return Promise.resolve("completed" as const);
      return runDrawQueue(doc, strokes, prepared, pointCount, animate ? durationMs : 0, onFeatureUsed);
    },
    cancelDrawQueue() {
      ensureActive();
      cancelCanvasDrawQueue(doc);
    },
  });
  window.zestSendCanvas = api;
  return () => {
    if (window.zestSendCanvas === api) delete window.zestSendCanvas;
  };
}
