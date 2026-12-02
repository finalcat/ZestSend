import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  convertToExcalidrawElements,
  getCommonBounds,
  newElementWith,
  restoreAppState,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement, FileId, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI, ExcalidrawProps } from "@excalidraw/excalidraw/types";
import { RiDeleteBinLine, RiEditLine, RiExternalLinkLine, RiImageAddLine, RiLinkM, RiPaintBrushLine, RiStickyNoteAddLine } from "@remixicon/react";
import { type CSSProperties, type ClipboardEvent, type DragEvent, type FormEvent, type MouseEvent, type PointerEvent, type PointerEventHandler, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { CHAT_IMAGE_MIME_TYPES } from "../../shared/chat-image-limits";
import { ART_BRUSH_PRESETS, type ArtBrushSettings } from "../lib/art-brush";
import { installCanvasScriptApi } from "../lib/canvas-script-api";
import type { P2PCanvasProvider } from "../lib/p2p-canvas";
import { ArtBrushPanel } from "./art-brush-panel";
import { ART_BRUSH_TOOL, isArtBrushTool, useCanvasArtBrush } from "./canvas-art-brush";
import { useCanvasStickyNote } from "./canvas-sticky-note";
import { bindCanvasScene, getSharedCanvasScene, isCanvasElement, loadCanvasImage } from "./collaboration-canvas-scene";
import { normalizeCanvasEmbedUrl } from "./collaboration-canvas-url";
import { Dialog, DialogContent } from "./ui/dialog";
import "@excalidraw/excalidraw/index.css";
import "./collaboration-canvas.css";

type Locale = "en" | "zh";
type Point = { x: number; y: number };
type SelectedWebsite = { id: string; link: string | null; left: number; top: number };
type WebsiteEditor = { id: string; url: string; invalid: boolean };

const copy = {
  en: {
    canvas: "Shared canvas",
    artBrush: "Art brush",
    note: "Sticky note",
    image: "Insert image",
    imageError: "Choose a PNG, JPEG, WebP or GIF image up to 4 MiB.",
    embed: "Embed webpage",
    editEmbed: "Edit webpage link",
    url: "Webpage URL",
    invalidUrl: "Enter a public HTTPS address.",
    cancel: "Cancel",
    add: "Embed",
    save: "Save",
    load: "Load preview",
    open: "Open in new tab",
    fitContent: "Fit content",
    fitSelection: "Fit selection",
    clear: "Clear canvas",
    clearPrompt: "Clear all elements from the shared canvas?",
    confirm: "Confirm",
  },
  zh: {
    canvas: "共享画板",
    artBrush: "艺术画笔",
    note: "便签",
    image: "插入图像",
    imageError: "请选择不超过 4 MiB 的 PNG、JPEG、WebP 或 GIF 图片。",
    embed: "嵌入网页",
    editEmbed: "编辑网页链接",
    url: "网页地址",
    invalidUrl: "请输入公开的 HTTPS 地址。",
    cancel: "取消",
    add: "嵌入",
    save: "保存",
    load: "加载预览",
    open: "在新标签页打开",
    fitContent: "适应内容",
    fitSelection: "适应选区",
    clear: "清空画板",
    clearPrompt: "清空共享画板中的所有图元？",
    confirm: "确认",
  },
};

const canvasActions = {
  changeViewBackgroundColor: false,
  clearCanvas: true,
  export: false,
  loadScene: false,
  saveToActiveFile: false,
  saveAsImage: false,
  toggleTheme: false,
  // In 0.18.1 the action manager reads these keys at runtime for panels and shortcuts.
  copyAsPng: false,
  hyperlink: false,
  searchMenu: false,
  setFrameAsActiveTool: false,
  stats: false,
  viewMode: false,
  zenMode: false,
} as const;
const uiOptions: ExcalidrawProps["UIOptions"] = { canvasActions, tools: { image: false } };

const isEditable = (target: EventTarget | null) => target instanceof Element
  && !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");

function isExcludedEditorShortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  const command = event.ctrlKey || event.metaKey;
  if (command) return ["f", "k", "o", "s"].includes(key) || (event.shiftKey && key === "e");
  if (event.altKey) {
    return key === "/" || key === "z" || key === "r"
      || (event.shiftKey && (key === "c" || key === "d"));
  }
  return key === "?" || key === "9" || (!event.shiftKey && (key === "f" || key === "k"));
}

function getSceneCenter(appState: AppState): Point {
  return viewportCoordsToSceneCoords({
    clientX: appState.offsetLeft + appState.width / 2,
    clientY: appState.offsetTop + appState.height / 2,
  }, appState);
}

function getWebsitePosition(element: ExcalidrawElement, appState: AppState): Point {
  const [minX, , , maxY] = getCommonBounds([element]);
  const position = sceneCoordsToViewportCoords({ sceneX: minX, sceneY: maxY }, appState);
  const availableWidth = Math.min(320, Math.max(0, appState.width - 16));
  return {
    x: Math.max(8, Math.min(appState.width - availableWidth - 8, position.x - appState.offsetLeft)),
    y: Math.max(8, Math.min(appState.height - 84, position.y - appState.offsetTop + 8)),
  };
}

function insertCanvasElements(api: ExcalidrawImperativeAPI, elements: readonly ExcalidrawElement[]) {
  if (!elements.length) return;
  api.setActiveTool({ type: "selection" });
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), ...elements],
    appState: { selectedElementIds: { [elements[0]!.id]: true }, selectedGroupIds: {} },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}

function CanvasToolbarButton({ activateOnTouch, children, disabled, expanded, label, onClick, onPointerDown, pressed }: {
  activateOnTouch?: boolean;
  children: ReactNode;
  disabled?: boolean;
  expanded?: boolean;
  label: string;
  onClick: () => void;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
  pressed?: boolean;
}) {
  const tap = useRef<{ id: number; x: number; y: number } | null>(null);
  return (
    <button
      aria-expanded={expanded}
      aria-label={label}
      aria-pressed={pressed}
      className={`ToolIcon ToolIcon_type_button ToolIcon_type_button--show ToolIcon_size_medium${pressed ? " ToolIcon--selected" : ""}`}
      disabled={disabled}
      onClick={onClick}
      onPointerDown={activateOnTouch || onPointerDown ? (event) => {
        onPointerDown?.(event);
        if (activateOnTouch && event.pointerType === "touch" && event.isPrimary) {
          tap.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }
      } : undefined}
      onPointerUp={activateOnTouch ? (event) => {
        const start = tap.current;
        tap.current = null;
        // A touch following a canvas gesture may deliver pointer-up without a click.
        if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) onClick();
      } : undefined}
      onPointerCancel={activateOnTouch ? () => { tap.current = null; } : undefined}
      style={onPointerDown ? { touchAction: "none" } : activateOnTouch ? { touchAction: "manipulation" } : undefined}
      title={label}
      type="button"
    >
      <span className="ToolIcon__icon">{children}</span>
    </button>
  );
}

function useWebpageTouchControls() {
  const tap = useRef<{ control: HTMLElement; pointerId: number; x: number; y: number } | null>(null);
  const activated = useRef<HTMLElement | null>(null);
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      activated.current = null;
      tap.current = null;
      if (event.pointerType !== "touch" || !event.isPrimary || !(event.target instanceof Element)) return;
      const control = event.target.closest<HTMLElement>("button:not(:disabled), a[href]");
      if (control && event.currentTarget.contains(control)) {
        tap.current = { control, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      }
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const start = tap.current;
      tap.current = null;
      if (start?.pointerId !== event.pointerId || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8) return;
      // After drawing, Excalidraw may deliver the touch release without a click.
      activated.current = start.control;
      start.control.click();
    },
    onPointerCancel() {
      tap.current = null;
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!event.nativeEvent.isTrusted || event.detail === 0 || !(event.target instanceof Node)
        || !activated.current?.contains(event.target)) return;
      activated.current = null;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

function WebpageCard({ url, labels }: { url: string; labels: typeof copy.en }) {
  const [loaded, setLoaded] = useState(false);
  const touchControls = useWebpageTouchControls();
  return (
    <div className="zest-excalidraw-webpage" data-canvas-embed-card="" {...touchControls}>
      <div className="zest-excalidraw-webpage-controls">
        <span className="zest-excalidraw-webpage-host" title={url}>{new URL(url).hostname}</span>
        {!loaded && <button className="zest-excalidraw-webpage-action" onClick={() => setLoaded(true)} type="button">{labels.load}</button>}
        <a className="zest-excalidraw-webpage-action" href={url} rel="noopener noreferrer" target="_blank">
          <RiExternalLinkLine aria-hidden="true" />{labels.open}
        </a>
      </div>
      {loaded && <iframe
        className="zest-excalidraw-webpage-preview"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
        src={url}
        title={`${labels.embed} · ${new URL(url).hostname}`}
      />}
    </div>
  );
}

export function CollaborationCanvas({
  accent,
  locale,
  onFeatureUsed,
  provider,
  theme,
  visible,
}: {
  accent: string;
  locale: Locale;
  onFeatureUsed: () => void;
  provider: P2PCanvasProvider;
  theme: "light" | "dark";
  visible: boolean;
}) {
  const labels = copy[locale];
  const wrapper = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pointer = useRef<Point>();
  const apiActive = useRef<ExcalidrawImperativeAPI | null>(null);
  const featureCallback = useRef(onFeatureUsed);
  const visibleRef = useRef(visible);
  const scriptApi = useRef<ReturnType<typeof installCanvasScriptApi>>();
  const commitScene = useRef<ExcalidrawImperativeAPI["updateScene"]>();
  const nativeToolLock = useRef<boolean | null>(null);
  const websiteField = useRef<HTMLInputElement>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [toolbarRow, setToolbarRow] = useState<HTMLElement | null>(null);
  const [brushSettingsSlot, setBrushSettingsSlot] = useState<{ element: HTMLElement; mobile: boolean } | null>(null);
  const [artSettings, setArtSettings] = useState<ArtBrushSettings>(() => ({ ...ART_BRUSH_PRESETS.round }));
  const [artActive, setArtActive] = useState(false);
  const [artPanelOpen, setArtPanelOpen] = useState(false);
  const [elementCount, setElementCount] = useState(0);
  const [hasSelection, setHasSelection] = useState(false);
  const [selectedWebsite, setSelectedWebsite] = useState<SelectedWebsite | null>(null);
  const [websiteEditor, setWebsiteEditor] = useState<WebsiteEditor | null>(null);
  const [assetError, setAssetError] = useState(false);
  const [embedActive, setEmbedActive] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const websiteTouchControls = useWebpageTouchControls();
  const draftCanvas = useCanvasArtBrush(api, visible, artSettings);
  const stickyNote = useCanvasStickyNote(api, visible, surface);
  const showArtPanel = artActive && artPanelOpen && visible;
  const websiteEditorId = websiteEditor?.id;
  const websiteEditorVisible = !!selectedWebsite && selectedWebsite.id === websiteEditorId;
  const editorRoot = toolbarRow?.closest<HTMLElement>(".excalidraw");

  useLayoutEffect(() => {
    if (!visible || !websiteEditorVisible) return;
    websiteField.current?.focus({ preventScroll: true });
    websiteField.current?.select();
  }, [visible, websiteEditorId, websiteEditorVisible]);

  const updateView = useCallback((elements: readonly OrderedExcalidrawElement[], appState: AppState) => {
    const tool = appState.activeTool;
    const active = isArtBrushTool(tool);
    const embedding = tool.type === "embeddable";
    setArtActive(active);
    setEmbedActive(embedding);
    if (!active && !embedding && nativeToolLock.current !== null) {
      const locked = nativeToolLock.current;
      nativeToolLock.current = null;
      if (tool.locked !== locked) {
        apiActive.current?.setActiveTool(tool.type === "custom"
          ? { type: "custom", customType: tool.customType, locked }
          : { type: tool.type, locked });
      }
    }
    const visible = elements.filter((element) => !element.isDeleted);
    setElementCount(visible.length);
    const selected = visible.filter((element) => appState.selectedElementIds[element.id]);
    setHasSelection(selected.length > 0);
    const element = tool.type === "selection" && selected.length === 1 && selected[0]?.type === "embeddable"
      ? selected[0] : null;
    if (element && !appState.selectedElementsAreBeingDragged && !appState.isResizing && !appState.isRotating) {
      const { x: left, y: top } = getWebsitePosition(element, appState);
      setSelectedWebsite((current) => current?.id === element.id && current.link === element.link
        && current.left === left && current.top === top ? current : { id: element.id, link: element.link, left, top });
    } else {
      setSelectedWebsite(null);
    }
    if (element && appState.showHyperlinkPopup === "editor") {
      setWebsiteEditor((current) => current?.id === element.id
        ? current : { id: element.id, url: element.link ?? "", invalid: false });
      apiActive.current?.updateScene({
        appState: { showHyperlinkPopup: false },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    } else {
      setWebsiteEditor((current) => current?.id === element?.id ? current : null);
    }
  }, []);
  const initialData = useCallback(() => ({ elements: getSharedCanvasScene(provider) }), [provider]);

  useLayoutEffect(() => {
    featureCallback.current = onFeatureUsed;
  }, [onFeatureUsed]);

  useLayoutEffect(() => {
    visibleRef.current = visible;
    if (!visible) {
      setWebsiteEditor(null);
      setClearOpen(false);
      return;
    }
    if (!api) return;
    const refresh = window.requestAnimationFrame(() => api.refresh());
    return () => window.cancelAnimationFrame(refresh);
  }, [api, visible]);

  useLayoutEffect(() => {
    const editor = surface.current;
    if (!editor) return;

    // Excalidraw 0.18.1 remounts its toolbar and property containers at the mobile breakpoint.
    let currentRow: HTMLElement | null = null;
    let currentSettings: HTMLElement | null = null;
    const updateSlots = () => {
      if (!currentRow || !editor.contains(currentRow)) {
        const nextRow = editor.querySelector(".App-toolbar .App-toolbar__divider")?.parentElement ?? null;
        if (nextRow !== currentRow) {
          currentRow = nextRow;
          setToolbarRow(nextRow);
        }
      }
      if (!currentSettings || !editor.contains(currentSettings)) {
        const desktop = editor.querySelector<HTMLElement>(".App-menu_top__left");
        const settings = desktop ?? editor.querySelector<HTMLElement>(".excalidraw--mobile .App-bottom-bar > .Island");
        if (settings !== currentSettings) {
          currentSettings = settings;
          setBrushSettingsSlot(settings ? { element: settings, mobile: !desktop } : null);
        }
      }
    };

    const observer = new MutationObserver(updateSlots);
    observer.observe(editor, { childList: true, subtree: true });
    updateSlots();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!api) return;
    apiActive.current = api;
    const sessionDocument = provider.elements.doc;
    const disposeScripts = () => {
      scriptApi.current?.dispose();
      scriptApi.current = undefined;
    };
    const binding = bindCanvasScene(api, provider, (elements, appState) => {
      updateView(elements, appState);
      if (!scriptApi.current && sessionDocument && !sessionDocument.isDestroyed) {
        scriptApi.current = installCanvasScriptApi({
          editor: api,
          commitScene: binding.commitLocalScene,
          getSurface: () => surface.current,
          isVisible: () => visibleRef.current,
          isSessionActive: () => apiActive.current === api && !sessionDocument.isDestroyed,
        });
      }
    }, () => featureCallback.current());
    commitScene.current = binding.commitLocalScene;
    sessionDocument?.on("destroy", disposeScripts);
    return () => {
      apiActive.current = null;
      commitScene.current = undefined;
      sessionDocument?.off("destroy", disposeScripts);
      disposeScripts();
      binding.dispose();
    };
  }, [api, provider, updateView]);

  useLayoutEffect(() => {
    const root = wrapper.current;
    if (!root || !visible) return;
    const restrictShortcuts = (event: KeyboardEvent) => {
      const inside = event.target instanceof Node && root.contains(event.target);
      // The editor's command palette installs its own window capture listener.
      const commandPalette = (event.ctrlKey || event.metaKey) && !event.altKey
        && (event.key === "/" || (event.shiftKey && event.key.toLowerCase() === "p"));
      if (commandPalette) {
        event.stopImmediatePropagation();
        if (inside && !isEditable(event.target)) event.preventDefault();
      } else if (inside && !isEditable(event.target) && isExcludedEditorShortcut(event)) {
        event.stopPropagation();
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", restrictShortcuts, true);
    return () => window.removeEventListener("keydown", restrictShortcuts, true);
  }, [visible]);

  function focusDrawingSurface() {
    wrapper.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
  }

  function openArtBrush() {
    if (!api || !visible) return;
    const tool = api.getAppState().activeTool;
    if (!isArtBrushTool(tool)) {
      // The SDK returns unlocked custom tools to selection after pointer-up.
      nativeToolLock.current ??= tool.locked;
      api.setActiveTool({ type: "custom", customType: ART_BRUSH_TOOL, locked: true });
    }
    setArtPanelOpen(true);
    focusDrawingSurface();
  }

  function closeArtPanel() {
    setArtPanelOpen(false);
    focusDrawingSurface();
  }

  function activateWebsiteTool() {
    if (!api || !visible) return;
    nativeToolLock.current ??= api.getAppState().activeTool.locked;
    api.setActiveTool({ type: "embeddable", locked: false });
    focusDrawingSurface();
  }

  function closeWebsiteEditor() {
    setWebsiteEditor(null);
    focusDrawingSurface();
  }

  function saveWebsite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!api || !visible || !websiteEditor) return;
    const href = normalizeCanvasEmbedUrl(websiteEditor.url);
    if (!href) {
      setWebsiteEditor({ ...websiteEditor, invalid: true });
      return;
    }
    const elements = api.getSceneElementsIncludingDeleted();
    const current = elements.find((element) => element.id === websiteEditor.id && !element.isDeleted);
    if (current?.type === "embeddable" && current.link !== href) {
      api.updateScene({
        elements: elements.map((element) => element.id === current.id
          ? { ...element, link: href, version: element.version + 1, versionNonce: crypto.getRandomValues(new Uint32Array(1))[0]!, updated: Date.now() }
          : element),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    }
    closeWebsiteEditor();
  }

  function clearCanvas() {
    if (!api || !visible || !commitScene.current) return;
    scriptApi.current?.stop();
    const elements = api.getSceneElementsIncludingDeleted();
    const {
      theme, penMode, penDetected, exportBackground, exportEmbedScene,
      gridSize, gridStep, gridModeEnabled, stats, pasteDialog, activeTool,
    } = api.getAppState();
    commitScene.current({
      elements: elements.map((element) => element.isDeleted ? element : newElementWith(element, { isDeleted: true })),
      appState: {
        ...restoreAppState(undefined, null),
        theme, penMode, penDetected, exportBackground, exportEmbedScene,
        gridSize, gridStep, gridModeEnabled, stats, pasteDialog,
        activeTool: activeTool.type === "image" ? { ...activeTool, type: "selection" } : activeTool,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    setClearOpen(false);
  }

  async function addImages(files: readonly File[], at?: Point) {
    if (!api || !visible || !files.length) return;
    const active = () => apiActive.current === api;
    setAssetError(false);
    for (const [index, file] of files.entries()) {
      if (!active()) return;
      try {
        const asset = await provider.storeImage(file);
        await loadCanvasImage(api, asset, active);
        if (!active()) return;
        const appState = api.getAppState();
        const scale = Math.min(1, appState.width * 0.75 / appState.zoom.value / asset.width, appState.height * 0.75 / appState.zoom.value / asset.height);
        const width = Math.max(1, Math.round(asset.width * scale));
        const height = Math.max(1, Math.round(asset.height * scale));
        const center = at ?? getSceneCenter(appState);
        insertCanvasElements(api, convertToExcalidrawElements([{
          type: "image",
          fileId: asset.id as FileId,
          x: center.x - width / 2 + index * 20,
          y: center.y - height / 2 + index * 20,
          width,
          height,
          status: "saved",
        }]));
        focusDrawingSurface();
      } catch {
        if (active()) setAssetError(true);
      }
    }
  }

  function dropImages(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (api) {
      void addImages(
        [...event.dataTransfer.files],
        viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, api.getAppState()),
      );
    }
  }

  function pasteText(text: string) {
    if (!api || !text.trim()) return;
    const { x, y } = pointer.current ?? getSceneCenter(api.getAppState());
    insertCanvasElements(api, convertToExcalidrawElements([{ type: "text", text, x, y }]));
  }

  function pasteFiles(event: ClipboardEvent<HTMLDivElement>) {
    if (isEditable(event.target)) return;
    const files = [...event.clipboardData.files];
    if (files.length) {
      event.preventDefault();
      event.stopPropagation();
      void addImages(files, pointer.current);
      return;
    }
    if (/<(?:iframe|img|picture|svg|video)\b/i.test(event.clipboardData.getData("text/html"))) {
      event.preventDefault();
      event.stopPropagation();
      pasteText(event.clipboardData.getData("text/plain"));
    }
  }

  const handlePaste: NonNullable<ExcalidrawProps["onPaste"]> = (data) => {
    if (data.programmaticAPI) return false;
    if (data.elements) return data.elements.every((element) => {
      const ordered = element as OrderedExcalidrawElement;
      return isCanvasElement(ordered) && (ordered.type === "embeddable" || !ordered.link)
        && (ordered.type !== "image" || !!(ordered.fileId && provider.getAsset(ordered.fileId)));
    });
    pasteText(data.text ?? "");
    return false;
  };

  return (
    <div
      aria-label={labels.canvas}
      className="zest-excalidraw"
      data-canvas-element-count={elementCount}
      data-collaboration-canvas=""
      data-editor-theme={theme}
      data-exiting={visible ? undefined : ""}
      onDragOverCapture={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = event.dataTransfer.types.includes("Files") ? "copy" : "none";
      }}
      onDropCapture={dropImages}
      onPasteCapture={pasteFiles}
      ref={wrapper}
      role="region"
      style={{ "--zest-canvas-accent": accent } as CSSProperties}
    >
      <input
        accept={CHAT_IMAGE_MIME_TYPES.join(",")}
        hidden
        multiple
        onChange={(event) => {
          void addImages([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
        ref={picker}
        type="file"
      />
      {toolbarRow && createPortal(
        <div className="zest-excalidraw-toolbar-extension">
          <CanvasToolbarButton
            activateOnTouch
            disabled={!api}
            expanded={showArtPanel}
            label={labels.artBrush}
            onClick={openArtBrush}
            pressed={artActive}
          >
            <RiPaintBrushLine aria-hidden="true" />
          </CanvasToolbarButton>
          <CanvasToolbarButton activateOnTouch disabled={!api} label={labels.note} onClick={stickyNote.activate} onPointerDown={stickyNote.onToolbarPointerDown} pressed={stickyNote.active}>
            <RiStickyNoteAddLine aria-hidden="true" />
          </CanvasToolbarButton>
          <CanvasToolbarButton disabled={!api} label={labels.image} onClick={() => picker.current?.click()}>
            <RiImageAddLine aria-hidden="true" />
          </CanvasToolbarButton>
          <CanvasToolbarButton activateOnTouch disabled={!api} label={labels.embed} onClick={activateWebsiteTool} pressed={embedActive}>
            <RiLinkM aria-hidden="true" />
          </CanvasToolbarButton>
        </div>,
        toolbarRow,
      )}
      <div className="zest-excalidraw-surface" ref={surface}>
        <div aria-hidden className="zest-canvas-sticky-note-draft" hidden ref={stickyNote.draftRef} />
        <Excalidraw
          aiEnabled={false}
          excalidrawAPI={setApi}
          handleKeyboardGlobally={false}
          initialData={initialData}
          langCode={locale === "zh" ? "zh-CN" : "en"}
          onLinkOpen={(_element, event) => event.preventDefault()}
          onPaste={handlePaste}
          onPointerUpdate={({ pointer: scenePoint }) => { pointer.current = scenePoint; }}
          renderEmbeddable={(element) => {
            const address = element.link && normalizeCanvasEmbedUrl(element.link);
            return address ? <WebpageCard key={address} labels={labels} url={address} /> : <div />;
          }}
          theme={theme}
          UIOptions={uiOptions}
          validateEmbeddable={(value) => !!normalizeCanvasEmbedUrl(value)}
        >
          <MainMenu>
            <MainMenu.Item disabled={!elementCount} onSelect={() => api?.scrollToContent(undefined, { fitToContent: true })} shortcut="Shift+1">
              {labels.fitContent}
            </MainMenu.Item>
            <MainMenu.Item
              disabled={!hasSelection}
              onSelect={() => {
                if (!api) return;
                const selectedIds = api.getAppState().selectedElementIds;
                const selection = api.getSceneElements().filter((element) => selectedIds[element.id]);
                if (selection.length) api.scrollToContent(selection, { fitToContent: true });
              }}
              shortcut="Shift+3"
            >
              {labels.fitSelection}
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item data-testid="clear-canvas-button" icon={<RiDeleteBinLine />} onSelect={() => setClearOpen(true)}>
              {labels.clear}
            </MainMenu.Item>
          </MainMenu>
        </Excalidraw>
        <canvas aria-hidden="true" className="zest-excalidraw-art-draft" data-art-brush-draft="" ref={draftCanvas} />
        {showArtPanel && brushSettingsSlot && createPortal(
          <ArtBrushPanel
            locale={locale}
            mobile={brushSettingsSlot.mobile}
            onClose={closeArtPanel}
            onSettingsChange={setArtSettings}
            settings={artSettings}
          />,
          brushSettingsSlot.element,
        )}
        {visible && selectedWebsite && editorRoot && createPortal(
          <div
            className="Island zest-excalidraw-web-editor"
            data-canvas-embed-editor=""
            style={{ left: selectedWebsite.left, top: selectedWebsite.top }}
            {...websiteTouchControls}
          >
            {websiteEditorVisible && websiteEditor ? (
              <form
                className="zest-excalidraw-web-form"
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Escape") closeWebsiteEditor();
                }}
                onSubmit={saveWebsite}
              >
                <input
                  aria-invalid={websiteEditor.invalid}
                  aria-label={labels.url}
                  autoComplete="off"
                  inputMode="url"
                  onChange={(event) => setWebsiteEditor({ ...websiteEditor, url: event.currentTarget.value, invalid: false })}
                  placeholder="https://"
                  ref={websiteField}
                  type="text"
                  value={websiteEditor.url}
                />
                <button className="zest-excalidraw-tool" type="submit">{selectedWebsite.link ? labels.save : labels.add}</button>
                <button aria-label={labels.cancel} className="zest-excalidraw-web-cancel" onClick={closeWebsiteEditor} title={labels.cancel} type="button">×</button>
                {websiteEditor.invalid && <span className="zest-excalidraw-error" role="alert">{labels.invalidUrl}</span>}
              </form>
            ) : (
              <button
                aria-label={labels.editEmbed}
                className="zest-excalidraw-tool"
                onClick={() => setWebsiteEditor({ id: selectedWebsite.id, url: selectedWebsite.link ?? "", invalid: false })}
                title={labels.editEmbed}
                type="button"
              >
                <RiEditLine aria-hidden="true" />
              </button>
            )}
          </div>,
          editorRoot,
        )}
        {assetError && (
          <div className="zest-excalidraw-asset-notice zest-excalidraw-error" role="status">{labels.imageError}</div>
        )}
      </div>
      <Dialog open={visible && clearOpen} onOpenChange={setClearOpen}>
        <DialogContent aria-labelledby="zest-canvas-clear-title" className="!max-w-sm">
          <div className="space-y-4 p-6">
            <h2 className="text-lg font-semibold" id="zest-canvas-clear-title">{labels.clear}</h2>
            <p className="text-sm">{labels.clearPrompt}</p>
            <div className="flex justify-end gap-2">
              <button className="zest-excalidraw-tool" data-dialog-autofocus onClick={() => setClearOpen(false)} type="button">{labels.cancel}</button>
              <button className="zest-excalidraw-tool" onClick={clearCanvas} type="button">{labels.confirm}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
