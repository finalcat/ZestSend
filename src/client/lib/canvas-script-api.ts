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
};

declare global {
  interface Window {
    zestSendCanvas?: CanvasScriptApi;
  }
}

// The collaboration provider sends each Yjs transaction as one data-channel message.
const maxBatchStrokes = 64;
const maxBatchPoints = 1_024;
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
    if (!Array.isArray(input)) throw new TypeError("drawStrokes expects an array of strokes.");
    if (input.length > maxBatchStrokes) throw new RangeError(`Draw at most ${maxBatchStrokes} strokes per call.`);

    const prepared: ReturnType<typeof createCanvasStroke>[] = [];
    let pointCount = 0;
    for (const [strokeIndex, item] of input.entries()) {
      if (!Array.isArray(item?.points) || !item.points.length) {
        throw new TypeError(`Stroke ${strokeIndex} must include at least one point.`);
      }
      pointCount += item.points.length;
      if (pointCount > maxBatchPoints) throw new RangeError(`Draw at most ${maxBatchPoints} points per call.`);

      const color = item.color === undefined ? "#38BDF8" : typeof item.color === "string" && normalizeCanvasColor(item.color);
      if (!color) throw new TypeError(`Stroke ${strokeIndex} color must have six hex digits.`);
      const size = item.size === undefined ? 4 : item.size;
      if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(size * 10)) {
        throw new TypeError(`Stroke ${strokeIndex} size must be a positive finite number.`);
      }

      const coordinates: number[] = [];
      for (const [pointIndex, point] of item.points.entries()) {
        const { x, y } = point ?? {};
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new TypeError(`Stroke ${strokeIndex}, point ${pointIndex} must have finite x and y coordinates.`);
        }
        coordinates.push(x, y);
        // Repeating the interior vertices preserves straight edges in the existing smooth stroke renderer.
        if (pointIndex > 0 && pointIndex < item.points.length - 1) coordinates.push(x, y);
      }
      prepared.push(createCanvasStroke(doc.clientID, color, size, coordinates));
    }

    if (!prepared.length) return [];
    ensureActive();
    doc.transact(() => strokes.push(prepared.map(({ stroke }) => stroke)));
    onFeatureUsed();
    return prepared.map(({ id }) => id);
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
  });
  window.zestSendCanvas = api;
  return () => {
    if (window.zestSendCanvas === api) delete window.zestSendCanvas;
  };
}
