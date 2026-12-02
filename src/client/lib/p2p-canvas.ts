import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import * as Y from "yjs";

import { CHAT_IMAGE_MIME_TYPES, type ChatImageMimeType } from "../../shared/chat-image-limits";
import { inspectChatImage } from "./chat-image-inspection";
import type { NativeWebRTCSession } from "./webrtc";

// Frames 0 through 2 belong to the text collaboration provider.
const enum CanvasFrame {
  StateVector = 3,
  ScenePart = 4,
  AssetRequest = 5,
  AssetPart = 6,
}

export const CANVAS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const maxFrameBytes = 16 * 1024;
const maxSceneUpdateBytes = 32 * 1024 * 1024;
const maxBufferedBytes = 256 * 1024;
const maxFramesPerFlush = 16;
const retryDelay = 16;
const editBatchDelay = 32;
const assetIdLength = 64;
const assetIdPattern = /^[0-9a-f]{64}$/;
const assetPartHeader = 2 + assetIdLength;
const partHeaderBytes = 8;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type CanvasAsset = {
  id: string;
  mimeType: ChatImageMimeType;
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
};

type CanvasTransport = Pick<NativeWebRTCSession,
  "collaborationBufferedAmount" | "sendCollaboration" | "subscribeCollaboration" | "subscribeCollaborationStatus">;
type Transfer = { bytes: Uint8Array; offset: number };
type IncomingTransfer = { bytes: Uint8Array<ArrayBuffer>; offset: number };
type OutgoingAsset = Transfer & { asset: CanvasAsset };
type IncomingAsset = IncomingTransfer & { id: string; mimeType: ChatImageMimeType };

function message(type: CanvasFrame, payload: Uint8Array): ArrayBuffer {
  const frame = new Uint8Array(payload.length + 1);
  frame[0] = type;
  frame.set(payload, 1);
  return frame.buffer;
}

function partMessage(type: CanvasFrame, transfer: Transfer, assetHeader?: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = assetHeader ? assetPartHeader : 1;
  const payloadOffset = header + partHeaderBytes;
  const payload = transfer.bytes.subarray(transfer.offset, transfer.offset + maxFrameBytes - payloadOffset);
  const frame = new Uint8Array(payloadOffset + payload.length);
  frame[0] = type;
  if (assetHeader) frame.set(assetHeader, 1);
  const view = new DataView(frame.buffer);
  view.setUint32(header, transfer.bytes.length);
  view.setUint32(header + 4, transfer.offset);
  frame.set(payload, payloadOffset);
  return frame;
}

function readPart(
  frame: ArrayBuffer,
  header: number,
  limit: number,
  previous: IncomingTransfer | null,
): IncomingTransfer | null {
  const payloadOffset = header + partHeaderBytes;
  if (frame.byteLength <= payloadOffset) return null;
  const view = new DataView(frame);
  const total = view.getUint32(header);
  const offset = view.getUint32(header + 4);
  const payload = new Uint8Array(frame, payloadOffset);
  if (!total || total > limit || offset + payload.length > total) return null;
  const transfer = offset === 0 ? { bytes: new Uint8Array(total), offset: 0 } : previous;
  if (!transfer || transfer.bytes.length !== total || transfer.offset !== offset) return null;
  transfer.bytes.set(payload, offset);
  transfer.offset += payload.length;
  return transfer;
}

async function assetFromBlob(
  file: Blob,
  mimeType: ChatImageMimeType,
  received?: Uint8Array<ArrayBuffer>,
): Promise<CanvasAsset> {
  const { width, height } = await inspectChatImage(file);
  const bytes = received ?? new Uint8Array(await file.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const id = Array.from(hash, (value) => value.toString(16).padStart(2, "0")).join("");
  return { id, mimeType, bytes, width, height };
}

/** Owns one room-session scene and its images, including while the editor is closed. */
export class P2PCanvasProvider {
  private readonly document = new Y.Doc();
  readonly elements = this.document.getMap<OrderedExcalidrawElement>("elements");

  private readonly assets = new Map<string, CanvasAsset>();
  private readonly listeners = new Set<(asset: CanvasAsset) => void>();
  private readonly missing = new Set<string>();
  private readonly requested = new Set<string>();
  private readonly toSend = new Set<string>();
  private readonly validating = new Set<string>();
  private readonly updates: Uint8Array[] = [];
  private readonly unsubscribeMessage: () => void;
  private readonly unsubscribeStatus: () => void;

  private connected = false;
  private peerReady = false;
  private destroyed = false;
  private dirtyAssets = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stateVector: ArrayBuffer | null = null;
  private outgoingScene: Transfer | null = null;
  private incomingScene: IncomingTransfer | null = null;
  private outgoingAsset: OutgoingAsset | null = null;
  private incomingAsset: IncomingAsset | null = null;

  constructor(private readonly session: CanvasTransport) {
    this.elements.observe(this.handleElementsChanged);
    this.document.on("update", this.handleDocumentUpdate);
    this.unsubscribeMessage = session.subscribeCollaboration(this.handleMessage);
    this.unsubscribeStatus = session.subscribeCollaborationStatus(this.handleTransportStatus);
  }

  async storeImage(file: Blob): Promise<CanvasAsset> {
    const mimeType = CHAT_IMAGE_MIME_TYPES.find((type) => type === file.type);
    if (!mimeType) throw new TypeError("Unsupported canvas image type.");
    if (!file.size || file.size > CANVAS_IMAGE_MAX_BYTES) throw new RangeError("Canvas images must be at most 4 MiB.");
    if (this.destroyed) throw new Error("The canvas session has closed.");
    const asset = await assetFromBlob(file, mimeType);
    if (this.destroyed) throw new Error("The canvas session has closed.");
    return this.rememberAsset(asset);
  }

  getAsset(id: string): CanvasAsset | undefined {
    return this.assets.get(id);
  }

  subscribeAssets(listener: (asset: CanvasAsset) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeStatus();
    this.unsubscribeMessage();
    this.handleTransportStatus(false);
    this.elements.unobserve(this.handleElementsChanged);
    this.document.off("update", this.handleDocumentUpdate);
    this.document.destroy();
    this.assets.clear();
    this.listeners.clear();
    this.missing.clear();
    this.validating.clear();
  }

  private rememberAsset(asset: CanvasAsset): CanvasAsset {
    const existing = this.assets.get(asset.id);
    if (existing) return existing;
    this.assets.set(asset.id, asset);
    this.requested.delete(asset.id);
    this.missing.delete(asset.id);
    for (const listener of this.listeners) listener(asset);
    return asset;
  }

  private handleElementsChanged = (event: Y.YMapEvent<OrderedExcalidrawElement>): void => {
    for (const [id, { oldValue }] of event.changes.keys) {
      if (oldValue?.type !== "image" && this.elements.get(id)?.type !== "image") continue;
      this.dirtyAssets = true;
      this.schedule(editBatchDelay);
      return;
    }
  };

  private handleDocumentUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === this || !this.peerReady) return;
    this.updates.push(update);
    this.schedule(editBatchDelay);
  };

  private handleTransportStatus = (ready: boolean): void => {
    this.connected = ready;
    this.peerReady = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.stateVector = null;
    this.updates.length = 0;
    this.outgoingScene = this.incomingScene = null;
    this.outgoingAsset = this.incomingAsset = null;
    this.requested.clear();
    this.toSend.clear();
    if (ready) {
      this.stateVector = message(CanvasFrame.StateVector, Y.encodeStateVector(this.document));
      this.schedule();
    }
  };

  private handleMessage = (frame: ArrayBuffer): void => {
    if (!this.connected || !frame.byteLength || frame.byteLength > maxFrameBytes) return;
    const bytes = new Uint8Array(frame);
    if (bytes[0] === CanvasFrame.StateVector) {
      try {
        this.updates.push(Y.encodeStateAsUpdate(this.document, bytes.subarray(1)));
        this.peerReady = true;
        this.schedule();
      } catch {
        // Invalid state vectors do not affect other collaboration messages.
      }
      return;
    }
    if (!this.peerReady) return;
    if (bytes[0] === CanvasFrame.ScenePart) {
      this.incomingScene = readPart(frame, 1, maxSceneUpdateBytes, this.incomingScene);
      if (this.incomingScene && this.incomingScene.offset === this.incomingScene.bytes.length) {
        const update = this.incomingScene.bytes;
        this.incomingScene = null;
        try {
          Y.applyUpdate(this.document, update, this);
        } catch {
          // Leave the current scene usable after a malformed update.
        }
      }
    } else if (bytes[0] === CanvasFrame.AssetRequest && bytes.length === 1 + assetIdLength) {
      const id = decoder.decode(bytes.subarray(1));
      if (this.assets.has(id) && this.outgoingAsset?.asset.id !== id) {
        this.toSend.add(id);
        this.schedule();
      }
    } else if (bytes[0] === CanvasFrame.AssetPart && bytes.length > assetPartHeader + partHeaderBytes) {
      this.handleAssetPart(frame, bytes);
    }
  };

  private handleAssetPart(frame: ArrayBuffer, bytes: Uint8Array): void {
    const mimeType = CHAT_IMAGE_MIME_TYPES[bytes[1]!];
    const id = decoder.decode(bytes.subarray(2, assetPartHeader));
    if (!mimeType || !this.requested.has(id) || this.validating.has(id)) return;
    const previous = this.incomingAsset?.id === id && this.incomingAsset.mimeType === mimeType ? this.incomingAsset : null;
    const transfer = readPart(frame, assetPartHeader, CANVAS_IMAGE_MAX_BYTES, previous);
    this.incomingAsset = transfer ? { ...transfer, id, mimeType } : null;
    if (!this.incomingAsset || this.incomingAsset.offset !== this.incomingAsset.bytes.length) return;
    const { bytes: received } = this.incomingAsset;
    this.incomingAsset = null;
    this.validating.add(id);
    void assetFromBlob(new Blob([received], { type: mimeType }), mimeType, received).then((asset) => {
      if (!this.destroyed && asset.id === id) this.rememberAsset(asset);
    }).catch(() => {
      // The peer's invalid image must never be added to the editor's files.
    }).finally(() => {
      this.validating.delete(id);
      this.schedule();
    });
  }

  private refreshMissingAssets(): void {
    if (!this.dirtyAssets) return;
    this.dirtyAssets = false;
    this.missing.clear();
    for (const element of this.elements.values()) {
      if (element?.type !== "image" || element.isDeleted || typeof element.fileId !== "string"
        || !assetIdPattern.test(element.fileId) || this.assets.has(element.fileId)) continue;
      this.missing.add(element.fileId);
    }
    for (const id of this.requested) if (!this.missing.has(id)) this.requested.delete(id);
  }

  private schedule(delay = 0): void {
    if (!this.connected || this.timer !== undefined) return;
    this.timer = setTimeout(this.flush, delay);
  }

  private flush = (): void => {
    this.timer = undefined;
    if (!this.connected) return;
    if (this.peerReady) this.refreshMissingAssets();
    const requests = [...this.missing].filter((id) => !this.requested.has(id) && !this.validating.has(id));
    for (let index = 0; index < maxFramesPerFlush; index += 1) {
      const readyWork = this.peerReady && (
        requests.length || this.outgoingScene || this.updates.length || this.outgoingAsset || this.toSend.size
      );
      if (!this.stateVector && !readyWork) return;
      if (this.session.collaborationBufferedAmount >= maxBufferedBytes) break;
      if (this.stateVector) {
        if (!this.session.sendCollaboration(this.stateVector)) break;
        this.stateVector = null;
      } else if (requests.length) {
        const id = requests[0]!;
        if (!this.session.sendCollaboration(message(CanvasFrame.AssetRequest, encoder.encode(id)))) break;
        this.requested.add(id);
        requests.shift();
      } else if (this.outgoingScene || this.updates.length) {
        if (!this.sendScenePart()) break;
      } else if (!this.sendAssetPart()) {
        break;
      }
    }
    this.schedule(retryDelay);
  };

  private sendScenePart(): boolean {
    if (!this.outgoingScene) {
      let batchSize = 0;
      let updateCount = 0;
      for (const update of this.updates) {
        if (updateCount && batchSize + update.length > maxSceneUpdateBytes) break;
        batchSize += update.length;
        updateCount += 1;
      }
      const updates = this.updates.splice(0, updateCount);
      const bytes = updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);
      if (bytes.length > maxSceneUpdateBytes) return false;
      this.outgoingScene = { bytes, offset: 0 };
    }
    if (!this.sendPart(CanvasFrame.ScenePart, this.outgoingScene)) return false;
    if (this.outgoingScene.offset === this.outgoingScene.bytes.length) this.outgoingScene = null;
    return true;
  }

  private sendAssetPart(): boolean {
    if (!this.outgoingAsset) {
      const id = this.toSend.values().next().value!;
      const asset = this.assets.get(id)!;
      this.toSend.delete(id);
      this.outgoingAsset = { asset, bytes: asset.bytes, offset: 0 };
    }
    const { asset } = this.outgoingAsset;
    const header = new Uint8Array(1 + assetIdLength);
    header[0] = CHAT_IMAGE_MIME_TYPES.indexOf(asset.mimeType);
    header.set(encoder.encode(asset.id), 1);
    if (!this.sendPart(CanvasFrame.AssetPart, this.outgoingAsset, header)) return false;
    if (this.outgoingAsset.offset === asset.bytes.length) this.outgoingAsset = null;
    return true;
  }

  private sendPart(type: CanvasFrame, transfer: Transfer, assetHeader?: Uint8Array): boolean {
    const frame = partMessage(type, transfer, assetHeader);
    if (!this.session.sendCollaboration(frame.buffer)) return false;
    transfer.offset += frame.length - (assetHeader ? assetPartHeader : 1) - partHeaderBytes;
    return true;
  }
}
