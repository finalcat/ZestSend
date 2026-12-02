import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";

import {
  ART_BRUSH_MAX_RENDER_WIDTH,
  ART_BRUSH_PRESETS,
  ART_BRUSH_WIDTH_SCALE,
  type ArtBrushPoint,
  type ArtBrushPreset,
  type ArtBrushSettings,
} from "./art-brush";
import { createCanvasFreedraw, getCanvasPointGeometry } from "./canvas-freedraw";

type CanvasPoint = { x: number; y: number };
type StrokePoint = CanvasPoint & { pressure?: number };
type ShapeStyle = { strokeColor?: string; strokeWidth?: number; opacity?: number };
type TextAlign = "left" | "center" | "right";

export type CanvasScriptStroke = { points: CanvasPoint[]; color?: string; size?: number };

export type CanvasScriptCommand =
  | {
    type: "stroke";
    brush?: "native" | ArtBrushPreset;
    points: readonly StrokePoint[];
    color?: string;
    width?: number;
    opacity?: number;
    hardness?: number;
    startTaper?: number;
    endTaper?: number;
  }
  | (CanvasPoint & ShapeStyle & { type: "rectangle" | "diamond" | "ellipse"; width: number; height: number; fillColor?: string })
  | (ShapeStyle & { type: "line" | "arrow"; points: readonly CanvasPoint[] })
  | (CanvasPoint & { type: "text"; text: string; fontSize?: number; color?: string; align?: TextAlign; opacity?: number });

type StrokeStyle = Pick<ArtBrushSettings, "color" | "width" | "opacity">;
type StrokePoints = { points: ArtBrushPoint[]; pressures: number[] };
type CommandBudget = { pointCount: number; textLength: number };
type ElementSkeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];
type NormalizedCommand =
  | (StrokePoints & { kind: "stroke"; style: StrokeStyle | ArtBrushSettings })
  | { kind: "element"; skeleton: ElementSkeleton };

const maxElements = 2_000;
const maxPoints = 32_000;
const maxCoordinate = 1_000_000;
const maxStrokeWidth = 128;
const maxTextLength = 4_000;
const maxTotalTextLength = 128_000;
const defaultInk = "#1e1e1e";

function commandError(index: number, message: string): never {
  throw new TypeError(`Command ${index + 1}: ${message}`);
}

function readObject(value: unknown, index: number, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) commandError(index, `${name} must be an object.`);
  return value as Record<string, unknown>;
}

function readNumber(value: unknown, name: string, index: number, min: number, max: number, fallback?: number): number {
  const number = value === undefined ? fallback : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number < min || number > max) {
    commandError(index, `${name} must be a finite number from ${min} to ${max}.`);
  }
  return number;
}

function readPositive(value: unknown, name: string, index: number, max: number, fallback?: number): number {
  const number = readNumber(value, name, index, 0, max, fallback);
  if (number === 0) commandError(index, `${name} must be greater than 0.`);
  return number;
}

function readPercent(value: unknown, name: string, index: number, fallback: number): number {
  const percent = readNumber(value, name, index, 0, 100, fallback);
  if (!Number.isInteger(percent)) commandError(index, `${name} must be a whole percentage.`);
  return percent;
}

function readColor(value: unknown, name: string, index: number, fallback: string, allowTransparent = false): string {
  if (value === undefined) return fallback;
  if (typeof value === "string") {
    const color = value.trim();
    if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color) || (allowTransparent && color === "transparent")) return color;
  }
  commandError(index, `${name} must be a hex color${allowTransparent ? " or transparent" : ""}.`);
}

function readPosition(value: Record<string, unknown>, index: number): CanvasPoint {
  return {
    x: readNumber(value.x, "x", index, -maxCoordinate, maxCoordinate),
    y: readNumber(value.y, "y", index, -maxCoordinate, maxCoordinate),
  };
}

function readPoints(input: unknown, index: number, budget: CommandBudget, minimum: number, pressure: boolean): StrokePoints {
  if (!Array.isArray(input) || input.length < minimum) commandError(index, `At least ${minimum} point(s) required.`);
  budget.pointCount += input.length;
  if (budget.pointCount > maxPoints) commandError(index, `Draw at most ${maxPoints} points per call.`);

  const points: ArtBrushPoint[] = [];
  const pressures: number[] = [];
  const length = input.length;
  for (let pointIndex = 0; pointIndex < length; pointIndex++) {
    const point = readObject(input[pointIndex], index, `Point ${pointIndex + 1}`);
    const { x, y } = readPosition(point, index);
    points.push([x, y]);
    if (pressure) pressures.push(readNumber(point.pressure, "pressure", index, 0, 1, 0.5));
  }
  return { points, pressures };
}

function requireSupportedSpan({ width, height }: { width: number; height: number }, index: number) {
  if (width > maxCoordinate || height > maxCoordinate) commandError(index, `Point span must be at most ${maxCoordinate}.`);
}

function readStrokeStyle(value: Record<string, unknown>, index: number): StrokeStyle | ArtBrushSettings {
  const brush = value.brush === undefined ? "native" : value.brush;
  if (brush !== "native" && brush !== "round" && brush !== "soft-round" && brush !== "tapered") {
    commandError(index, "Unknown stroke brush.");
  }
  const preset = brush === "native" ? undefined : ART_BRUSH_PRESETS[brush];
  const basic = {
    color: readColor(value.color, "color", index, preset?.color ?? defaultInk),
    width: readPositive(value.width, "width", index, preset ? ART_BRUSH_MAX_RENDER_WIDTH : maxStrokeWidth, preset?.width ?? 2),
    opacity: readNumber(value.opacity, "opacity", index, 0, 100, preset?.opacity ?? 100),
  };
  if (!preset) {
    if (value.hardness !== undefined || value.startTaper !== undefined || value.endTaper !== undefined) {
      commandError(index, "Hardness and taper require an art brush.");
    }
    return basic;
  }
  return {
    preset: preset.preset,
    ...basic,
    hardness: readPercent(value.hardness, "hardness", index, preset.hardness),
    startTaper: readPercent(value.startTaper, "startTaper", index, preset.startTaper),
    endTaper: readPercent(value.endTaper, "endTaper", index, preset.endTaper),
  };
}

function readShapeStyle(value: Record<string, unknown>, index: number) {
  return {
    strokeColor: readColor(value.strokeColor, "strokeColor", index, defaultInk, true),
    strokeWidth: readPositive(value.strokeWidth, "strokeWidth", index, maxStrokeWidth, 2),
    opacity: readNumber(value.opacity, "opacity", index, 0, 100, 100),
    roughness: 0,
  };
}

function readCommand(input: unknown, index: number, budget: CommandBudget): NormalizedCommand {
  const value = readObject(input, index, "Command");
  const { type } = value;
  switch (type) {
    case "stroke": {
      const stroke = readPoints(value.points, index, budget, 1, true);
      requireSupportedSpan(getCanvasPointGeometry(stroke.points), index);
      return { kind: "stroke", ...stroke, style: readStrokeStyle(value, index) };
    }
    case "rectangle":
    case "diamond":
    case "ellipse":
      return {
        kind: "element",
        skeleton: {
          type,
          ...readPosition(value, index),
          ...readShapeStyle(value, index),
          width: readPositive(value.width, "width", index, maxCoordinate),
          height: readPositive(value.height, "height", index, maxCoordinate),
          fillStyle: "solid",
          backgroundColor: readColor(value.fillColor, "fillColor", index, "transparent", true),
        },
      };
    case "line":
    case "arrow": {
      const { points } = readPoints(value.points, index, budget, 2, false);
      const geometry = getCanvasPointGeometry(points);
      requireSupportedSpan(geometry, index);
      if (!geometry.width && !geometry.height) commandError(index, `${type} must have at least two distinct points.`);
      return { kind: "element", skeleton: { type, ...geometry, ...readShapeStyle(value, index) } };
    }
    case "text": {
      const { text } = value;
      const align = value.align === undefined ? "left" : value.align;
      if (typeof text !== "string" || !text.trim() || text.length > maxTextLength) {
        commandError(index, `Text must have 1 to ${maxTextLength} characters and contain visible content.`);
      }
      budget.textLength += text.length;
      if (budget.textLength > maxTotalTextLength) commandError(index, `Draw at most ${maxTotalTextLength} text characters per call.`);
      if (align !== "left" && align !== "center" && align !== "right") commandError(index, "Unknown text alignment.");
      return {
        kind: "element",
        skeleton: {
          type,
          ...readPosition(value, index),
          text,
          textAlign: align,
          fontSize: readPositive(value.fontSize, "fontSize", index, 256, 20),
          strokeColor: readColor(value.color, "color", index, defaultInk),
          opacity: readNumber(value.opacity, "opacity", index, 0, 100, 100),
        },
      };
    }
    default:
      commandError(index, "Unknown drawing command type.");
  }
}

function readLegacyStroke(input: unknown, index: number, budget: CommandBudget): NormalizedCommand {
  const value = readObject(input, index, "Stroke");
  const stroke = readPoints(value.points, index, budget, 1, false);
  requireSupportedSpan(getCanvasPointGeometry(stroke.points), index);
  const maxSize = ART_BRUSH_MAX_RENDER_WIDTH * ART_BRUSH_WIDTH_SCALE / 10;
  const size = readPositive(value.size, "size", index, maxSize, 4);
  const color = value.color === undefined ? "38BDF8" : value.color;
  if (typeof color !== "string" || !/^#?[\da-f]{6}$/i.test(color.trim())) {
    commandError(index, "Legacy stroke color must have six hex digits.");
  }
  return {
    kind: "stroke",
    points: stroke.points,
    pressures: stroke.points.map(() => 0.5),
    style: {
      ...ART_BRUSH_PRESETS.round,
      color: `#${color.trim().replace(/^#/, "").toUpperCase()}`,
      width: size * 10 / ART_BRUSH_WIDTH_SCALE,
    },
  };
}

function prepareCommands(
  input: unknown,
  read: (value: unknown, index: number, budget: CommandBudget) => NormalizedCommand,
): { elements: OrderedExcalidrawElement[]; pointCount: number } {
  if (!Array.isArray(input)) throw new TypeError("Expected an array of drawing commands.");
  if (input.length > maxElements) commandError(maxElements, `Draw at most ${maxElements} elements per call.`);
  const budget = { pointCount: 0, textLength: 0 };
  const commands = Array.from({ length: input.length }, (_, index) => read(input[index], index, budget));
  const elements = commands.map((command) => command.kind === "stroke"
    ? createCanvasFreedraw(command.points, command.pressures, command.style)
    : convertToExcalidrawElements([command.skeleton])[0]!);
  return { elements, pointCount: budget.pointCount };
}

export function prepareCanvasScriptCommands(input: unknown) {
  return prepareCommands(input, readCommand);
}

export function prepareLegacyCanvasStrokes(input: unknown) {
  return prepareCommands(input, readLegacyStroke);
}
