import {
  CaptureUpdateAction,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useLayoutEffect, useRef } from "react";

import {
  type ArtBrushPoint,
  type ArtBrushSettings,
  renderArtBrushStroke,
} from "../lib/art-brush";
import { createCanvasFreedraw } from "../lib/canvas-freedraw";

export const ART_BRUSH_TOOL = "zestsend-art-brush";

export function isArtBrushTool(tool: AppState["activeTool"]): boolean {
  return tool.type === "custom" && tool.customType === ART_BRUSH_TOOL;
}

type ArtBrushDraft = {
  pointerId: number;
  points: ArtBrushPoint[];
  pressures: number[];
  settings: ArtBrushSettings;
};

function collectPoint(draft: ArtBrushDraft, event: PointerEvent, state: AppState, ending = false) {
  const { x, y } = viewportCoordsToSceneCoords(event, state);
  const previous = draft.points.at(-1);
  const previousPressure = draft.pressures.at(-1) ?? 0.5;
  const pressure = event.pointerType === "mouse" ? 0.5 : ending ? previousPressure : event.pressure;
  if (previous?.[0] === x && previous[1] === y && previousPressure === pressure) return;
  draft.points.push([x, y]);
  draft.pressures.push(pressure);
}

function commitDraft(api: ExcalidrawImperativeAPI, draft: ArtBrushDraft) {
  const stroke = createCanvasFreedraw(draft.points, draft.pressures, draft.settings);
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), { ...stroke, index: null }],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}

function paintDraft(canvas: HTMLCanvasElement, draft: ArtBrushDraft, appState: AppState) {
  const bounds = canvas.getBoundingClientRect();
  const density = window.devicePixelRatio || 1;
  const width = Math.round(bounds.width * density);
  const height = Math.round(bounds.height * density);
  if (!width || !height) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;

  context.resetTransform();
  context.clearRect(0, 0, width, height);
  const origin = sceneCoordsToViewportCoords({ sceneX: 0, sceneY: 0 }, appState);
  const scale = density * appState.zoom.value;
  context.setTransform(scale, 0, 0, scale, (origin.x - bounds.left) * density, (origin.y - bounds.top) * density);
  renderArtBrushStroke(context, draft);
}

export function useCanvasArtBrush(
  api: ExcalidrawImperativeAPI | null,
  enabled: boolean,
  settings: ArtBrushSettings,
) {
  const draftCanvas = useRef<HTMLCanvasElement>(null);
  const currentSettings = useRef(settings);
  useLayoutEffect(() => {
    currentSettings.current = settings;
  }, [settings]);

  useLayoutEffect(() => {
    if (!api || !enabled) return;
    const editor = api;
    let draft: ArtBrushDraft | null = null;
    let animation: number | null = null;

    function clearDraft() {
      draft = null;
      if (animation !== null) window.cancelAnimationFrame(animation);
      animation = null;
      const canvas = draftCanvas.current;
      const context = canvas?.getContext("2d");
      if (canvas && context) {
        context.resetTransform();
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
    }

    function queuePaint() {
      if (animation !== null) return;
      animation = window.requestAnimationFrame(() => {
        animation = null;
        if (draft && draftCanvas.current) paintDraft(draftCanvas.current, draft, editor.getAppState());
      });
    }

    const unsubscribeDown = editor.onPointerDown((tool, _state, event) => {
      if (!isArtBrushTool(tool) || event.button !== 0 || !event.isPrimary) return;
      clearDraft();
      draft = {
        pointerId: event.pointerId,
        points: [],
        pressures: [],
        settings: { ...currentSettings.current },
      };
      collectPoint(draft, event.nativeEvent, editor.getAppState());
      queuePaint();
    });
    const unsubscribeChange = editor.onChange((_elements, state) => {
      if (!draft) return;
      if (isArtBrushTool(state.activeTool)) queuePaint();
      else clearDraft();
    });

    function move(event: PointerEvent) {
      if (!draft || event.pointerId !== draft.pointerId) return;
      const points = event.getCoalescedEvents?.();
      const state = editor.getAppState();
      for (const point of points?.length ? points : [event]) collectPoint(draft, point, state);
      queuePaint();
    }

    function end(event: PointerEvent) {
      if (!draft || event.pointerId !== draft.pointerId) return;
      const completed = draft;
      const state = editor.getAppState();
      collectPoint(completed, event, state, true);
      clearDraft();
      if (isArtBrushTool(state.activeTool)) commitDraft(editor, completed);
    }

    function cancel(event: PointerEvent) {
      if (draft?.pointerId === event.pointerId) clearDraft();
    }

    function cancelForMultitouch(event: PointerEvent) {
      if (draft && event.pointerType === "touch" && event.pointerId !== draft.pointerId) clearDraft();
    }

    window.addEventListener("pointerdown", cancelForMultitouch, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", clearDraft);
    return () => {
      clearDraft();
      unsubscribeDown();
      unsubscribeChange();
      window.removeEventListener("pointerdown", cancelForMultitouch, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", clearDraft);
    };
  }, [api, enabled]);

  return draftCanvas;
}
