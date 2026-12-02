import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawFreeDrawElement, Ordered } from "@excalidraw/excalidraw/element/types";

import { createArtBrushMetadata, type ArtBrushPoint, type ArtBrushSettings } from "./art-brush";

export function getCanvasPointGeometry(scenePoints: readonly ArtBrushPoint[]) {
  const [x, y] = scenePoints[0]!;
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  const points = scenePoints.map(([pointX, pointY]) => {
    const dx = pointX - x;
    const dy = pointY - y;
    minX = Math.min(minX, dx);
    minY = Math.min(minY, dy);
    maxX = Math.max(maxX, dx);
    maxY = Math.max(maxY, dy);
    return [dx, dy] as ExcalidrawFreeDrawElement["points"][number];
  });
  return { x, y, width: maxX - minX, height: maxY - minY, points };
}

type CanvasStrokeStyle = Pick<ArtBrushSettings, "color" | "width" | "opacity">;

export function createCanvasFreedraw(
  scenePoints: readonly ArtBrushPoint[],
  pressures: readonly number[],
  style: CanvasStrokeStyle | ArtBrushSettings,
): Ordered<ExcalidrawFreeDrawElement> {
  if (scenePoints.length === 1) {
    // Excalidraw requires two points to keep a freedraw dot.
    const [x, y] = scenePoints[0]!;
    scenePoints = [scenePoints[0]!, [x + 1e-4, y + 1e-4]];
    pressures = [pressures[0]!, pressures[0]!];
  }
  const { points, ...geometry } = getCanvasPointGeometry(scenePoints);
  const [base] = convertToExcalidrawElements([{
    type: "rectangle",
    ...geometry,
    strokeColor: style.color,
    strokeWidth: style.width,
    opacity: style.opacity,
    roughness: 0,
  }]);
  return {
    ...base!,
    ...geometry,
    type: "freedraw",
    points,
    pressures,
    simulatePressure: false,
    lastCommittedPoint: points.at(-1) ?? null,
    customData: "preset" in style ? createArtBrushMetadata(style) : undefined,
  };
}
