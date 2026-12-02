import { randomInt } from "node:crypto";
import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

type SplitProbe = {
  channels: Array<{ peer: RTCPeerConnection; channel: RTCDataChannel }>;
  signalingSockets: WebSocket[];
};
declare global { interface Window { __splitProbe: SplitProbe } }

async function probe(page: Page) {
  await page.addInitScript(() => {
    const state: SplitProbe = { channels: [], signalingSockets: [] };
    window.__splitProbe = state;
    const observed = new WeakSet<RTCDataChannel>();
    const attach = (peer: RTCPeerConnection, channel: RTCDataChannel) => {
      if (observed.has(channel)) return;
      observed.add(channel); state.channels.push({ peer, channel });
    };
    window.WebSocket = new Proxy(window.WebSocket, { construct(target, args, newTarget) {
      const socket = Reflect.construct(target, args, newTarget) as WebSocket;
      if (String(args[0]).includes("/api/rooms/")) state.signalingSockets.push(socket);
      return socket;
    } });
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, { construct(target, args, newTarget) {
      const peer = Reflect.construct(target, args, newTarget) as RTCPeerConnection;
      const create = peer.createDataChannel.bind(peer);
      peer.createDataChannel = (...parameters) => { const channel = create(...parameters); attach(peer, channel); return channel; };
      peer.addEventListener("datachannel", ({ channel }) => attach(peer, channel));
      return peer;
    } });
  });
}

async function connected(page: Page) {
  await expect.poll(() => page.evaluate(() => window.__splitProbe.channels
    .filter(({ peer, channel }) => peer.connectionState === "connected" && channel.readyState === "open")
    .map(({ channel }) => channel.label).sort()), { timeout: 40_000 })
    .toEqual(["bulk", "collaboration", "control", "interactive"]);
}

async function openChat(page: Page) {
  const input = page.getByRole("textbox", { name: "Write a message", exact: true });
  await expect(input).toBeEditable({ timeout: 30_000 });
  return input;
}

async function send(page: Page, text: string) {
  const input = await openChat(page);
  await input.fill(text);
  await input.press("Enter");
}

const message = (page: Page, text: string) => page.locator("[data-chat-entry-id]").filter({ hasText: text });
const dock = (page: Page) => page.locator(".zest-room-dock");
const dockButton = (page: Page, label: string) => dock(page).getByRole("button", { name: label, exact: true });
const chat = (page: Page) => page.getByRole("textbox", { name: "Write a message", exact: true });
const canvas = (page: Page) => page.locator("[data-collaboration-canvas]");
const canvasToolbar = (page: Page) => canvas(page).locator("div.App-toolbar");
const surface = (page: Page) => canvas(page).locator("canvas.interactive");
const canvasText = (page: Page) => canvas(page).locator("textarea.excalidraw-wysiwyg");
const canvasElementCount = (page: Page, count: number) => expect(canvas(page)).toHaveAttribute("data-canvas-element-count", String(count));
const collaboration = (page: Page) => page.locator('.zest-collaboration-editor[contenteditable="true"]');
const splitPane = (page: Page) => page.locator("[data-split-pane]");

async function openLegacyWorkspace(page: Page, hash: string) {
  await page.goto(new URL(hash, page.url()).href);
  await expect.poll(() => new URL(page.url()).hash).toBe(hash);
}

/** From the chat workspace, one Canvas dock click opens the split directly. */
async function enterCanvasSplit(page: Page) {
  await dockButton(page, "Canvas").click();
  await expect(page).toHaveURL(/#chat\+canvas$/);
  await expect(splitPane(page)).toHaveCount(1);
  // Wait for the cross-fade to settle so exactly one canvas exists.
  await expect(canvas(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(surface(page)).toBeVisible();
}

const test = base.extend<{ pair: { alice: Page; bob: Page } }>({ pair: async ({ browser }, use) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  try {
    for (let index = 0; index < 2; index += 1) {
      const context = await browser.newContext({ viewport: { height: 860, width: 1440 } });
      contexts.push(context);
      const page = await context.newPage();
      await probe(page);
      pages.push(page);
    }
    const [alice, bob] = pages;
    const room = randomInt(1000, 10000);
    // A cold dev server compiles modules on demand: the first parallel
    // two-page load can spend most of a minute in vite transforms, so allow
    // ample navigation time (domcontentloaded is enough; the connected()
    // barrier below waits for the real app).
    const navigation = { timeout: 90_000, waitUntil: "domcontentloaded" as const };
    await bob.goto(`/en/room/${room}#chat`, navigation);
    await alice.goto(`/en/room/${room}#chat`, navigation);
    await Promise.all(pages.map(connected));
    // Cross-send barrier: both interactive channels are proven live once each
    // side sees the other's message.
    await send(alice, "alice-ready");
    await expect(message(bob, "alice-ready")).toBeVisible({ timeout: 30_000 });
    await send(bob, "bob-ready");
    await expect(message(alice, "bob-ready")).toBeVisible();
    await use({ alice, bob });
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
} });

async function openSoloDesktopChat(page: Page) {
  await page.setViewportSize({ height: 860, width: 1440 });
  await page.goto(`/en/room/${randomInt(1000, 10000)}#chat`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await openChat(page);
}

test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

test("desktop dock opens, switches, and closes chat splits", async ({ pair: { alice } }) => {
  for (const label of ["Chat", "Collaborate", "Canvas", "Exit room"]) {
    await expect(dockButton(alice, label)).toBeVisible();
  }
  for (const label of ["Files", "Voice", "Video", "Watch together"]) {
    await expect(dockButton(alice, label)).toHaveCount(0);
  }

  await enterCanvasSplit(alice);
  await expect(chat(alice)).toHaveCount(1);
  await expect(chat(alice)).toBeVisible();
  await expect(canvas(alice)).toBeVisible();

  const dockBackground = (label: string) => dockButton(alice, label).locator("div").first().evaluate((node) => getComputedStyle(node).backgroundColor);
  const idleBackground = await dockBackground("Collaborate");
  for (const label of ["Chat", "Canvas"]) {
    await expect.poll(() => dockBackground(label), { message: `${label} should be highlighted` }).not.toBe(idleBackground);
  }

  await dockButton(alice, "Collaborate").click();
  await expect(alice).toHaveURL(/#chat\+collaborate$/);
  await expect(splitPane(alice)).toHaveCount(1);
  await expect(collaboration(alice)).toBeVisible();
  await expect(canvas(alice)).toHaveCount(0);
  await expect(chat(alice)).toBeVisible();

  await dockButton(alice, "Collaborate").click();
  await expect(alice).toHaveURL(/#chat$/);
  await expect(splitPane(alice)).toHaveCount(0);
  await expect(collaboration(alice)).toHaveCount(0);
  await expect(chat(alice)).toBeVisible();

  await dockButton(alice, "Collaborate").click();
  await expect(alice).toHaveURL(/#chat\+collaborate$/);
  await expect(collaboration(alice)).toBeVisible();
  await enterCanvasSplit(alice);
  await expect(collaboration(alice)).toHaveCount(0);
  await dockButton(alice, "Canvas").click();
  await expect(alice).toHaveURL(/#chat$/);
  await expect(splitPane(alice)).toHaveCount(0);
  await expect(canvas(alice)).toHaveCount(0);
  await expect(chat(alice)).toBeVisible();
});

test("drags the divider within limits and restores the ratio after reload", async ({ page: alice }) => {
  await openSoloDesktopChat(alice);
  await enterCanvasSplit(alice);
  const pane = alice.locator("[data-split-pane]");
  const divider = alice.getByRole("separator");
  await expect(divider).toHaveAttribute("aria-valuenow", "40");

  const chatColumn = pane.locator("section").first();
  const startWidth = await chatColumn.boundingBox();
  const dividerBox = await divider.boundingBox();
  const startX = dividerBox!.x + dividerBox!.width / 2;
  // Drag left by ~260px: the chat column must shrink but never below 25%.
  await alice.mouse.move(startX, dividerBox!.y + dividerBox!.height / 2);
  await alice.mouse.down();
  await alice.mouse.move(startX - 260, dividerBox!.y + dividerBox!.height / 2, { steps: 8 });
  await alice.mouse.up();
  const draggedWidth = await chatColumn.boundingBox();
  expect(draggedWidth!.width).toBeLessThan(startWidth!.width);
  expect(draggedWidth!.width / (await pane.boundingBox())!.width).toBeGreaterThan(0.2);

  const storedRatio = await divider.getAttribute("aria-valuenow");
  await alice.reload();
  await expect(alice.locator("[data-split-pane]")).toBeVisible();
  await expect(alice.getByRole("separator")).toHaveAttribute("aria-valuenow", storedRatio!);
});

test("incoming messages stay unread-free while the chat pane is visible, then rebadge after leaving", async ({ pair: { alice, bob } }) => {
  await enterCanvasSplit(alice);
  await expect(alice.locator("[data-split-pane]")).toBeVisible();

  await send(bob, "while-split");
  await expect(message(alice, "while-split")).toBeVisible();
  await expect(dockButton(alice, "Chat")).not.toContainText("1");

  await openLegacyWorkspace(alice, "#files");
  await expect(alice.getByRole("button", { name: "Drop, paste, or choose files", exact: true })).toBeVisible();
  await expect(alice.locator("[data-split-pane]")).toHaveCount(0);
  await send(bob, "after-split");
  await expect(dockButton(alice, "Chat")).toContainText("1");
  await dockButton(alice, "Chat").click();
  await expect(dockButton(alice, "Chat")).not.toContainText("1");
});

const upperStroke = { from: 0.42, to: 0.50 };
const lowerStroke = { from: 0.63, to: 0.71 };

async function drawStroke(page: Page, row: { from: number; to: number }) {
  const tool = canvas(page).getByTestId("toolbar-freedraw");
  await tool.locator("xpath=ancestor::label[1]").click();
  await expect(tool).toBeChecked();
  const box = await surface(page).boundingBox();
  expect(box).not.toBeNull();
  const { x, y, width, height } = box!;
  await page.mouse.move(x + width * 0.44, y + height * row.from);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.66, y + height * row.to, { steps: 10 });
  await page.mouse.up();
}

function paintedPixels(page: Page, row: { from: number; to: number }, kind: "ink" | "image") {
  return canvas(page).locator("canvas.static").evaluate((element, { row, kind }) => {
    const board = element as HTMLCanvasElement;
    const context = board.getContext("2d", { willReadFrequently: true })!;
    const top = Math.floor(board.height * row.from);
    const height = Math.max(1, Math.ceil(board.height * row.to) - top);
    const background = context.getImageData(1, 1, 1, 1).data;
    const pixels = context.getImageData(0, top, board.width, height).data;
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const [red, green, blue, alpha] = [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]];
      if (kind === "image"
        ? red > 240 && green < 30 && blue > 150
        : Math.abs(red - background[0]) + Math.abs(green - background[1]) + Math.abs(blue - background[2]) + Math.abs(alpha - background[3]) > 60) {
        count++;
      }
    }
    return count;
  }, { row, kind });
}

async function closeCanvasSplit(page: Page) {
  await dockButton(page, "Canvas").click();
  await expect(page).toHaveURL(/#chat$/);
  await expect(splitPane(page)).toHaveCount(0);
  await expect(canvas(page)).toHaveCount(0);
}

test("syncs simultaneous strokes, isolates undo and redo, and restores the drawing on reopen", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await Promise.all([drawStroke(alice, upperStroke), drawStroke(bob, lowerStroke)]);
  for (const page of [alice, bob]) {
    await canvasElementCount(page, 2);
    await expect.poll(() => paintedPixels(page, { from: 0.40, to: 0.52 }, "ink")).toBeGreaterThan(50);
    await expect.poll(() => paintedPixels(page, { from: 0.60, to: 0.74 }, "ink")).toBeGreaterThan(50);
  }

  await canvas(alice).locator(".excalidraw").press("ControlOrMeta+z");
  for (const page of [alice, bob]) {
    await canvasElementCount(page, 1);
    await expect.poll(() => paintedPixels(page, { from: 0.40, to: 0.52 }, "ink")).toBe(0);
    await expect.poll(() => paintedPixels(page, { from: 0.60, to: 0.74 }, "ink")).toBeGreaterThan(50);
  }

  await canvas(alice).locator(".excalidraw").press("ControlOrMeta+Shift+z");
  await canvasElementCount(alice, 2);
  await canvasElementCount(bob, 2);
  await closeCanvasSplit(alice);
  await enterCanvasSplit(alice);
  await canvasElementCount(alice, 2);
  await expect.poll(() => paintedPixels(alice, { from: 0.15, to: 0.85 }, "ink")).toBeGreaterThan(100);

  await canvas(alice).getByTestId("main-menu-trigger").click();
  await canvas(alice).getByTestId("clear-canvas-button").click();
  await alice.getByRole("button", { name: "Confirm", exact: true }).click();
  await canvasElementCount(alice, 0);
  await canvasElementCount(bob, 0);
});

const artBrushButton = (page: Page) => canvasToolbar(page).getByRole("button", { name: "Art brush", exact: true });
const artBrushPanel = (page: Page) => canvas(page).getByRole("region", { name: "Art brush settings" });

async function drawBrushArc(page: Page, row: number, beforeRelease?: () => Promise<void>) {
  const box = (await surface(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.38, box.y + box.height * row);
  await page.mouse.down();
  for (let index = 1; index <= 24; index += 1) {
    const progress = index / 24;
    await page.mouse.move(
      box.x + box.width * (0.38 + 0.28 * progress),
      box.y + box.height * (row - 0.04 * Math.sin(Math.PI * progress)),
    );
  }
  await beforeRelease?.();
  await page.mouse.up();
  return { x: box.x + box.width * 0.52, y: box.y + box.height * (row - 0.04) };
}

function brushCrossSection(page: Page, x: number, from: number, to: number) {
  return canvas(page).locator("canvas.static").evaluate((element, { x, from, to }) => {
    const layer = element as HTMLCanvasElement;
    const context = layer.getContext("2d", { willReadFrequently: true })!;
    const top = Math.floor(from * layer.height);
    const pixels = context.getImageData(Math.round(x * layer.width), top, 1, Math.ceil(to * layer.height) - top).data;
    const background = context.getImageData(1, 1, 1, 1).data;
    const differences: number[] = [];
    for (let index = 0; index < pixels.length; index += 4) {
      differences.push(Math.abs(pixels[index]! - background[0]!)
        + Math.abs(pixels[index + 1]! - background[1]!)
        + Math.abs(pixels[index + 2]! - background[2]!));
    }
    return differences.filter((value) => value > 8);
  }, { x, from, to });
}

function artDrawing(page: Page) {
  return canvas(page).locator("canvas.static").evaluate(async (element) => {
    const layer = element as HTMLCanvasElement;
    const pixels = layer.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, layer.width, layer.height).data;
    const digest = await crypto.subtle.digest("SHA-256", pixels);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  });
}

test("art brush keeps its settings separate and snapshots every stroke", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(`/en/room/${randomInt(1000, 10000)}#canvas`);
  await expect(artBrushButton(page)).toBeVisible({ timeout: 30_000 });
  const editor = canvas(page).locator(".excalidraw");
  const nativeOptions = editor.locator(".App-menu__left");
  const nativeStroke = nativeOptions.getByRole("button", { name: "Stroke", exact: true });
  const nativeWidth = nativeOptions.getByTestId("strokeWidth-extraBold");
  const nativeOpacity = nativeOptions.getByTestId("opacity");

  await editor.press("p");
  await expect(editor.getByTestId("toolbar-freedraw")).toBeChecked();
  await nativeOptions.getByTestId("color-top-pick-#e03131").click();
  await nativeWidth.locator("xpath=ancestor::label[1]").click();
  await nativeOpacity.press("ArrowLeft");
  await expect(nativeWidth).toBeChecked();
  const readNativeColor = () => nativeStroke.evaluate((element) => element.style.getPropertyValue("--swatch-color"));
  const nativeColor = await readNativeColor();
  expect(nativeColor).toBe("#e03131");
  const originalNativeOpacity = await nativeOpacity.inputValue();
  expect(Number(originalNativeOpacity)).toBeLessThan(100);
  const nativePanelBounds = (await nativeOptions.boundingBox())!;

  await artBrushButton(page).click();
  const settings = artBrushPanel(page);
  await expect(settings).toBeVisible();
  await expect.poll(async () => {
    const bounds = (await settings.boundingBox())!;
    return Math.max(Math.abs(bounds.x - nativePanelBounds.x), Math.abs(bounds.y - nativePanelBounds.y));
  }).toBeLessThanOrEqual(1);
  await settings.getByRole("button", { name: "Soft round", exact: true }).click();
  const redSwatch = settings.getByRole("button", { name: "Red", exact: true });
  const artColor = settings.getByLabel("Color", { exact: true });
  await redSwatch.click();
  await expect(redSwatch).toHaveAttribute("aria-pressed", "true");
  await expect(artColor).toHaveValue("#e03131");
  await artColor.fill("#8032ac");
  await expect(redSwatch).toHaveAttribute("aria-pressed", "false");
  await settings.getByRole("slider", { name: "Width", exact: true }).press("ArrowRight");
  await settings.getByRole("slider", { name: "Opacity", exact: true }).press("ArrowLeft");
  const preview = settings.locator("canvas[data-art-brush-preview]");
  const previewPeaks = () => preview.evaluate((element) => {
    const layer = element as HTMLCanvasElement;
    const pixels = layer.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, layer.width, layer.height).data;
    let arc = 0;
    let overlap = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      const column = Math.floor(index / 4) % layer.width;
      if (column < layer.width / 2) arc = Math.max(arc, pixels[index]!);
      else overlap = Math.max(overlap, pixels[index]!);
    }
    return { arc, overlap };
  });
  await expect.poll(async () => (await previewPeaks()).arc).toBeGreaterThan(120);
  const softPreview = await previewPeaks();
  expect(softPreview.overlap).toBeGreaterThan(softPreview.arc);

  await settings.getByRole("button", { name: "Collapse brush settings" }).click();
  await expect(settings).toHaveCount(0);
  await expect(artBrushButton(page)).toHaveAttribute("aria-pressed", "true");
  await drawBrushArc(page, 0.43, async () => {
    await expect.poll(() => canvas(page).locator("canvas[data-art-brush-draft]").evaluate((element) => {
      const draft = element as HTMLCanvasElement;
      const pixels = draft.getContext("2d")!.getImageData(0, 0, draft.width, draft.height).data;
      return pixels.some((value, index) => index % 4 === 3 && value > 0 && value < 255);
    })).toBe(true);
  });
  await canvasElementCount(page, 1);
  await expect(artBrushButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => new Set(await brushCrossSection(page, 0.52, 0.32, 0.46)).size).toBeGreaterThan(8);
  const originalArt = await artDrawing(page);

  await editor.press("p");
  await expect(artBrushButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(editor.getByTestId("toolbar-freedraw")).toBeChecked();
  await expect(nativeWidth).toBeChecked();
  await expect(nativeOpacity).toHaveValue(originalNativeOpacity);
  await expect.poll(readNativeColor).toBe(nativeColor);

  await artBrushButton(page).click();
  await expect(settings.getByLabel("Color", { exact: true })).toHaveValue("#8032ac");
  await expect(settings.getByRole("slider", { name: "Width", exact: true })).toHaveValue("11");
  await expect(settings.getByRole("slider", { name: "Opacity", exact: true })).toHaveValue("59");
  await expect.poll(async () => Math.abs((await previewPeaks()).arc - softPreview.arc)).toBeLessThanOrEqual(2);
  await settings.getByRole("button", { name: "Tapered", exact: true }).click();
  await expect.poll(async () => (await previewPeaks()).arc).toBeGreaterThan(230);
  expect(await artDrawing(page)).toBe(originalArt);
  await settings.getByRole("button", { name: "Collapse brush settings" }).click();
  await drawBrushArc(page, 0.68);
  await canvasElementCount(page, 2);
  await expect.poll(async () => (await brushCrossSection(page, 0.52, 0.59, 0.75)).length).toBeGreaterThan(14);
  const middle = (await brushCrossSection(page, 0.52, 0.59, 0.75)).length;
  const tip = (await brushCrossSection(page, 0.65, 0.59, 0.75)).length;
  expect(tip).toBeLessThan(middle / 2);
});

test("art brush strokes stay editable and render identically across reconnect and reopen", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await artBrushButton(alice).click();
  await artBrushPanel(alice).getByRole("button", { name: "Soft round", exact: true }).click();
  await artBrushPanel(alice).getByRole("button", { name: "Collapse brush settings" }).click();
  const point = await drawBrushArc(alice, 0.45);
  await canvasElementCount(alice, 1);
  await canvasElementCount(bob, 1);
  await expect.poll(async () => new Set(await brushCrossSection(alice, 0.52, 0.32, 0.51)).size).toBeGreaterThan(8);
  const initialInk = await brushCrossSection(alice, 0.52, 0.32, 0.51);
  await expect.poll(() => brushCrossSection(bob, 0.52, 0.32, 0.51)).toEqual(initialInk);
  const originalDrawing = await artDrawing(alice);
  const { width } = (await surface(alice).boundingBox())!;
  const movedColumn = 0.52 + 45 / width;

  const editor = canvas(alice).locator(".excalidraw");
  await editor.press("v");
  await expect(artBrushButton(alice)).toHaveAttribute("aria-pressed", "false");
  await alice.mouse.move(point.x, point.y);
  await alice.mouse.down();
  await alice.mouse.move(point.x + 45, point.y + 65, { steps: 8 });
  await alice.mouse.up();
  await expect.poll(() => artDrawing(alice)).not.toBe(originalDrawing);
  const movedInk = () => brushCrossSection(alice, movedColumn, 0.39, 0.65);
  const peerMovedInk = () => brushCrossSection(bob, movedColumn, 0.39, 0.65);
  await expect.poll(async () => (await movedInk()).length).toBeGreaterThan(25);
  const moved = await movedInk();
  await expect.poll(peerMovedInk).toEqual(moved);

  await editor.press("e");
  await alice.mouse.move(point.x + 45, point.y + 32);
  await alice.mouse.down();
  await alice.mouse.move(point.x + 45, point.y + 98, { steps: 8 });
  await alice.mouse.up();
  await canvasElementCount(alice, 0);
  await canvasElementCount(bob, 0);
  await editor.press("ControlOrMeta+z");
  await canvasElementCount(alice, 1);
  await canvasElementCount(bob, 1);
  await expect.poll(movedInk).toEqual(moved);
  await expect.poll(peerMovedInk).toEqual(moved);

  const previousChannelCount = await alice.evaluate(() => {
    const channels = window.__splitProbe.channels.filter(({ channel }) => channel.label === "collaboration");
    channels.find(({ channel }) => channel.readyState === "open")!.channel.close();
    return channels.length;
  });
  await expect.poll(() => alice.evaluate(() => window.__splitProbe.channels
    .filter(({ channel }) => channel.label === "collaboration").length), { timeout: 30_000 }).toBeGreaterThan(previousChannelCount);
  await Promise.all([connected(alice), connected(bob)]);
  await closeCanvasSplit(alice);
  await enterCanvasSplit(alice);
  await canvasElementCount(alice, 1);
  await expect.poll(movedInk).toEqual(moved);
  await expect.poll(peerMovedInk).toEqual(moved);
});

test("art brush stays active and its settings reopen by touch on a narrow canvas", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 820 },
  });
  try {
    const page = await context.newPage();
    await page.goto(`/zh/room/${randomInt(1000, 10000)}#canvas`);
    const trigger = canvasToolbar(page).getByRole("button", { name: "艺术画笔", exact: true });
    const settings = canvas(page).locator(".App-bottom-bar").getByRole("region", { name: "艺术画笔设置" });
    await trigger.tap({ timeout: 30_000 });
    await expect(settings).toBeInViewport({ ratio: 1 });
    await settings.getByRole("button", { name: "软圆笔", exact: true }).tap();
    const endTaper = settings.getByRole("slider", { name: "收笔渐细", exact: true });
    await endTaper.tap();
    await expect(endTaper).not.toHaveValue("0");
    const taper = await endTaper.inputValue();
    await settings.getByRole("button", { name: "收起画笔设置" }).tap();
    await expect(settings).toHaveCount(0);

    const box = (await surface(page).boundingBox())!;
    const touch = await context.newCDPSession(page);
    for (let index = 0; index <= 20; index += 1) {
      const progress = index / 20;
      await touch.send("Input.dispatchTouchEvent", {
        type: index === 0 ? "touchStart" : "touchMove",
        touchPoints: [{
          x: box.x + box.width * (0.23 + 0.48 * progress),
          y: box.y + box.height * (0.57 - 0.08 * Math.sin(Math.PI * progress)),
        }],
      });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await canvasElementCount(page, 1);
    await expect(trigger).toHaveAttribute("aria-pressed", "true");
    await trigger.tap();
    await expect(settings).toBeInViewport({ ratio: 1 });
    await expect(endTaper).toHaveValue(taper);
  } finally {
    await context.close();
  }
});

type CanvasPosition = { x: number; y: number };

async function canvasPoint(page: Page, position: CanvasPosition): Promise<CanvasPosition> {
  const bounds = (await surface(page).boundingBox())!;
  return { x: bounds.x + position.x * bounds.width, y: bounds.y + position.y * bounds.height };
}

async function dragCanvasRegion(page: Page, from: CanvasPosition, to: CanvasPosition) {
  const start = await canvasPoint(page, from);
  const end = await canvasPoint(page, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

test("places a sticky note directly on the canvas, edits in place, and syncs undo", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  const noteTool = canvasToolbar(alice).getByRole("button", { name: "Sticky note", exact: true });
  const start = { x: 0.31, y: 0.39 };
  const end = { x: 0.62, y: 0.66 };
  const center = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  await noteTool.click();
  await canvasElementCount(alice, 0);
  await dragCanvasRegion(alice, start, end);
  await expect(canvasText(alice)).toBeFocused();
  await expect(canvasText(alice)).toHaveValue("");
  await canvasText(alice).fill("Shared sticky note");
  await canvasText(alice).press("Escape");
  await expect(canvasText(alice)).toHaveCount(0);

  await canvasElementCount(alice, 2);
  await canvasElementCount(bob, 2);
  await expect.poll(() => paintedPixels(bob, { from: 0.39, to: 0.66 }, "ink")).toBeGreaterThan(500);
  const bobNote = await canvasPoint(bob, center);
  await bob.mouse.dblclick(bobNote.x, bobNote.y);
  await expect(canvasText(bob)).toHaveValue("Shared sticky note");
  await canvasText(bob).press("Escape");
  await bob.mouse.click(bobNote.x, bobNote.y);
  const bobEditor = canvas(bob).locator(".excalidraw");
  await bobEditor.press("Delete");
  await canvasElementCount(bob, 0);
  await canvasElementCount(alice, 0);

  await bobEditor.press("ControlOrMeta+z");
  await canvasElementCount(bob, 2);
  await canvasElementCount(alice, 2);
  const aliceNote = await canvasPoint(alice, center);
  await alice.mouse.dblclick(aliceNote.x, aliceNote.y);
  await expect(canvasText(alice)).toHaveValue("Shared sticky note");
  await canvasText(alice).press("Escape");

  await noteTool.click();
  const nextNote = await canvasPoint(alice, { x: 0.77, y: 0.38 });
  await alice.mouse.click(nextNote.x, nextNote.y);
  await expect(canvasText(alice)).toBeFocused();
  await expect(canvasText(alice)).toHaveValue("");
  await canvasText(alice).fill("Clicked to place");
  await canvasText(alice).press("Escape");
  await canvasElementCount(bob, 4);
});

async function multipartImage(page: Page) {
  const bytes = await page.evaluate(async () => {
    const source = document.createElement("canvas");
    source.width = 192;
    source.height = 160;
    const context = source.getContext("2d")!;
    const pixels = context.createImageData(source.width, source.height);
    let seed = 0x1e2595a9;
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const inStripe = (offset / 4) % source.width < 45;
      pixels.data[offset] = inStripe ? 250 : seed >>> 24;
      pixels.data[offset + 1] = inStripe ? 10 : (seed >>> 16) & 255;
      pixels.data[offset + 2] = inStripe ? 175 : (seed >>> 8) & 255;
      pixels.data[offset + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      source.toBlob((image) => image ? resolve(image) : reject(new Error("PNG encoding failed")), "image/png");
    });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return { name: "multipart.png", mimeType: "image/png", buffer: Buffer.from(bytes) };
}

test("recovers a multipart image transfer while the peer's board is closed", async ({ pair: { alice, bob } }) => {
  await enterCanvasSplit(alice);
  await expect(canvas(bob)).toHaveCount(0);
  const image = await multipartImage(alice);
  expect(image.buffer.length).toBeGreaterThan(32 * 1024);
  const previousChannelCount = await alice.evaluate(() => {
    const channels = window.__splitProbe.channels.filter(({ channel }) => channel.label === "collaboration");
    const channel = channels.find(({ channel }) => channel.readyState === "open")?.channel;
    if (!channel) throw new Error("Missing open collaboration channel");
    const send = channel.send as (data: unknown) => void;
    let fullPackets = 0;
    Object.defineProperty(channel, "send", { value(data: unknown) {
      if (data instanceof ArrayBuffer && data.byteLength === 16 * 1024 && ++fullPackets === 2) {
        channel.close();
        throw new DOMException("Test transfer interruption", "InvalidStateError");
      }
      send.call(channel, data);
    } });
    return channels.length;
  });
  const [chooser] = await Promise.all([
    alice.waitForEvent("filechooser"),
    canvasToolbar(alice).getByRole("button", { name: "Insert image", exact: true }).click(),
  ]);
  await chooser.setFiles(image);

  await canvasElementCount(alice, 1);
  await expect.poll(() => paintedPixels(alice, { from: 0, to: 1 }, "image")).toBeGreaterThan(500);
  await expect.poll(() => alice.evaluate(() => window.__splitProbe.channels
    .filter(({ channel }) => channel.label === "collaboration").length), { timeout: 30_000 }).toBeGreaterThan(previousChannelCount);
  await Promise.all([connected(alice), connected(bob)]);
  await expect(canvas(bob)).toHaveCount(0);
  await enterCanvasSplit(bob);
  await canvasElementCount(bob, 1);
  await expect.poll(() => paintedPixels(bob, { from: 0, to: 1 }, "image")).toBeGreaterThan(500);
  await closeCanvasSplit(bob);
  await enterCanvasSplit(bob);
  await expect.poll(() => paintedPixels(bob, { from: 0, to: 1 }, "image")).toBeGreaterThan(500);

  await surface(bob).click();
  await canvas(bob).locator(".excalidraw").press("Delete");
  await canvasElementCount(bob, 0);
  await canvasElementCount(alice, 0);
  await canvas(bob).locator(".excalidraw").press("ControlOrMeta+z");
  await canvasElementCount(alice, 1);
  await expect.poll(() => paintedPixels(alice, { from: 0, to: 1 }, "image")).toBeGreaterThan(500);

  for (const [method, count] of [["paste", 2], ["drop", 3]] as const) {
    await surface(alice).evaluate((element, { base64, method, name }) => {
      const file = new File([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))], name, { type: "image/png" });
      const data = new DataTransfer();
      data.items.add(file);
      const bounds = element.getBoundingClientRect();
      element.dispatchEvent(method === "paste"
        ? new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data })
        : new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          clientX: bounds.x + bounds.width * 0.65,
          clientY: bounds.y + bounds.height * 0.70,
          dataTransfer: data,
        }));
    }, { base64: image.buffer.toString("base64"), method, name: image.name });
    await canvasElementCount(alice, count);
    await canvasElementCount(bob, count);
  }
});

const webpageAddress = (page: Page) => canvas(page).getByRole("textbox", { name: "Webpage URL", exact: true });

async function placeWebpageFrame(page: Page, from: CanvasPosition, to: CanvasPosition) {
  await canvasToolbar(page).getByRole("button", { name: "Embed webpage", exact: true }).click();
  await expect(webpageAddress(page)).toHaveCount(0);
  await dragCanvasRegion(page, from, to);
  await expect(webpageAddress(page)).toBeFocused();
}

async function submitWebpageAddress(page: Page, address: string) {
  await webpageAddress(page).fill(address);
  await webpageAddress(page).press("Enter");
}

test("draws webpage frames, syncs valid links, and fetches only on explicit preview", async ({ pair: { alice, bob } }) => {
  const firstAddress = "https://canvas-preview.example.com/playwright-initial";
  const preview = "https://canvas-preview.example.com/playwright-allow";
  const denied = "https://canvas-preview.example.com/playwright-deny";
  const requested = new Map<Page, string[]>();
  for (const page of [alice, bob]) {
    const urls: string[] = [];
    requested.set(page, urls);
    await page.route("https://canvas-preview.example.com/**", async (route) => {
      const url = route.request().url();
      urls.push(url);
      await route.fulfill({
        contentType: "text/html",
        headers: url === denied ? { "X-Frame-Options": "DENY" } : {},
        body: url === denied ? "<p>Denied iframe content</p>" : "<p>Public iframe content</p>",
      });
    });
  }
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);

  await placeWebpageFrame(alice, { x: 0.32, y: 0.22 }, { x: 0.76, y: 0.52 });
  for (const invalid of ["https://127.0.0.1/internal", `<iframe src="${preview}"></iframe>`]) {
    await submitWebpageAddress(alice, invalid);
    await expect(alice.getByText("Enter a public HTTPS address.", { exact: true })).toBeVisible();
    await expect(webpageAddress(alice)).toBeFocused();
    for (const page of [alice, bob]) {
      await expect(canvas(page).locator("iframe")).toHaveCount(0);
      expect(requested.get(page)).toEqual([]);
    }
  }
  await submitWebpageAddress(alice, firstAddress);
  await expect(webpageAddress(alice)).toHaveCount(0);
  await expect(canvas(bob).locator(`a[href="${firstAddress}"]`)).toBeVisible();
  await canvas(alice).getByRole("button", { name: "Edit webpage link", exact: true }).click();
  await expect(webpageAddress(alice)).toHaveValue(firstAddress);
  await submitWebpageAddress(alice, preview);
  await expect(webpageAddress(alice)).toHaveCount(0);
  await expect(canvas(bob).locator(`a[href="${firstAddress}"]`)).toHaveCount(0);

  const webpageCard = (page: Page, url: string) => canvas(page).locator("[data-canvas-embed-card]")
    .filter({ has: page.locator(`a[href="${url}"]`) });
  const externalLink = (page: Page, url: string) => webpageCard(page, url).getByRole("link", { name: "Open in new tab", exact: true });
  const openPreview = (page: Page, url: string) => webpageCard(page, url).getByRole("button", { name: "Load preview", exact: true }).click();
  for (const page of [alice, bob]) {
    await canvasElementCount(page, 1);
    await expect(externalLink(page, preview)).toHaveText("Open in new tab");
    await expect(externalLink(page, preview)).toHaveAttribute("target", "_blank");
    await expect(canvas(page).locator("iframe")).toHaveCount(0);
    expect(requested.get(page)).toEqual([]);
  }

  await openPreview(bob, preview);
  await expect(bob.frameLocator(`iframe[src="${preview}"]`).getByText("Public iframe content")).toBeVisible();
  expect(requested.get(bob)).toEqual([preview]);
  expect(requested.get(alice)).toEqual([]);

  await placeWebpageFrame(alice, { x: 0.32, y: 0.55 }, { x: 0.76, y: 0.85 });
  await submitWebpageAddress(alice, denied);
  await canvasElementCount(bob, 2);
  await expect(externalLink(bob, denied)).toBeVisible();
  const [blocked] = await Promise.all([
    bob.waitForEvent("requestfailed", { predicate: (request) => request.url() === denied, timeout: 15_000 }),
    openPreview(bob, denied),
  ]);
  expect(blocked.failure()?.errorText).toBe("net::ERR_BLOCKED_BY_RESPONSE");
  await expect(bob.frameLocator(`iframe[src="${denied}"]`).getByText("Denied iframe content")).toHaveCount(0);
  await expect(externalLink(bob, denied)).toBeVisible();
});

test("submits and previews a webpage by touch on a narrow canvas", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const url = "https://canvas-preview.example.com/touch";
    let requests = 0;
    await page.route(url, async (route) => {
      requests += 1;
      await route.fulfill({ contentType: "text/html", body: "<p>Touch preview</p>" });
    });
    await page.goto(`/zh/room/${randomInt(1000, 10000)}#canvas`);
    const tool = canvasToolbar(page).getByRole("button", { name: "嵌入网页", exact: true });
    await tool.tap();
    await expect(tool).toHaveAttribute("aria-pressed", "true");

    const start = await canvasPoint(page, { x: 0.18, y: 0.34 });
    const end = await canvasPoint(page, { x: 0.85, y: 0.66 });
    const touch = await context.newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
    for (let step = 1; step <= 8; step += 1) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{
        x: start.x + (end.x - start.x) * step / 8,
        y: start.y + (end.y - start.y) * step / 8,
      }] });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await touch.detach();

    const field = canvas(page).getByRole("textbox", { name: "网页地址", exact: true });
    await expect(field).toBeFocused();
    await expect(canvas(page).locator("[data-canvas-embed-editor]")).toBeInViewport({ ratio: 1 });
    await field.fill(url);
    await canvas(page).getByRole("button", { name: "嵌入", exact: true }).tap();
    await expect(field).toHaveCount(0);
    const card = canvas(page).locator("[data-canvas-embed-card]");
    await expect(card.getByRole("link", { name: "在新标签页打开" })).toHaveAttribute("href", url);
    await expect(card.locator("iframe")).toHaveCount(0);
    expect(requests).toBe(0);

    await card.getByRole("button", { name: "加载预览" }).tap();
    await expect(card.frameLocator("iframe").getByText("Touch preview")).toBeVisible();
    expect(requests).toBe(1);
  } finally {
    await context.close();
  }
});

test("restores the shared drawing after channel recovery and reconnects after refresh", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await drawStroke(alice, upperStroke);
  await canvasElementCount(bob, 1);

  const previousSocketCount = await alice.evaluate(() => {
    const sockets = window.__splitProbe.signalingSockets;
    const socket = sockets.find((candidate) => candidate.readyState === WebSocket.OPEN);
    if (!socket) throw new Error("Missing open signaling connection");
    socket.close(4000, "Test signaling reconnection");
    return sockets.length;
  });
  await expect.poll(() => alice.evaluate(() => {
    const sockets = window.__splitProbe.signalingSockets;
    return sockets.at(-1)?.readyState === WebSocket.OPEN ? sockets.length : 0;
  })).toBeGreaterThan(previousSocketCount);

  const previousChannelCount = await alice.evaluate(() => {
    const connections = window.__splitProbe.channels.filter(({ channel }) => channel.label === "collaboration");
    const active = connections.find(({ channel }) => channel.readyState === "open");
    if (!active) throw new Error("Missing open collaboration channel");
    active.channel.close();
    return connections.length;
  });
  await expect.poll(() => alice.evaluate(() => window.__splitProbe.channels
    .filter(({ channel }) => channel.label === "collaboration").length), { timeout: 30_000 }).toBeGreaterThan(previousChannelCount);
  await Promise.all([connected(alice), connected(bob)]);
  await canvasElementCount(alice, 1);
  await canvasElementCount(bob, 1);
  await drawStroke(bob, lowerStroke);
  await canvasElementCount(alice, 2);

  await alice.reload({ waitUntil: "domcontentloaded" });
  await Promise.all([connected(alice), connected(bob)]);
  await expect(surface(alice)).toBeVisible();
  await canvasElementCount(alice, 2);
  await drawStroke(alice, upperStroke);
  await canvasElementCount(bob, 3);
  await send(alice, "chat-after-canvas-recovery");
  await expect(message(bob, "chat-after-canvas-recovery")).toBeVisible();
  await send(bob, "reply-after-canvas-recovery");
  await expect(message(alice, "reply-after-canvas-recovery")).toBeVisible();
});

type ScriptDrawingResult = { status: "completed" | "cancelled"; elementIds: string[] };
type ScriptPlayback = { animate: boolean; durationMs?: number };
type LegacyScriptStroke = { points: Array<{ x: number; y: number }>; color?: string; size?: number };
type ScriptTestApi = {
  getViewport(): { x: number; y: number; width: number; height: number };
  draw(commands: unknown[], options: ScriptPlayback): Promise<ScriptDrawingResult>;
  drawStroke(stroke: LegacyScriptStroke): string;
  setDrawQueue(strokes: LegacyScriptStroke[], options: ScriptPlayback): Promise<ScriptDrawingResult["status"]>;
  cancelDrawQueue(): void;
};
type ScriptTestWindow = Window & {
  zestSendCanvas?: ScriptTestApi;
  scriptDrawingJobs?: Record<string, Promise<ScriptDrawingResult>>;
};

async function waitForScriptCanvas(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    try {
      const viewport = (window as ScriptTestWindow).zestSendCanvas?.getViewport();
      return viewport ? Math.min(viewport.width, viewport.height) : 0;
    } catch {
      return 0;
    }
  })).toBeGreaterThan(100);
}

async function startScriptDrawing(page: Page, name: string, count: number, options: ScriptPlayback) {
  await page.evaluate(({ name, count, options }) => {
    const scriptWindow = window as ScriptTestWindow;
    const editor = scriptWindow.zestSendCanvas!;
    const viewport = editor.getViewport();
    const commands = Array.from({ length: count }, (_, index) => ({
      type: "rectangle",
      x: viewport.x + viewport.width * (0.35 + (index % 20) * 0.025),
      y: viewport.y + viewport.height * (0.30 + Math.floor(index / 20) * 0.045),
      width: 12,
      height: 16,
      fillColor: "#d48a24",
    }));
    (scriptWindow.scriptDrawingJobs ??= {})[name] = editor.draw(commands, options);
  }, { name, count, options });
}

function scriptDrawingResult(page: Page, name: string) {
  return page.evaluate((name) => (window as ScriptTestWindow).scriptDrawingJobs![name], name);
}

function visibleCanvasElementCount(page: Page) {
  return canvas(page).getAttribute("data-canvas-element-count").then(Number);
}

test("canvas scripts insert editable mixed elements and undo them in one operation", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await Promise.all([waitForScriptCanvas(alice), waitForScriptCanvas(bob)]);
  await drawStroke(bob, lowerStroke);
  await canvasElementCount(alice, 1);

  const mixedDraw = () => alice.evaluate(() => {
    const editor = (window as ScriptTestWindow).zestSendCanvas!;
    const viewport = editor.getViewport();
    const x = viewport.x + viewport.width * 0.3;
    const y = viewport.y + viewport.height * 0.3;
    const points = [{ x, y: y + 85, pressure: 0.2 }, { x: x + 55, y: y + 76, pressure: 0.8 }];
    return editor.draw([
      { type: "stroke", brush: "native", color: "#2359b6", width: 4, points },
      { type: "stroke", brush: "soft-round", opacity: 75, hardness: 30, width: 8, points: points.map((p) => ({ ...p, x: p.x + 75 })) },
      { type: "stroke", brush: "tapered", startTaper: 30, endTaper: 70, points: points.map((p) => ({ ...p, x: p.x + 150 })) },
      { type: "rectangle", x, y, width: 56, height: 45, fillColor: "#ffdf6b" },
      { type: "diamond", x: x + 75, y, width: 56, height: 45, fillColor: "#90e0ef" },
      { type: "ellipse", x: x + 150, y, width: 56, height: 45, fillColor: "#dfaaed" },
      { type: "line", points: [{ x: x + 135, y: y + 138 }, { x: x + 180, y: y + 145 }] },
      { type: "arrow", points: [{ x: x + 192, y: y + 138 }, { x: x + 232, y: y + 145 }] },
      { type: "text", x, y: y + 123, text: "脚本绘图\nScript", fontSize: 18 },
    ], { animate: false });
  });
  const first = await mixedDraw();
  expect(first.status).toBe("completed");
  expect(new Set(first.elementIds).size).toBe(9);
  await Promise.all([canvasElementCount(alice, 10), canvasElementCount(bob, 10)]);

  const editor = canvas(alice).locator(".excalidraw");
  await editor.press("ControlOrMeta+z");
  await Promise.all([canvasElementCount(alice, 1), canvasElementCount(bob, 1)]);
  await expect.poll(() => paintedPixels(alice, { from: 0.60, to: 0.74 }, "ink")).toBeGreaterThan(50);
  await editor.press("ControlOrMeta+Shift+z");
  await Promise.all([canvasElementCount(alice, 10), canvasElementCount(bob, 10)]);

  const bounds = (await surface(alice).boundingBox())!;
  const x = bounds.x + bounds.width * 0.3;
  const y = bounds.y + bounds.height * 0.3;
  await editor.press("v");
  for (const [left, top] of [[28, 80], [103, 80], [178, 80], [28, 22], [103, 22], [178, 22], [157, 142], [212, 141]]) {
    await alice.mouse.click(x + left!, y + top!);
    await editor.press("Delete");
    await Promise.all([canvasElementCount(alice, 9), canvasElementCount(bob, 9)]);
    await editor.press("ControlOrMeta+z");
    await Promise.all([canvasElementCount(alice, 10), canvasElementCount(bob, 10)]);
  }

  await alice.mouse.dblclick(x + 20, y + 132);
  await expect(canvasText(alice)).toHaveValue("脚本绘图\nScript");
  await canvasText(alice).fill("脚本绘图\nCanvas");
  await canvasText(alice).press("Escape");
  await expect(canvasText(alice)).toHaveCount(0);

  const peerBounds = (await surface(bob).boundingBox())!;
  await canvas(bob).locator(".excalidraw").press("v");
  await expect(async () => {
    if (await canvasText(bob).count()) await canvasText(bob).press("Escape");
    await bob.mouse.dblclick(peerBounds.x + peerBounds.width * 0.3 + 20, peerBounds.y + peerBounds.height * 0.3 + 132);
    await expect(canvasText(bob)).toHaveValue("脚本绘图\nCanvas", { timeout: 800 });
  }).toPass({ timeout: 10_000 });
  await canvasText(bob).press("Escape");

  const second = await mixedDraw();
  expect(second.status).toBe("completed");
  expect(new Set([...first.elementIds, ...second.elementIds]).size).toBe(18);
  await Promise.all([canvasElementCount(alice, 19), canvasElementCount(bob, 19)]);

  const errors = await alice.evaluate(async () => {
    const editor = (window as ScriptTestWindow).zestSendCanvas!;
    const box = { type: "rectangle", x: 10, y: 10, width: 30, height: 20 };
    const invalidCommands = [
      [box, { ...box, x: Infinity }],
      [box, { ...box, fillColor: "rgb(invalid)" }],
      Array.from({ length: 2_001 }, () => box),
      [{ type: "stroke", points: Array.from({ length: 32_001 }, () => ({ x: 0, y: 0 })) }],
    ];
    const errors: (string | null)[] = [];
    for (const commands of invalidCommands) {
      try {
        await editor.draw(commands, { animate: false });
        errors.push(null);
      } catch (error) {
        errors.push(String(error));
      }
    }
    return errors;
  });
  expect(errors[0]).toMatch(/\b(?:1|2)\b/);
  expect(errors[1]).toMatch(/\b(?:1|2)\b/);
  expect(errors[2]).toMatch(/2[,. ]?000/);
  expect(errors[3]).toMatch(/32[,. ]?000/);
  await Promise.all([canvasElementCount(alice, 19), canvasElementCount(bob, 19)]);

  await startScriptDrawing(bob, "peer-burst", 24, { animate: true, durationMs: 1_800 });
  await expect.poll(() => visibleCanvasElementCount(alice)).toBeGreaterThan(19);
  expect(await visibleCanvasElementCount(alice)).toBeLessThan(43);
  await startScriptDrawing(alice, "parallel", 16, { animate: false });
  const [peerBurst, parallel] = await Promise.all([scriptDrawingResult(bob, "peer-burst"), scriptDrawingResult(alice, "parallel")]);
  expect(peerBurst.status).toBe("completed");
  expect(peerBurst.elementIds).toHaveLength(24);
  expect(parallel.status).toBe("completed");
  expect(parallel.elementIds).toHaveLength(16);
  await Promise.all([canvasElementCount(alice, 59), canvasElementCount(bob, 59)]);
  await editor.press("ControlOrMeta+z");
  await Promise.all([canvasElementCount(alice, 43), canvasElementCount(bob, 43)]);
});

test("canvas scripts keep drawing in the background and preserve native batch undo", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await waitForScriptCanvas(alice);
  await startScriptDrawing(alice, "background", 56, { animate: true, durationMs: 4_000 });
  await expect.poll(() => visibleCanvasElementCount(alice)).toBeGreaterThan(0);
  await expect.poll(() => visibleCanvasElementCount(bob)).toBeGreaterThan(0);
  await closeCanvasSplit(alice);
  const countOnClose = await visibleCanvasElementCount(bob);
  expect(countOnClose).toBeLessThan(56);

  await Promise.all([send(alice, "chat during drawing"), drawStroke(bob, lowerStroke)]);
  await expect(message(bob, "chat during drawing")).toBeVisible();
  const result = await scriptDrawingResult(alice, "background");
  expect(result.status).toBe("completed");
  expect(new Set(result.elementIds).size).toBe(56);
  await canvasElementCount(bob, 57);
  await expect(canvas(alice)).toHaveCount(0);
  await enterCanvasSplit(alice);
  await canvasElementCount(alice, 57);

  const editor = canvas(alice).locator(".excalidraw");
  await editor.press("ControlOrMeta+z");
  await expect.poll(() => visibleCanvasElementCount(alice)).toBeLessThan(57);
  const afterUndo = await visibleCanvasElementCount(alice);
  expect(afterUndo).toBeGreaterThanOrEqual(57 - 32);
  await canvasElementCount(bob, afterUndo);
  for (const page of [alice, bob]) {
    await expect.poll(() => paintedPixels(page, { from: 0.60, to: 0.74 }, "ink")).toBeGreaterThan(50);
  }
  await editor.press("ControlOrMeta+Shift+z");
  await Promise.all([canvasElementCount(alice, 57), canvasElementCount(bob, 57)]);
});

test("canvas scripts support replacement, cancellation, clearing, and channel recovery", async ({ pair: { alice, bob } }) => {
  await Promise.all([enterCanvasSplit(alice), enterCanvasSplit(bob)]);
  await waitForScriptCanvas(alice);
  await startScriptDrawing(alice, "replaced", 64, { animate: true, durationMs: 12_000 });
  await expect.poll(() => visibleCanvasElementCount(bob)).toBeGreaterThan(0);

  const invalid = await alice.evaluate(async () => {
    try {
      await (window as ScriptTestWindow).zestSendCanvas!.draw([{ type: "text", text: false }], { animate: false });
      return null;
    } catch (error) {
      return String(error);
    }
  });
  expect(invalid).toMatch(/\b(?:0|1)\b/);
  const countBeforeReplacement = await visibleCanvasElementCount(bob);
  await expect.poll(() => visibleCanvasElementCount(bob)).toBeGreaterThan(countBeforeReplacement);
  await startScriptDrawing(alice, "replacement", 5, { animate: false });
  const replaced = await scriptDrawingResult(alice, "replaced");
  const replacement = await scriptDrawingResult(alice, "replacement");
  expect(replaced.status).toBe("cancelled");
  expect(replaced.elementIds.length).toBeGreaterThan(0);
  expect(replaced.elementIds.length).toBeLessThan(64);
  expect(replacement.status).toBe("completed");
  expect(replacement.elementIds).toHaveLength(5);
  const afterReplacement = replaced.elementIds.length + replacement.elementIds.length;
  await canvasElementCount(bob, afterReplacement);

  await startScriptDrawing(alice, "stopped", 24, { animate: true, durationMs: 8_000 });
  await expect.poll(() => visibleCanvasElementCount(bob)).toBeGreaterThan(afterReplacement);
  await closeCanvasSplit(alice);
  await alice.evaluate(() => (window as ScriptTestWindow).zestSendCanvas!.cancelDrawQueue());
  const stopped = await scriptDrawingResult(alice, "stopped");
  expect(stopped.status).toBe("cancelled");
  expect(stopped.elementIds.length).toBeGreaterThan(0);
  expect(stopped.elementIds.length).toBeLessThan(24);

  await enterCanvasSplit(alice);
  await waitForScriptCanvas(alice);
  const beforeClear = afterReplacement + stopped.elementIds.length;
  await Promise.all([canvasElementCount(alice, beforeClear), canvasElementCount(bob, beforeClear)]);
  const viewportWidth = () => alice.evaluate(() => (window as ScriptTestWindow).zestSendCanvas!.getViewport().width);
  const normalWidth = await viewportWidth();
  await canvas(alice).locator(".excalidraw").press("ControlOrMeta+Equal");
  await expect.poll(viewportWidth).toBeLessThan(normalWidth);
  await startScriptDrawing(alice, "cleared", 48, { animate: true, durationMs: 12_000 });
  await expect.poll(() => visibleCanvasElementCount(bob)).toBeGreaterThan(beforeClear);
  await canvas(alice).getByTestId("main-menu-trigger").click();
  await canvas(alice).getByTestId("clear-canvas-button").click();
  await alice.getByRole("button", { name: "Confirm", exact: true }).click();
  expect((await scriptDrawingResult(alice, "cleared")).status).toBe("cancelled");
  await Promise.all([canvasElementCount(alice, 0), canvasElementCount(bob, 0)]);
  await expect.poll(viewportWidth).toBeCloseTo(normalWidth);

  const recovery = await alice.evaluate(async () => {
    const connections = window.__splitProbe.channels.filter(({ channel }) => channel.label === "collaboration");
    const { channel } = connections.find(({ channel }) => channel.readyState === "open")!;
    channel.close();
    const editor = (window as ScriptTestWindow).zestSendCanvas!;
    const { x, y, width, height } = editor.getViewport();
    const commands = [0.40, 0.55, 0.70].map((ratio) => ({
      type: "rectangle", x: x + width * ratio, y: y + height * 0.4, width: 30, height: 35, fillColor: "#81b262",
    }));
    return { result: await editor.draw(commands, { animate: false }), previousChannelCount: connections.length };
  });
  expect(recovery.result.status).toBe("completed");
  expect(recovery.result.elementIds).toHaveLength(3);
  await canvasElementCount(alice, 3);
  await expect.poll(() => alice.evaluate(() => window.__splitProbe.channels
    .filter(({ channel }) => channel.label === "collaboration").length), { timeout: 30_000 }).toBeGreaterThan(recovery.previousChannelCount);
  await Promise.all([connected(alice), connected(bob)]);
  await canvasElementCount(bob, 3);
});

test("canvas scripts render a full legacy drawing consistently in both modes", async ({ page }) => {
  await openSoloDesktopChat(page);
  await enterCanvasSplit(page);
  await waitForScriptCanvas(page);
  const referenceStroke = await page.evaluate(() => {
    const editor = (window as ScriptTestWindow).zestSendCanvas!;
    const { x, y, width, height } = editor.getViewport();
    return editor.drawStroke({
      points: [{ x: x + width * 0.35, y: y + height * 0.5 }, { x: x + width * 0.65, y: y + height * 0.5 }],
      color: "#862040",
      size: 2.4,
    });
  });
  expect(referenceStroke).toBeTruthy();
  await canvasElementCount(page, 1);
  await expect.poll(async () => (await brushCrossSection(page, 0.5, 0.45, 0.55)).length).toBeGreaterThanOrEqual(23);
  expect((await brushCrossSection(page, 0.5, 0.45, 0.55)).length).toBeLessThanOrEqual(26);
  await canvas(page).locator(".excalidraw").press("ControlOrMeta+z");
  await canvasElementCount(page, 0);

  const runLegacyDrawing = (animate: boolean) => page.evaluate(async (animate) => {
    const editor = (window as ScriptTestWindow).zestSendCanvas!;
    const { x, y, width, height } = editor.getViewport();
    const colors = ["A6703E", "E8BC7E", "804633", "D09751"];
    const strokes = Array.from({ length: 1_136 }, (_, index) => {
      const startX = x + width * (0.20 + (index % 32) * 0.018);
      const startY = y + height * (0.22 + Math.floor(index / 32) * 0.0155);
      return {
        points: [{ x: startX, y: startY }, { x: startX + 12, y: startY + index % 5 - 2 }],
        color: colors[(index + Math.floor(index / 32)) % colors.length],
        size: 1.3 + (index % 5) * 0.17,
      };
    });
    return { status: await editor.setDrawQueue(strokes, { animate, durationMs: 4_000 }), strokes: strokes.length };
  }, animate);

  const immediate = await runLegacyDrawing(false);
  expect(immediate).toEqual({ status: "completed", strokes: 1_136 });
  await canvasElementCount(page, immediate.strokes);
  await expect.poll(() => paintedPixels(page, { from: 0.22, to: 0.78 }, "ink")).toBeGreaterThan(15_000);
  const immediateArtwork = await artDrawing(page);
  await canvas(page).locator(".excalidraw").press("ControlOrMeta+z");
  await canvasElementCount(page, 0);
  await expect.poll(() => paintedPixels(page, { from: 0.22, to: 0.78 }, "ink")).toBe(0);

  expect(await runLegacyDrawing(true)).toEqual(immediate);
  await canvasElementCount(page, immediate.strokes);
  await expect.poll(() => artDrawing(page)).toEqual(immediateArtwork);
});

test("falls back to a single pane below lg and restores the split when wide again", async ({ page: alice }) => {
  await openSoloDesktopChat(alice);
  await enterCanvasSplit(alice);
  await expect(alice.locator("[data-split-pane]")).toBeVisible();

  // Narrow: the split unmounts to the active workspace (chat) without
  // touching the hash; widening restores the split untouched.
  await alice.setViewportSize({ height: 860, width: 900 });
  await expect(alice.locator("[data-split-pane]")).toHaveCount(0);
  await expect(alice.getByRole("textbox", { name: "Write a message", exact: true }).last()).toBeVisible();
  await expect(canvas(alice)).toHaveCount(0);
  await expect(alice).toHaveURL(/#chat\+canvas$/);

  await alice.setViewportSize({ height: 860, width: 1440 });
  await expect(alice.locator("[data-split-pane]")).toBeVisible();
  await expect(canvas(alice).last()).toBeVisible();

  // Below lg a dock click is a plain switch: it drops the split hash, so
  // widening again stays in the single canvas workspace.
  await alice.setViewportSize({ height: 860, width: 900 });
  await expect(alice.locator("[data-split-pane]")).toHaveCount(0);
  await dockButton(alice, "Canvas").click();
  await expect(canvas(alice)).toHaveCount(1);
  await expect(alice).toHaveURL(/#canvas$/);
  await alice.setViewportSize({ height: 860, width: 1440 });
  await expect(alice.locator("[data-split-pane]")).toHaveCount(0);
  await expect(canvas(alice)).toHaveCount(1);
});

test("mobile dock keeps one pane and leaves the current pane open on repeat clicks", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { height: 812, width: 375 } });
  const page = await context.newPage();
  try {
    await page.goto(`/en/room/${randomInt(1000, 10000)}#chat+canvas`);
    await expect(chat(page)).toBeEditable({ timeout: 30_000 });
    await expect(splitPane(page)).toHaveCount(0);
    await expect(canvas(page)).toHaveCount(0);

    await dockButton(page, "Canvas").click();
    await expect(page).toHaveURL(/#canvas$/);
    await expect(canvas(page)).toBeVisible();
    for (const width of [375, 1440, 520, 320, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const toolbar = canvasToolbar(page);
      await expect(toolbar).toHaveCount(1);
      await expect(toolbar).toBeInViewport({ ratio: 1 });
      const mobileToolbar = /App-toolbar--mobile/;
      if (width <= 375) await expect(toolbar).toHaveClass(mobileToolbar);
      if (width === 1440) await expect(toolbar).not.toHaveClass(mobileToolbar);
      for (const name of ["Sticky note", "Insert image", "Embed webpage"]) {
        const tool = toolbar.getByRole("button", { name, exact: true });
        await expect(tool).toBeVisible();
        await expect(tool).toBeInViewport({ ratio: 1 });
        await expect(canvas(page).getByRole("button", { name, exact: true })).toHaveCount(1);
      }
    }
    await expect(chat(page)).toHaveCount(0);
    await dockButton(page, "Canvas").click();
    await expect(page).toHaveURL(/#canvas$/);
    await expect(canvas(page)).toBeVisible();

    await dockButton(page, "Collaborate").click();
    await expect(page).toHaveURL(/#collaborate$/);
    await expect(collaboration(page)).toBeVisible();
    await expect(canvas(page)).toHaveCount(0);
    await dockButton(page, "Collaborate").click();
    await expect(page).toHaveURL(/#collaborate$/);
    await expect(collaboration(page)).toBeVisible();

    await dockButton(page, "Canvas").click();
    await expect(page).toHaveURL(/#canvas$/);
    await expect(canvas(page)).toBeVisible();
    await expect(collaboration(page)).toHaveCount(0);
    await expect(splitPane(page)).toHaveCount(0);
    await dockButton(page, "Chat").click();
    await expect(page).toHaveURL(/#chat$/);
    await expect(chat(page)).toBeEditable();
    await expect(canvas(page)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("legacy workspace links still open their panels without dock entries", async ({ pair: { alice } }) => {
  for (const [hash, button] of [
    ["#files", "Drop, paste, or choose files"],
    ["#voice", "Turn microphone on"],
    ["#video", "Turn camera on"],
    ["#watch", /^Choose local media\b/],
  ] as const) {
    await openLegacyWorkspace(alice, hash);
    await expect(alice.getByRole("button", { name: button, exact: true })).toBeVisible();
    await expect(chat(alice)).toHaveCount(0);
    await expect(splitPane(alice)).toHaveCount(0);
  }

  await dockButton(alice, "Collaborate").click();
  await expect(alice).toHaveURL(/#chat\+collaborate$/);
  await expect(collaboration(alice)).toBeVisible();
  await expect(chat(alice)).toBeVisible();

  await openLegacyWorkspace(alice, "#canvas");
  await expect(canvas(alice)).toBeVisible();
  await expect(splitPane(alice)).toHaveCount(0);
  await expect(chat(alice)).toHaveCount(0);

  await openLegacyWorkspace(alice, "#collaborate");
  await expect(collaboration(alice)).toBeVisible();
  await expect(splitPane(alice)).toHaveCount(0);
  await expect(chat(alice)).toHaveCount(0);
});
