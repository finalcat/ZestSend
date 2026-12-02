import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

import "./canvas-sticky-note.css";

export const STICKY_NOTE_TOOL = "zestsend-sticky-note";

const defaultNoteSize = 250;
const minimumNoteSize = 75;
const dragThreshold = 7;
const noteBackground = "#ffdf6b";

type Point = { x: number; y: number };
type NoteBounds = Point & { width: number; height: number };
type Gesture = {
  pointerId: number;
  start: Point;
  origin: Point | null;
  dragged: boolean;
};

export function isStickyNoteTool(tool: AppState["activeTool"]): boolean {
  return tool.type === "custom" && tool.customType === STICKY_NOTE_TOOL;
}

function centeredNote({ x, y }: Point): NoteBounds {
  return {
    x: x - defaultNoteSize / 2,
    y: y - defaultNoteSize / 2,
    width: defaultNoteSize,
    height: defaultNoteSize,
  };
}

function sizeNote(origin: Point, end: Point, freeform: boolean, minimum: number): NoteBounds {
  const dx = end.x - origin.x;
  const dy = end.y - origin.y;
  const size = Math.max(minimum, Math.abs(dx), Math.abs(dy));
  const width = freeform ? Math.max(minimum, Math.abs(dx)) : size;
  const height = freeform ? Math.max(minimum, Math.abs(dy)) : size;
  return {
    x: dx < 0 ? origin.x - width : origin.x,
    y: dy < 0 ? origin.y - height : origin.y,
    width,
    height,
  };
}

export function useCanvasStickyNote(
  api: ExcalidrawImperativeAPI | null,
  enabled: boolean,
  surface: RefObject<HTMLDivElement>,
) {
  const draftRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const beginToolbarDrag = useRef<(event: ReactPointerEvent<HTMLButtonElement>) => void>();
  const ignoreToolbarClickUntil = useRef(0);

  const activateTool = useCallback(() => {
    if (!api || !enabled) return;
    api.setActiveTool({ type: "custom", customType: STICKY_NOTE_TOOL });
    surface.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
    api.setCursor("crosshair");
  }, [api, enabled, surface]);

  const activate = useCallback(() => {
    if (performance.now() < ignoreToolbarClickUntil.current) return;
    activateTool();
  }, [activateTool]);

  const onToolbarPointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    beginToolbarDrag.current?.(event);
  }, []);

  useLayoutEffect(() => {
    if (!api || !enabled) return;
    const editor = api;
    let gesture: Gesture | null = null;
    let noteToEdit: string | null = null;
    let editFrame: number | null = null;

    function clearDraft() {
      gesture = null;
      if (draftRef.current) draftRef.current.hidden = true;
    }

    function showDraft(bounds: NoteBounds, state: AppState) {
      const root = surface.current;
      const draft = draftRef.current;
      if (!root || !draft) return;
      const containerBounds = root.getBoundingClientRect();
      const point = sceneCoordsToViewportCoords({ sceneX: bounds.x, sceneY: bounds.y }, state);
      Object.assign(draft.style, {
        backgroundColor: noteBackground,
        left: `${point.x - containerBounds.left}px`,
        top: `${point.y - containerBounds.top}px`,
        width: `${bounds.width * state.zoom.value}px`,
        height: `${bounds.height * state.zoom.value}px`,
      });
      draft.hidden = false;
    }

    function editWhenSelected() {
      if (!noteToEdit || editFrame !== null) return;
      editFrame = window.requestAnimationFrame(() => {
        editFrame = null;
        const id = noteToEdit;
        const state = editor.getAppState();
        if (!id || state.activeTool.type !== "selection" || !state.selectedElementIds[id]) return;
        noteToEdit = null;
        const canvas = surface.current?.querySelector<HTMLElement>(".excalidraw");
        if (!canvas) return;
        canvas.focus();
        // The SDK's Enter action starts its bound-text editor on the selected note.
        canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      });
    }

    function placeNote(bounds: NoteBounds) {
      const elements = convertToExcalidrawElements([{
        type: "rectangle",
        ...bounds,
        backgroundColor: noteBackground,
        strokeColor: "transparent",
        fillStyle: "solid",
        roughness: 0,
        roundness: null,
        // The skeleton requires a non-empty label to create a bound text element.
        label: { text: " ", strokeColor: "#1e1e1e", fontSize: 28, textAlign: "center", verticalAlign: "middle" },
      }]).map((element) => element.type === "text" ? { ...element, text: "", originalText: "" } : element);

      const note = elements[0];
      if (!note) return;
      noteToEdit = note.id;
      editor.setActiveTool({ type: "selection" });
      editor.updateScene({
        elements: [...editor.getSceneElementsIncludingDeleted(), ...elements],
        appState: { selectedElementIds: { [note.id]: true }, selectedGroupIds: {} },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      editWhenSelected();
    }

    function isCanvasTarget(event: PointerEvent) {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      return !!hit?.matches("canvas.interactive") && surface.current?.contains(hit);
    }

    function onMove(event: PointerEvent) {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.dragged ||= Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) >= dragThreshold;
      if (!gesture.dragged) return;
      const state = editor.getAppState();
      const point = viewportCoordsToSceneCoords(event, state);
      if (gesture.origin) {
        showDraft(sizeNote(gesture.origin, point, event.shiftKey, 0), state);
      } else if (isCanvasTarget(event)) {
        showDraft(centeredNote(point), state);
      } else if (draftRef.current) {
        draftRef.current.hidden = true;
      }
    }

    function onEnd(event: PointerEvent) {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const { origin, dragged } = gesture;
      clearDraft();
      const state = editor.getAppState();
      const point = viewportCoordsToSceneCoords(event, state);
      if (origin && isStickyNoteTool(state.activeTool)) {
        placeNote(dragged ? sizeNote(origin, point, event.shiftKey, minimumNoteSize) : centeredNote(origin));
      } else if (!origin && dragged) {
        ignoreToolbarClickUntil.current = performance.now() + 250;
        if (isCanvasTarget(event)) placeNote(centeredNote(point));
      }
    }

    function cancelTouch(event: PointerEvent) {
      if (gesture && event.pointerType === "touch" && event.pointerId !== gesture.pointerId) clearDraft();
    }

    function onCancel(event: PointerEvent) {
      if (gesture?.pointerId === event.pointerId) clearDraft();
    }

    function handleShortcut(event: KeyboardEvent) {
      const target = event.target;
      const root = surface.current;
      if (!(target instanceof Element) || !root?.contains(target)) return;
      if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      if (event.key === "Escape") {
        if (gesture && !gesture.origin && gesture.dragged) ignoreToolbarClickUntil.current = performance.now() + 250;
        clearDraft();
        return;
      }
      if (event.key.toLowerCase() === "n" && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        activateTool();
      }
    }

    beginToolbarDrag.current = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      ignoreToolbarClickUntil.current = 0;
      clearDraft();
      gesture = {
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        origin: null,
        dragged: false,
      };
    };

    const unsubscribeDown = editor.onPointerDown((tool, _state, event) => {
      if (!isStickyNoteTool(tool) || event.button !== 0 || !event.isPrimary) return;
      clearDraft();
      gesture = {
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        origin: viewportCoordsToSceneCoords(event, editor.getAppState()),
        dragged: false,
      };
    });
    const unsubscribeChange = editor.onChange((_elements, state) => {
      const isActive = isStickyNoteTool(state.activeTool);
      setActive(isActive);
      if (gesture?.origin && !isActive) clearDraft();
      if (noteToEdit && state.selectedElementIds[noteToEdit]) editWhenSelected();
    });

    setActive(isStickyNoteTool(editor.getAppState().activeTool));
    window.addEventListener("pointerdown", cancelTouch, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", clearDraft);
    window.addEventListener("keydown", handleShortcut, true);
    return () => {
      clearDraft();
      beginToolbarDrag.current = undefined;
      if (editFrame !== null) window.cancelAnimationFrame(editFrame);
      unsubscribeDown();
      unsubscribeChange();
      window.removeEventListener("pointerdown", cancelTouch, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", clearDraft);
      window.removeEventListener("keydown", handleShortcut, true);
    };
  }, [activateTool, api, enabled, surface]);

  return { activate, active: enabled && active, draftRef, onToolbarPointerDown };
}
