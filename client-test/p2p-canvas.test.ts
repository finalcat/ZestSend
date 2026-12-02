import type { FileId, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_IMAGE_MAX_BYTES, P2PCanvasProvider } from "../src/client/lib/p2p-canvas";

const sceneFrame = 4;
const requestFrame = 5;
const assetFrame = 6;

class CanvasChannel {
  collaborationBufferedAmount = 0;
  readonly frames: ArrayBuffer[] = [];
  peer?: CanvasChannel;
  ready = false;
  pauseAsset = false;
  corruptAsset = false;
  private onMessage?: (data: ArrayBuffer) => void;
  private onStatus?: (ready: boolean) => void;

  subscribeCollaboration(listener: (data: ArrayBuffer) => void) {
    this.onMessage = listener;
    return () => { this.onMessage = undefined; };
  }

  subscribeCollaborationStatus(listener: (ready: boolean) => void) {
    this.onStatus = listener;
    listener(this.ready);
    return () => { this.onStatus = undefined; };
  }

  setReady(ready: boolean) {
    this.ready = ready;
    this.onStatus?.(ready);
  }

  sendCollaboration(data: ArrayBuffer): boolean {
    if (!this.ready || !this.peer?.ready) return false;
    const frame = data.slice(0);
    const bytes = new Uint8Array(frame);
    if (bytes[0] === assetFrame) {
      if (this.pauseAsset) this.collaborationBufferedAmount = Infinity;
      if (this.corruptAsset) bytes[bytes.length - 1] ^= 1;
    }
    this.frames.push(frame);
    this.peer.onMessage?.(frame);
    return true;
  }

  count(type: number): number {
    return this.frames.filter((frame) => new Uint8Array(frame)[0] === type).length;
  }
}

const providers: P2PCanvasProvider[] = [];
afterEach(() => providers.splice(0).forEach((provider) => provider.destroy()));

function pair() {
  const left = new CanvasChannel();
  const right = new CanvasChannel();
  left.peer = right;
  right.peer = left;
  const sender = new P2PCanvasProvider(left);
  const receiver = new P2PCanvasProvider(right);
  providers.push(sender, receiver);
  const connect = (ready: boolean) => {
    left.setReady(ready);
    right.setReady(ready);
  };
  return { sender, receiver, left, right, connect };
}

function freedraw(id: string, points: [number, number][] = [[0, 0], [10, 15]]): OrderedExcalidrawElement {
  // The transport treats scene payloads as opaque. Omit rendering fields here.
  return { id, type: "freedraw", points, isDeleted: false } as unknown as OrderedExcalidrawElement;
}

function image(fileId: string, isDeleted = false): OrderedExcalidrawElement {
  return { id: "image", type: "image", fileId: fileId as FileId, isDeleted } as OrderedExcalidrawElement;
}

function png(): Blob {
  // Wrap the payload in a valid PNG ancillary chunk to exercise actual
  // fragmentation without browser codecs in these transport tests.
  const onePixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jmY4AAAAASUVORK5CYII=",
    "base64",
  );
  const metadata = Buffer.concat([Buffer.from("Description\0"), Buffer.alloc(48 * 1024, "a")]);
  const chunk = Buffer.alloc(12 + metadata.length);
  chunk.writeUInt32BE(metadata.length);
  chunk.write("tEXt", 4);
  metadata.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return new Blob([Uint8Array.from(onePixel.subarray(0, 33)), Uint8Array.from(chunk), Uint8Array.from(onePixel.subarray(33))], {
    type: "image/png",
  });
}

describe("room canvas synchronization", () => {
  it("recovers a long scene using bounded frames and preserves concurrent changes", async () => {
    const { sender, receiver, left, right, connect } = pair();
    const points = Array.from({ length: 12_000 }, (_, index): [number, number] => [index / 3, index / 7]);
    sender.elements.set("long", freedraw("long", points));
    receiver.elements.set("from-receiver", freedraw("from-receiver"));
    left.collaborationBufferedAmount = Infinity;
    connect(true);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(left.frames).toHaveLength(0);
    left.collaborationBufferedAmount = 0;
    await vi.waitFor(() => {
      expect(receiver.elements.get("long")).toEqual(freedraw("long", points));
      expect(sender.elements.get("from-receiver")).toEqual(freedraw("from-receiver"));
    });
    expect(left.count(sceneFrame)).toBeGreaterThan(1);
    expect(Math.max(...[...left.frames, ...right.frames].map((frame) => frame.byteLength))).toBeLessThanOrEqual(16 * 1024);
  });

  it("requests an image after its scene element and restarts an interrupted transfer", async () => {
    const { sender, receiver, left, right, connect } = pair();
    const receive = vi.fn();
    receiver.subscribeAssets(receive);
    connect(true);
    const asset = await sender.storeImage(png());
    expect(await sender.storeImage(png())).toBe(asset);
    expect(receiver.getAsset(asset.id)).toBeUndefined();

    left.pauseAsset = true;
    sender.elements.set("image", image(asset.id));
    await vi.waitFor(() => expect(left.count(assetFrame)).toBe(1));
    expect(receiver.elements.get("image")).toEqual(image(asset.id));
    expect(right.count(requestFrame)).toBe(1);
    expect(receive).not.toHaveBeenCalled();

    connect(false);
    left.pauseAsset = false;
    left.collaborationBufferedAmount = 0;
    receiver.elements.set("offline", freedraw("offline"));
    connect(true);
    await vi.waitFor(() => {
      expect(receiver.getAsset(asset.id)).toEqual(asset);
      expect(sender.elements.get("offline")).toEqual(freedraw("offline"));
    });
    expect(receive).toHaveBeenCalledExactlyOnceWith(asset);
    expect(right.count(requestFrame)).toBe(2);
    expect(left.count(assetFrame)).toBeGreaterThan(2);
    expect(Math.max(...left.frames.map((frame) => frame.byteLength))).toBeLessThanOrEqual(16 * 1024);

    sender.elements.set("image", image(asset.id, true));
    await vi.waitFor(() => expect(receiver.elements.get("image")?.isDeleted).toBe(true));
    sender.elements.set("image", image(asset.id));
    await vi.waitFor(() => expect(receiver.elements.get("image")?.isDeleted).toBe(false));
    expect(receiver.getAsset(asset.id)).toEqual(asset);
    expect(right.count(requestFrame)).toBe(2);
  });

  it("validates local image bounds and rejects altered bytes from the peer", async () => {
    const { sender, receiver, left, connect } = pair();
    await expect(sender.storeImage(new Blob(["<svg/>"], { type: "image/svg+xml" }))).rejects.toThrow("Unsupported");
    await expect(sender.storeImage(new Blob([new Uint8Array(CANVAS_IMAGE_MAX_BYTES + 1)], { type: "image/png" })))
      .rejects.toThrow("4 MiB");
    await expect(sender.storeImage(new Blob(["invalid"], { type: "image/png" }))).rejects.toThrow();

    const asset = await sender.storeImage(png());
    left.corruptAsset = true;
    connect(true);
    sender.elements.set("image", image(asset.id));
    await vi.waitFor(() => expect(left.count(assetFrame)).toBeGreaterThan(3));

    connect(false);
    left.corruptAsset = false;
    connect(true);
    await vi.waitFor(() => expect(receiver.getAsset(asset.id)).toEqual(asset));
    // Requiring a second transfer proves the altered first transfer was not cached.
    expect(left.count(assetFrame)).toBe(8);
  });
});
