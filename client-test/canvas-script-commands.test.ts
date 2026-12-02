import { beforeEach, describe, expect, it, vi } from "vitest";

const { convert } = vi.hoisted(() => ({
  convert: vi.fn((skeletons: Record<string, unknown>[]) => skeletons.map((skeleton) => ({ ...skeleton, index: "a0" }))),
}));
vi.mock("@excalidraw/excalidraw", () => ({ convertToExcalidrawElements: convert }));

import { ART_BRUSH_WIDTH_SCALE } from "../src/client/lib/art-brush";
import { prepareCanvasScriptCommands, prepareLegacyCanvasStrokes } from "../src/client/lib/canvas-script-commands";

describe("canvas script commands", () => {
  beforeEach(() => { convert.mockClear(); });

  it("validates all commands before constructing any elements", () => {
    expect(() => prepareCanvasScriptCommands([
      { type: "rectangle", x: 0, y: 0, width: 20, height: 10 },
      { type: "text", x: 0, y: 0, text: "有效", fontSize: Infinity },
    ])).toThrow(/Command 2: fontSize/);
    expect(() => prepareCanvasScriptCommands([, { type: "stroke", points: [{ x: 0, y: 0 }] }]))
      .toThrow(/Command 1/);
    expect(convert).not.toHaveBeenCalled();
  });

  it("checks both limits and rejects art-only controls on a native stroke", () => {
    const point = { x: 0, y: 0 };
    expect(() => prepareCanvasScriptCommands(Array(2_001).fill({ type: "stroke", points: [point] })))
      .toThrow(/Command 2001: .*2000 elements/);
    expect(() => prepareCanvasScriptCommands([{ type: "stroke", points: Array(32_001).fill(point) }]))
      .toThrow(/Command 1: .*32000 points/);
    expect(() => prepareCanvasScriptCommands(Array(33).fill({ type: "text", ...point, text: "文".repeat(4_000) })))
      .toThrow(/Command 33: .*128000 text characters/);
    expect(() => prepareCanvasScriptCommands([{ type: "stroke", points: [point], hardness: 50 }]))
      .toThrow(/art brush/);
    expect(convert).not.toHaveBeenCalled();
  });

  it("keeps native pressure, artist metadata, point geometry and multiline text", () => {
    const { elements, pointCount } = prepareCanvasScriptCommands([
      { type: "stroke", points: [{ x: 10, y: 20, pressure: 0.2 }, { x: 15, y: 20 }] },
      { type: "stroke", brush: "soft-round", width: 40, opacity: 75, endTaper: 60, points: [{ x: 5, y: 5 }] },
      { type: "arrow", points: [{ x: 13, y: 20 }, { x: 2, y: 25 }] },
      { type: "text", x: 1, y: 2, text: "艺术\nDrawing", align: "center" },
    ]);
    expect(pointCount).toBe(5);
    expect(elements[0]).toMatchObject({
      type: "freedraw", x: 10, y: 20, width: 5, height: 0, points: [[0, 0], [5, 0]],
      pressures: [0.2, 0.5], simulatePressure: false,
    });
    expect(elements[0]?.customData).toBeUndefined();
    expect(elements[1]).toMatchObject({
      type: "freedraw", strokeWidth: 40, opacity: 75, pressures: [0.5, 0.5],
      customData: { artBrush: { version: 1, preset: "soft-round", hardness: 25, endTaper: 60 } },
    });
    expect(elements[2]).toMatchObject({ type: "arrow", x: 13, y: 20, width: 11, height: 5, points: [[0, 0], [-11, 5]] });
    expect(elements[3]).toMatchObject({ type: "text", text: "艺术\nDrawing", textAlign: "center" });
  });

  it("preserves the legacy round-pen width, ink and default size", () => {
    const { elements, pointCount } = prepareLegacyCanvasStrokes([
      { points: [{ x: 100, y: 100 }, { x: 200, y: 200 }], size: 20, color: " b59671 " },
      { points: [{ x: 10, y: 10 }] },
    ]);
    expect(pointCount).toBe(3);
    expect(elements[0]).toMatchObject({
      strokeColor: "#B59671", strokeWidth: 200 / ART_BRUSH_WIDTH_SCALE,
      customData: { artBrush: { preset: "round", hardness: 100, startTaper: 0, endTaper: 0 } },
    });
    expect(elements[1]).toMatchObject({ strokeColor: "#38BDF8", strokeWidth: 40 / ART_BRUSH_WIDTH_SCALE });
  });
});
