import { RiSubtractLine } from "@remixicon/react";
import { type CSSProperties, useId, useLayoutEffect, useRef } from "react";

import {
  ART_BRUSH_PRESETS,
  ART_BRUSH_WIDTH_SCALE,
  renderArtBrushStroke,
  type ArtBrushPoint,
  type ArtBrushPreset,
  type ArtBrushSettings,
} from "../lib/art-brush";
import "./art-brush-panel.css";

const copy = {
  en: {
    title: "Art brush settings",
    collapse: "Collapse brush settings",
    preset: "Brush preset",
    round: "Round",
    "soft-round": "Soft round",
    tapered: "Tapered",
    preview: "Preview of a curved stroke and two overlapping strokes",
    stroke: "Stroke",
    color: "Color",
    width: "Width",
    opacity: "Opacity",
    hardness: "Edge hardness",
    startTaper: "Start taper",
    endTaper: "End taper",
  },
  zh: {
    title: "艺术画笔设置",
    collapse: "收起画笔设置",
    preset: "画笔预设",
    round: "圆笔",
    "soft-round": "软圆笔",
    tapered: "收锋笔",
    preview: "弧形笔触及两笔交叠预览",
    stroke: "描边",
    color: "颜色",
    width: "笔宽",
    opacity: "不透明度",
    hardness: "软边硬度",
    startTaper: "起笔渐细",
    endTaper: "收笔渐细",
  },
};

const presets: readonly ArtBrushPreset[] = ["round", "soft-round", "tapered"];
const palette = [
  { color: "#28282d", en: "Charcoal", zh: "炭黑" },
  { color: "#e03131", en: "Red", zh: "红色" },
  { color: "#2f9e44", en: "Green", zh: "绿色" },
  { color: "#1971c2", en: "Blue", zh: "蓝色" },
  { color: "#f08c00", en: "Orange", zh: "橙色" },
] as const;
const sliders = [
  { key: "width", min: 1, max: 32, unit: "" },
  { key: "opacity", min: 0, max: 100, unit: "%" },
  { key: "hardness", min: 0, max: 100, unit: "%" },
  { key: "startTaper", min: 0, max: 100, unit: "%" },
  { key: "endTaper", min: 0, max: 100, unit: "%" },
] as const;

function previewStroke(start: ArtBrushPoint, controlA: ArtBrushPoint, controlB: ArtBrushPoint, end: ArtBrushPoint) {
  const samples = 30;
  const points: ArtBrushPoint[] = [];
  const pressures: number[] = [];
  for (let index = 0; index <= samples; index += 1) {
    const t = index / samples;
    const rest = 1 - t;
    const startWeight = rest ** 3;
    const aWeight = 3 * rest ** 2 * t;
    const bWeight = 3 * rest * t ** 2;
    const endWeight = t ** 3;
    points.push([
      start[0] * startWeight + controlA[0] * aWeight + controlB[0] * bWeight + end[0] * endWeight,
      start[1] * startWeight + controlA[1] * aWeight + controlB[1] * bWeight + end[1] * endWeight,
    ]);
    pressures.push(0.5 + 0.2 * Math.sin(Math.PI * t));
  }
  return { points, pressures };
}

const arc = previewStroke([-45, 15], [-20, -42], [18, -23], [45, 12]);
const crossingArcs = [
  previewStroke([-40, 18], [-15, -34], [22, -24], [40, 17]),
  previewStroke([-40, -11], [-12, 21], [16, 25], [39, -12]),
];

function ArtBrushPreview({ label, settings }: { label: string; settings: ArtBrushSettings }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const preview = canvas.current;
    const context = preview?.getContext("2d");
    if (!preview || !context) return;

    const draw = () => {
      const width = preview.clientWidth;
      const height = preview.clientHeight;
      if (!width || !height) return;
      const dpr = window.devicePixelRatio || 1;
      preview.width = Math.round(width * dpr);
      preview.height = Math.round(height * dpr);
      context.scale(dpr, dpr);

      const padding = settings.width * ART_BRUSH_WIDTH_SCALE * 1.4 + 8;
      const scale = Math.min(1, width / 2 / (90 + padding), height / (50 + padding));
      for (const [column, strokes] of [[arc], crossingArcs].entries()) {
        context.save();
        context.translate((column + 0.5) * width / 2, height / 2);
        context.scale(scale, scale);
        for (const stroke of strokes) renderArtBrushStroke(context, { ...stroke, settings });
        context.restore();
      }
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [settings]);

  return (
    <div className="zest-art-brush-preview">
      <canvas aria-label={label} data-art-brush-preview ref={canvas} role="img" />
    </div>
  );
}

export function ArtBrushPanel({ locale, mobile, settings, onSettingsChange, onClose }: {
  locale: "en" | "zh";
  mobile: boolean;
  settings: ArtBrushSettings;
  onSettingsChange: (settings: ArtBrushSettings) => void;
  onClose: () => void;
}) {
  const labels = copy[locale];
  const titleId = useId();

  const panel = (
    <section
      aria-labelledby={titleId}
      className={`zest-art-brush-panel ${mobile ? "App-mobile-menu" : "Island App-menu__left"}`}
      data-art-brush-panel
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="zest-art-brush-heading">
        <h2 id={titleId}>{labels.title}</h2>
        <button
          aria-label={labels.collapse}
          className="zest-art-brush-collapse"
          onClick={onClose}
          title={labels.collapse}
          type="button"
        >
          <RiSubtractLine aria-hidden="true" />
        </button>
      </div>

      <fieldset className="zest-art-brush-section">
        <legend>{labels.preset}</legend>
        <div className="zest-art-brush-presets">
          {presets.map((preset) => (
            <button
              aria-pressed={settings.preset === preset}
              key={preset}
              onClick={() => {
                if (settings.preset !== preset) onSettingsChange({ ...ART_BRUSH_PRESETS[preset], color: settings.color });
              }}
              type="button"
            >
              {labels[preset]}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="zest-art-brush-section">
        <legend>{labels.stroke}</legend>
        <div className="color-picker-container zest-art-brush-palette">
          <div className="color-picker__top-picks">
            {palette.map(({ color, ...names }) => {
              const selected = settings.color.toLowerCase() === color;
              return (
                <button
                  aria-label={names[locale]}
                  aria-pressed={selected}
                  className={`color-picker__button${selected ? " active" : ""}`}
                  key={color}
                  onClick={() => onSettingsChange({ ...settings, color })}
                  style={{ "--swatch-color": color } as CSSProperties}
                  title={names[locale]}
                  type="button"
                >
                  <span className="color-picker__button-outline" />
                </button>
              );
            })}
          </div>
          <span aria-hidden="true" className="zest-art-brush-palette-divider" />
          <input
            aria-label={labels.color}
            className="color-picker__button active-color zest-art-brush-custom-color"
            onChange={(event) => onSettingsChange({ ...settings, color: event.currentTarget.value })}
            title={`${labels.color} ${settings.color.toUpperCase()}`}
            type="color"
            value={settings.color}
          />
        </div>
      </fieldset>

      <div className="zest-art-brush-fields">
        {sliders.map(({ key, min, max, unit }) => {
          const value = settings[key];
          return (
            <div className="zest-art-brush-field" key={key}>
              <label>
                <span>{labels[key]}</span>
                <input
                  className="range-input"
                  max={max}
                  min={min}
                  onChange={(event) => onSettingsChange({ ...settings, [key]: event.currentTarget.valueAsNumber })}
                  style={{ "--art-brush-range-progress": `${(value - min) * 100 / (max - min)}%` } as CSSProperties}
                  type="range"
                  value={value}
                />
              </label>
              <output>{value}{unit}</output>
            </div>
          );
        })}
      </div>

      <ArtBrushPreview label={labels.preview} settings={settings} />
    </section>
  );
  return mobile ? panel : <div className="selected-shape-actions">{panel}</div>;
}
