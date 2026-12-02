export type ArtBrushPreset = "round" | "soft-round" | "tapered";
export type ArtBrushPoint = readonly [x: number, y: number];

export type ArtBrushSettings = {
  preset: ArtBrushPreset;
  color: string;
  width: number;
  opacity: number;
  hardness: number;
  startTaper: number;
  endTaper: number;
};

export const ART_BRUSH_WIDTH_SCALE = 4.25;
export const ART_BRUSH_MAX_RENDER_WIDTH = 128;

export const ART_BRUSH_PRESETS: Readonly<Record<ArtBrushPreset, Readonly<ArtBrushSettings>>> = {
  round: { preset: "round", color: "#28282d", width: 6, opacity: 100, hardness: 100, startTaper: 0, endTaper: 0 },
  "soft-round": { preset: "soft-round", color: "#28282d", width: 10, opacity: 60, hardness: 25, startTaper: 0, endTaper: 0 },
  tapered: { preset: "tapered", color: "#28282d", width: 6, opacity: 100, hardness: 100, startTaper: 30, endTaper: 65 },
};

type ArtBrushMetadata = { artBrush: Pick<ArtBrushSettings, "preset" | "hardness" | "startTaper" | "endTaper"> & { version: 1 } };

export function createArtBrushMetadata({ preset, hardness, startTaper, endTaper }: ArtBrushSettings): ArtBrushMetadata {
  return { artBrush: { version: 1, preset, hardness, startTaper, endTaper } };
}

function isPreset(value: unknown): value is ArtBrushPreset {
  return value === "round" || value === "soft-round" || value === "tapered";
}

function isPercentage(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

export function sanitizeArtBrushCustomData(value: unknown): ArtBrushMetadata | undefined {
  if (!value || typeof value !== "object" || !("artBrush" in value)) return;
  const candidate = value.artBrush;
  if (!candidate || typeof candidate !== "object") return;
  const { version, preset, hardness, startTaper, endTaper } = candidate as Record<string, unknown>;
  if (version !== 1 || !isPreset(preset) || !isPercentage(hardness) || !isPercentage(startTaper) || !isPercentage(endTaper)) return;
  return { artBrush: { version, preset, hardness, startTaper, endTaper } };
}

type ArtBrushStroke = {
  points: readonly ArtBrushPoint[];
  pressures: readonly number[];
  settings: ArtBrushSettings;
};

type Sample = { x: number; y: number; distance: number; pressure: number };
type Dab = { x: number; y: number; radius: number };

function smoothstep(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function makeDabs({ points, pressures, settings }: ArtBrushStroke): Dab[] {
  let distance = 0;
  const samples = points.map(([x, y], index): Sample => {
    const previous = points[index - 1];
    if (previous) distance += Math.hypot(x - previous[0], y - previous[1]);
    const pressure = pressures[index] ?? 0.5;
    return { x, y, distance, pressure: Number.isFinite(pressure) ? Math.max(0, Math.min(1, pressure)) : 0.5 };
  });
  if (!Number.isFinite(distance)) return [];

  // Excalidraw stores a dab with a nearly co-located second point.
  const taperLength = distance < 0.001 ? 0 : distance;
  const start = taperLength * settings.startTaper / 200;
  const end = taperLength * settings.endTaper / 200;
  const fractions = [0.25, 0.5, 0.75, 1];
  // Add taper samples between sparse pointer events so the middle of a two-point stroke still opens up.
  const taperDistances = [
    ...fractions.map((fraction) => start * fraction),
    ...fractions.map((fraction) => distance - end * fraction),
  ].filter((position) => position > 0 && position < distance).sort((a, b) => a - b);
  const dabs: Dab[] = [];
  let taperIndex = 0;

  const addDab = (sample: Sample) => {
    const taperIn = start ? smoothstep(sample.distance / start) : 1;
    const taperOut = end ? smoothstep((distance - sample.distance) / end) : 1;
    const pressureScale = 0.4 + 1.2 * sample.pressure;
    dabs.push({
      x: sample.x,
      y: sample.y,
      radius: settings.width * ART_BRUSH_WIDTH_SCALE * pressureScale / 2 * Math.max(0.025, taperIn * taperOut),
    });
  };

  for (const [index, sample] of samples.entries()) {
    const previous = samples[index - 1];
    while (previous && taperIndex < taperDistances.length && taperDistances[taperIndex]! <= sample.distance) {
      const position = taperDistances[taperIndex++]!;
      if (position <= previous.distance || position === sample.distance) continue;
      const ratio = (position - previous.distance) / (sample.distance - previous.distance);
      addDab({
        x: previous.x + ratio * (sample.x - previous.x),
        y: previous.y + ratio * (sample.y - previous.y),
        pressure: previous.pressure + ratio * (sample.pressure - previous.pressure),
        distance: position,
      });
    }
    addDab(sample);
  }

  return dabs;
}

function dabPath(dabs: Dab[], size: number): Path2D {
  const path = new Path2D();
  for (const [index, dab] of dabs.entries()) {
    const radius = dab.radius * size;
    path.moveTo(dab.x + radius, dab.y);
    path.arc(dab.x, dab.y, radius, 0, Math.PI * 2);
    path.closePath();
    const previous = dabs[index - 1];
    if (!previous) continue;
    const dx = dab.x - previous.x;
    const dy = dab.y - previous.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;

    const normalX = -dy / length;
    const normalY = dx / length;
    const previousRadius = previous.radius * size;
    // Disks and segment envelopes have the same winding, so a crossing deposits only one layer of ink.
    path.moveTo(previous.x + normalX * previousRadius, previous.y + normalY * previousRadius);
    path.lineTo(previous.x - normalX * previousRadius, previous.y - normalY * previousRadius);
    path.lineTo(dab.x - normalX * radius, dab.y - normalY * radius);
    path.lineTo(dab.x + normalX * radius, dab.y + normalY * radius);
    path.closePath();
  }
  return path;
}

const brushLayers = new WeakMap<Document, { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D }>();
const featherBands = 24;
const maxLayerSide = 4_096;
const maxLayerPixels = 4_194_304;

function paintSoftDabs(target: CanvasRenderingContext2D, dabs: Dab[], settings: ArtBrushSettings) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y, radius } of dabs) {
    left = Math.min(left, x - radius - 1);
    top = Math.min(top, y - radius - 1);
    right = Math.max(right, x + radius + 1);
    bottom = Math.max(bottom, y + radius + 1);
  }

  const width = right - left;
  const height = bottom - top;
  const { a, b, c, d } = target.getTransform();
  const scale = Math.min(Math.max(Math.hypot(a, b), Math.hypot(c, d), 1), maxLayerSide / width, maxLayerSide / height,
    Math.sqrt(maxLayerPixels / (width * height)));
  if (!Number.isFinite(scale) || scale <= 0) return;
  const pixelWidth = Math.ceil(width * scale);
  const pixelHeight = Math.ceil(height * scale);
  const document = target.canvas.ownerDocument;
  let layer = brushLayers.get(document);
  if (!layer) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    layer = { canvas, context };
    brushLayers.set(document, layer);
  }
  const { canvas, context } = layer;
  if (canvas.width < pixelWidth || canvas.height < pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  context.resetTransform();
  // Filtered sampling can reach stale pixels just outside the reused source rectangle.
  context.clearRect(0, 0, pixelWidth + 2, pixelHeight + 2);
  context.setTransform(scale, 0, 0, scale, -left * scale, -top * scale);
  context.fillStyle = settings.color;
  const feather = 1 - settings.hardness / 100;
  let appliedAlpha = 0;
  for (let band = 1; band <= featherBands; band++) {
    const radiusRatio = 1 - feather * (band - 0.5) / featherBands;
    const desiredAlpha = smoothstep(band / featherBands);
    context.globalAlpha = (desiredAlpha - appliedAlpha) / (1 - appliedAlpha);
    context.fill(dabPath(dabs, radiusRatio));
    appliedAlpha = desiredAlpha;
  }
  // Composite once so opacity controls the complete stroke rather than accumulating at crossings.
  target.drawImage(canvas, 0, 0, pixelWidth, pixelHeight, left, top, pixelWidth / scale, pixelHeight / scale);
}

export function renderArtBrushStroke(context: CanvasRenderingContext2D, stroke: ArtBrushStroke): void {
  const { settings } = stroke;
  if (!stroke.points.length || !settings.opacity || !Number.isFinite(settings.width) || settings.width <= 0) return;
  const dabs = makeDabs(stroke);
  if (!dabs.length) return;
  context.save();
  context.globalAlpha *= settings.opacity / 100;
  if (settings.hardness === 100) {
    context.fillStyle = settings.color;
    context.fill(dabPath(dabs, 1));
  } else {
    paintSoftDabs(context, dabs, settings);
  }
  context.restore();
}

type RenderableBrushElement = {
  type: string;
  customData?: unknown;
  points?: readonly ArtBrushPoint[];
  pressures?: readonly number[];
  strokeColor: string;
  strokeWidth: number;
};

export function renderArtBrushElement(context: CanvasRenderingContext2D, element: RenderableBrushElement): boolean {
  if (element.type !== "freedraw" || !element.points?.length || !element.pressures?.length) return false;
  const metadata = sanitizeArtBrushCustomData(element.customData);
  if (!metadata || !Number.isFinite(element.strokeWidth) || element.strokeWidth <= 0
    || element.strokeWidth > ART_BRUSH_MAX_RENDER_WIDTH) return false;
  const { preset, hardness, startTaper, endTaper } = metadata.artBrush;
  renderArtBrushStroke(context, {
    points: element.points,
    pressures: element.pressures,
    // Excalidraw applies element opacity and the eraser fade when compositing the native canvas.
    settings: { preset, hardness, startTaper, endTaper, color: element.strokeColor, width: element.strokeWidth, opacity: 100 },
  });
  return true;
}
