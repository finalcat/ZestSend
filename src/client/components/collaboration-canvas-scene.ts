import { CaptureUpdateAction, getDataURL } from "@excalidraw/excalidraw";
import type { FileId, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { sanitizeArtBrushCustomData } from "../lib/art-brush";
import type { CanvasAsset, P2PCanvasProvider } from "../lib/p2p-canvas";
import { normalizeCanvasEmbedUrl } from "./collaboration-canvas-url";

const publishInterval = 50;
const canvasElementTypes = new Set([
  "arrow", "diamond", "ellipse", "embeddable", "freedraw", "image", "line", "rectangle", "text",
]);

function isPoint(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

export function isCanvasElement(element: OrderedExcalidrawElement): boolean {
  const hasCanvasFields = !!element && typeof element.id === "string" && canvasElementTypes.has(element.type)
    && typeof element.isDeleted === "boolean"
    && (element.index === null || typeof element.index === "string")
    && [element.x, element.y, element.width, element.height, element.angle, element.version, element.versionNonce,
      element.strokeWidth, element.roughness, element.opacity, element.seed].every(Number.isFinite)
    && typeof element.strokeColor === "string" && typeof element.backgroundColor === "string"
    && Array.isArray(element.groupIds) && element.groupIds.every((id) => typeof id === "string")
    && (element.boundElements === null || (Array.isArray(element.boundElements)
      && element.boundElements.every((item) => !!item && typeof item.id === "string" && (item.type === "text" || item.type === "arrow"))));
  if (!hasCanvasFields) return false;

  switch (element.type) {
    case "arrow":
    case "line":
      return Array.isArray(element.points) && element.points.every(isPoint);
    case "freedraw":
      return Array.isArray(element.points) && element.points.every(isPoint)
        && Array.isArray(element.pressures) && element.pressures.every(Number.isFinite);
    case "text":
      return typeof element.text === "string" && typeof element.originalText === "string";
    case "image":
      return isPoint(element.scale) && typeof element.fileId === "string";
    case "embeddable":
      return element.link === null || (typeof element.link === "string" && !!normalizeCanvasEmbedUrl(element.link));
    default:
      return true;
  }
}

function cloneCanvasElement(element: OrderedExcalidrawElement): OrderedExcalidrawElement {
  return structuredClone({
    ...element,
    customData: element.type === "freedraw" ? sanitizeArtBrushCustomData(element.customData) : undefined,
    frameId: null,
    link: element.type === "embeddable" && element.link ? normalizeCanvasEmbedUrl(element.link) : null,
  });
}

function compareElements(a: OrderedExcalidrawElement, b: OrderedExcalidrawElement) {
  const aIndex = a.index ?? "";
  const bIndex = b.index ?? "";
  if (aIndex !== bIndex) return aIndex < bIndex ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function orderScene(elements: Iterable<OrderedExcalidrawElement>): OrderedExcalidrawElement[] {
  const ordered = [...elements].sort(compareElements);
  const boundText = new Map<string, OrderedExcalidrawElement>();
  const ids = new Set(ordered.map((element) => element.id));
  const main = ordered.filter((element) => {
    if (element.type !== "text" || !element.containerId || !ids.has(element.containerId)) return true;
    boundText.set(element.containerId, element);
    return false;
  });
  return main.flatMap((element) => {
    const label = boundText.get(element.id);
    return label ? [element, label] : [element];
  });
}

export function getSharedCanvasScene(provider: P2PCanvasProvider): OrderedExcalidrawElement[] {
  const elements: OrderedExcalidrawElement[] = [];
  provider.elements.forEach((element, key) => {
    if (isCanvasElement(element) && element.id === key) elements.push(cloneCanvasElement(element));
  });
  return orderScene(elements);
}

function elementStamp(element: OrderedExcalidrawElement) {
  return `${element.version}:${element.versionNonce}:${element.index}:${element.isDeleted}`;
}

function editingElementIds(appState: AppState): Set<string> {
  const ids = new Set<string>();
  for (const element of [appState.newElement, appState.editingTextElement, appState.resizingElement]) {
    if (element) ids.add(element.id);
  }
  if (appState.selectedElementsAreBeingDragged || appState.isRotating || appState.isResizing) {
    for (const id of Object.keys(appState.selectedElementIds)) ids.add(id);
  }
  return ids;
}

export async function loadCanvasImage(
  api: ExcalidrawImperativeAPI,
  asset: CanvasAsset,
  isActive: () => boolean,
) {
  if (api.getFiles()[asset.id] || !isActive()) return;
  const dataURL = await getDataURL(new Blob([asset.bytes], { type: asset.mimeType }));
  if (!isActive()) return;
  api.addFiles([{ id: asset.id as FileId, mimeType: asset.mimeType, dataURL, created: Date.now() }]);
}

export function bindCanvasScene(
  api: ExcalidrawImperativeAPI,
  provider: P2PCanvasProvider,
  updateView: (elements: readonly OrderedExcalidrawElement[], appState: AppState) => void,
  onFeatureUsed: () => void,
) {
  const origin = Symbol("canvas scene");
  const pending = new Map<string, OrderedExcalidrawElement>();
  const loadingFiles = new Set<string>();
  let alive = true;
  let initialized = false;
  let applyingRemote = false;
  let waitingForGesture = false;
  let lastRendered = new Map<string, string>();
  let publishTimer: number | undefined;
  let remoteFrame: number | undefined;

  function loadAsset(asset: CanvasAsset) {
    if (loadingFiles.has(asset.id)) return;
    loadingFiles.add(asset.id);
    void loadCanvasImage(api, asset, () => alive)
      .catch(() => undefined)
      .finally(() => loadingFiles.delete(asset.id));
  }

  function hydrateImages(elements: readonly OrderedExcalidrawElement[]) {
    for (const element of elements) {
      if (element.type !== "image" || element.isDeleted || !element.fileId) continue;
      const asset = provider.getAsset(element.fileId);
      if (asset) loadAsset(asset);
    }
  }

  function flush() {
    if (publishTimer !== undefined) window.clearTimeout(publishTimer);
    publishTimer = undefined;
    if (!pending.size || !provider.elements.doc || provider.elements.doc.isDestroyed) return;

    provider.elements.doc.transact(() => {
      for (const [id, element] of pending) {
        const sharedElement = provider.elements.get(id);
        if (!sharedElement || elementStamp(sharedElement) !== elementStamp(element)) provider.elements.set(id, element);
      }
    }, origin);
    pending.clear();
  }

  function applyRemote() {
    remoteFrame = undefined;
    const appState = api.getAppState();
    if (appState.isLoading) return;
    const current = api.getSceneElementsIncludingDeleted();
    const activeIds = editingElementIds(appState);
    const merged = new Map(getSharedCanvasScene(provider).map((element) => [element.id, element]));

    waitingForGesture = false;
    for (const element of current) {
      if (!activeIds.has(element.id)) continue;
      for (const relation of element.boundElements ?? []) activeIds.add(relation.id);
    }
    for (const [id, element] of pending) merged.set(id, cloneCanvasElement(element));
    for (const element of current) {
      if (!activeIds.has(element.id)) continue;
      const shared = merged.get(element.id);
      if (!shared || elementStamp(shared) !== elementStamp(element)) waitingForGesture = true;
      merged.set(element.id, element);
    }

    const next = orderScene(merged.values());
    hydrateImages(next);
    if (current.length !== next.length || current.some((element, index) => (
      element.id !== next[index]?.id || elementStamp(element) !== elementStamp(next[index])
    ))) {
      applyingRemote = true;
      try {
        api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
      } finally {
        applyingRemote = false;
      }
    }

    const rendered = api.getSceneElementsIncludingDeleted();
    lastRendered = new Map(rendered.map((element) => [element.id, elementStamp(element)]));
    initialized = true;
    updateView(rendered, api.getAppState());
  }

  function queueRemote() {
    if (remoteFrame === undefined) remoteFrame = window.requestAnimationFrame(applyRemote);
  }

  function recordLocalChanges(elements: readonly OrderedExcalidrawElement[]) {
    const nextRendered = new Map<string, string>();
    let hasChanges = false;
    for (const element of elements) {
      const stamp = elementStamp(element);
      nextRendered.set(element.id, stamp);
      if (lastRendered.get(element.id) === stamp || !isCanvasElement(element)) continue;
      if (element.type === "image" && (!element.fileId || !provider.getAsset(element.fileId))) continue;
      pending.set(element.id, cloneCanvasElement(element));
      hasChanges = true;
    }
    lastRendered = nextRendered;
    if (hasChanges) {
      onFeatureUsed();
      publishTimer ??= window.setTimeout(flush, publishInterval);
    }
  }

  function commitLocalScene(update: Parameters<ExcalidrawImperativeAPI["updateScene"]>[0]) {
    api.updateScene(update);
    // The SDK emits onChange after rendering. Register local commits now so an
    // already queued remote frame merges them even if it runs before that event.
    if (initialized) recordLocalChanges(api.getSceneElementsIncludingDeleted());
  }

  const unsubscribeChange = api.onChange((_elements, appState) => {
    if (applyingRemote || appState.isLoading) return;
    if (!initialized) {
      queueRemote();
      return;
    }
    const elements = api.getSceneElementsIncludingDeleted();
    updateView(elements, appState);
    recordLocalChanges(elements);
    if (waitingForGesture && !editingElementIds(appState).size) queueRemote();
  });
  const unsubscribePointer = api.onPointerUp(flush);
  const unsubscribeAssets = provider.subscribeAssets((asset) => {
    if (api.getSceneElementsIncludingDeleted().some((element) => (
      element.type === "image" && !element.isDeleted && element.fileId === asset.id
    ))) loadAsset(asset);
  });
  const handleSharedChange: Parameters<typeof provider.elements.observe>[0] = (_event, transaction) => {
    if (transaction.origin !== origin) queueRemote();
  };

  provider.elements.observe(handleSharedChange);
  queueRemote();

  return {
    commitLocalScene,
    dispose() {
      alive = false;
      if (remoteFrame !== undefined) window.cancelAnimationFrame(remoteFrame);
      unsubscribeChange();
      unsubscribePointer();
      unsubscribeAssets();
      provider.elements.unobserve(handleSharedChange);
      flush();
    },
  };
}
