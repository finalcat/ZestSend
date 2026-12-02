import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ART_BRUSH_PRESETS,
  ART_BRUSH_WIDTH_SCALE,
  createArtBrushMetadata,
  renderArtBrushElement,
  renderArtBrushStroke,
  sanitizeArtBrushCustomData,
} from "../src/client/lib/art-brush";

class RecordedPath {
  readonly dabs: Array<{ x: number; y: number; radius: number }> = [];

  moveTo() {}
  lineTo() {}
  closePath() {}
  arc(x: number, y: number, radius: number) {
    this.dabs.push({ x, y, radius });
  }
}

function recordingContext(initialAlpha: number) {
  const stack: number[] = [];
  const painted: Array<{ path: RecordedPath; alpha: number }> = [];
  const composited: number[] = [];
  const context = {
    canvas: {} as { ownerDocument?: unknown },
    globalAlpha: initialAlpha,
    fillStyle: "",
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
    resetTransform() {},
    setTransform() {},
    clearRect() {},
    save() { stack.push(this.globalAlpha); },
    restore() { this.globalAlpha = stack.pop()!; },
    fill(path: RecordedPath) { painted.push({ path, alpha: this.globalAlpha }); },
    drawImage() { composited.push(this.globalAlpha); },
  };
  return { context: context as unknown as CanvasRenderingContext2D, painted, composited };
}

beforeEach(() => {
  vi.stubGlobal("Path2D", RecordedPath);
});

describe("art brush metadata", () => {
  it("keeps only the versioned brush fields and snapshots a preset's edited parameters", () => {
    const settings = { ...ART_BRUSH_PRESETS["soft-round"], hardness: 32, endTaper: 41 };
    const snapshot = createArtBrushMetadata(settings);
    settings.hardness = 100;

    expect(sanitizeArtBrushCustomData({
      unrelated: { nested: true },
      artBrush: { ...snapshot.artBrush, unknown: "discard me" },
    })).toEqual({ artBrush: { version: 1, preset: "soft-round", hardness: 32, startTaper: 0, endTaper: 41 } });
  });

  it.each([
    { version: 2 },
    { preset: "noise" },
    { hardness: 101 },
    { startTaper: -1 },
    { endTaper: NaN },
    { endTaper: "42" },
  ])("rejects invalid metadata %o", (invalid) => {
    expect(sanitizeArtBrushCustomData({ artBrush: { ...createArtBrushMetadata(ART_BRUSH_PRESETS.round).artBrush, ...invalid } })).toBeUndefined();
  });
});

describe("art brush stroke rendering", () => {
  it("applies pressure to native width and adds a full-width middle between sparse tapered samples", () => {
    const { context, painted } = recordingContext(1);
    const fullRadius = ART_BRUSH_PRESETS.tapered.width * ART_BRUSH_WIDTH_SCALE / 2;
    renderArtBrushStroke(context, {
      points: [[0, 10], [100, 10]],
      pressures: [0.5, 0.5],
      settings: { ...ART_BRUSH_PRESETS.tapered, startTaper: 100, endTaper: 100 },
    });
    const dabs = painted[0]!.path.dabs;
    expect(dabs.find(({ x }) => x === 50)?.radius).toBeCloseTo(fullRadius);
    expect(dabs[0]!.radius).toBeLessThan(fullRadius / 10);
    expect(dabs.at(-1)!.radius).toBeLessThan(fullRadius / 10);

    renderArtBrushStroke(context, {
      points: [[0, 10], [100, 10]],
      pressures: [0.2, 0.8],
      settings: ART_BRUSH_PRESETS.round,
    });
    const pressureDabs = painted[1]!.path.dabs;
    expect(pressureDabs[0]!.radius).toBeLessThan(fullRadius);
    expect(pressureDabs[1]!.radius).toBeGreaterThan(fullRadius);
  });

  it("composites the soft edge as one stroke and restores the caller's alpha", () => {
    const layer = recordingContext(1);
    const target = recordingContext(0.6);
    Object.assign(target.context.canvas, {
      ownerDocument: { createElement: () => ({ width: 0, height: 0, getContext: () => layer.context }) },
    });
    const stroke = {
      points: [[10, 20], [100, 20]] as const,
      pressures: [0.5, 0.5],
      settings: { ...ART_BRUSH_PRESETS["soft-round"], opacity: 25 },
    };

    renderArtBrushStroke(target.context, stroke);
    renderArtBrushStroke(target.context, stroke);

    expect(target.composited).toEqual([0.15, 0.15]);
    expect(target.painted).toHaveLength(0);
    expect(target.context.globalAlpha).toBe(0.6);
    const firstBand = layer.painted[0]!;
    const lastBand = layer.painted[layer.painted.length / 2 - 1]!;
    expect(firstBand.path.dabs[0]!.radius).toBeGreaterThan(lastBand.path.dabs[0]!.radius);
    expect(firstBand.alpha).toBeLessThan(lastBand.alpha);
  });

  it("keeps a single tapered tip dab at its normal size after scene storage", () => {
    const { context, painted } = recordingContext(1);
    const settings = ART_BRUSH_PRESETS.tapered;
    renderArtBrushStroke(context, { points: [[20, 20]], pressures: [0.5], settings });
    renderArtBrushStroke(context, { points: [[20, 20], [20.0001, 20.0001]], pressures: [0.5, 0.5], settings });

    const [draft, committed] = painted;
    expect(committed!.path.dabs.map(({ radius }) => radius)).toEqual([
      draft!.path.dabs[0]!.radius,
      draft!.path.dabs[0]!.radius,
    ]);
  });

  it("clears a transparent margin when a soft stroke reuses a larger scratch layer", () => {
    const layer = recordingContext(1);
    const target = recordingContext(1);
    const scratch = { width: 0, height: 0, getContext: () => layer.context };
    Object.assign(target.context.canvas, { ownerDocument: { createElement: () => scratch } });
    const clearLayer = vi.spyOn(layer.context, "clearRect");
    const composite = vi.spyOn(target.context, "drawImage");
    const settings = ART_BRUSH_PRESETS["soft-round"];

    renderArtBrushStroke(target.context, { points: [[0, 0], [100, 100]], pressures: [0.5, 0.5], settings });
    renderArtBrushStroke(target.context, { points: [[0.25, 0.25]], pressures: [0.5], settings });

    const [, , , sourceWidth, sourceHeight] = composite.mock.calls[1]!;
    expect(scratch.width).toBeGreaterThan(sourceWidth);
    expect(scratch.height).toBeGreaterThan(sourceHeight);
    const [, , clearWidth, clearHeight] = clearLayer.mock.calls[1]!;
    expect(clearWidth).toBeGreaterThan(sourceWidth);
    expect(clearHeight).toBeGreaterThan(sourceHeight);
  });

  it("intercepts an art freedraw without applying native opacity a second time", () => {
    const { context, painted } = recordingContext(0.24);
    const element = {
      type: "freedraw",
      points: [[0, 0], [40, 10]] as const,
      pressures: [0.5, 0.5],
      strokeWidth: 2,
      strokeColor: "#4f301d",
      opacity: 24,
    };

    expect(renderArtBrushElement(context, element)).toBe(false);
    expect(renderArtBrushElement(context, { ...element, customData: createArtBrushMetadata(ART_BRUSH_PRESETS.round) })).toBe(true);
    expect(painted.map(({ alpha }) => alpha)).toEqual([0.24]);
  });

  it("renders a wide legacy round pen at its original diameter", () => {
    const { context, painted } = recordingContext(1);
    const legacyDiameter = 200;
    const element = {
      type: "freedraw",
      points: [[0, 0], [40, 10]] as const,
      pressures: [0.5, 0.5],
      strokeWidth: legacyDiameter / ART_BRUSH_WIDTH_SCALE,
      strokeColor: "#4f301d",
      customData: createArtBrushMetadata(ART_BRUSH_PRESETS.round),
    };

    expect(renderArtBrushElement(context, element)).toBe(true);
    expect(painted[0]?.path.dabs[0]?.radius).toBe(legacyDiameter / 2);
  });
});
