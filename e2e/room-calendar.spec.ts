import { expect, test, type Locator, type Page } from "@playwright/test";
import { addCalendarDays, calendarToday, ROOM_CALENDAR_ROOM_ID, type CalendarPeriod } from "../src/shared/room-calendar-protocol";

const MARKER_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAZElEQVR4nO3PMQ0AIADAMNThCstYABEcDcmO/d3Yc52fGxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWjAaxdtNDFp3v6s4AAAAABJRU5ErkJggg==", "base64");

declare global {
  interface Window {
    __roomCalendarSignalingSockets: WebSocket[];
  }
}

async function preparePage(page: Page) {
  await page.route("**/api/turn/credentials", (route) => route.fulfill({ status: 503, json: { error: "TURN disabled for local test." } }));
  await page.addInitScript(() => {
    window.__roomCalendarSignalingSockets = [];
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget) as WebSocket;
        if (String(args[0]).includes("/api/rooms/1024/ws")) window.__roomCalendarSignalingSockets.push(socket);
        return socket;
      },
    });
  });
}

function signalingMessage(raw: unknown): { type?: string; requestId?: string } | null {
  if (typeof raw !== "string") return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

async function dropCalendarWriteAckOnce(page: Page) {
  const fault = { armed: false, dropped: false, requestId: "", sent: [] as string[] };
  await page.routeWebSocket(`**/api/rooms/${ROOM_CALENDAR_ROOM_ID}/ws`, (client) => {
    const server = client.connectToServer();
    client.onMessage((raw) => {
      const message = signalingMessage(raw);
      if (fault.armed && message?.type?.startsWith("calendar-")) {
        fault.sent.push(message.type);
        if (message.type === "calendar-set-busy" && !fault.requestId) fault.requestId = message.requestId ?? "";
      }
      server.send(raw);
    });
    server.onMessage((raw) => {
      const message = signalingMessage(raw);
      if (!fault.dropped && fault.requestId && message?.type === "calendar-ack" && message.requestId === fault.requestId) {
        fault.dropped = true;
        return;
      }
      client.send(raw);
    });
  });
  return fault;
}

async function openCalendar(page: Page) {
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Calendar", exact: true });
  await expect(dialog).toHaveAttribute("data-calendar-ready", "true");
  return dialog;
}

async function selectDay(dialog: Locator, date: string) {
  const month = date.slice(0, 7);
  const currentMonth = dialog.locator("[data-calendar-month]");
  if ((await currentMonth.getAttribute("data-calendar-month")) !== month) {
    await dialog.getByRole("button", { name: "Next month", exact: true }).click();
  }
  await expect(currentMonth).toHaveAttribute("data-calendar-month", month);
  const day = dialog.locator(`[data-calendar-day="${date}"]`);
  await expect(day).toBeEnabled();
  await day.click();
  return day;
}

function periodCell(day: Locator, period: CalendarPeriod) {
  return day.locator(`[data-calendar-period="${period}"]`);
}

function observeFetches(page: Page) {
  const fetches: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (["fetch", "xhr"].includes(request.resourceType()) && !["/version.json", "/api/turn/credentials"].includes(path)) {
      fetches.push(path);
    }
  });
  return fetches;
}

async function setOwnBusy(dialog: Locator, busy: boolean, period: CalendarPeriod = "am") {
  const toggle = dialog.locator(`[data-calendar-toggle="${period}"]`);
  await expect(toggle).toBeEnabled();
  const part = period === "am" ? "morning" : "afternoon";
  const targetLabel = busy ? `Remove ${part} mark` : `Mark ${part} busy`;
  if (!(await dialog.getByRole("button", { name: targetLabel, exact: true }).count())) await toggle.click();
  await expect(toggle).toHaveAccessibleName(targetLabel);
  await expect(toggle).toBeEnabled();
}

async function leaveRoom(page: Page) {
  await page.locator(".zest-room-dock").getByRole("button", { name: "Exit room", exact: true }).click();
  await page.getByRole("dialog", { name: "Leave this room?" }).getByRole("button", { name: "Exit room", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/?$/);
}

async function sendChat(sender: Page, receiver: Page, text: string) {
  const composer = sender.getByRole("textbox", { name: "Write a message", exact: true });
  await expect(composer).toBeEditable();
  await composer.fill(text);
  await composer.press("Enter");
  await expect(receiver.getByText(text, { exact: true })).toBeVisible();
}

test("persists and synchronizes the 1024 calendar across two browser sessions and signaling recovery", async ({ browser }) => {
  const [firstContext, secondContext] = await Promise.all([
    browser.newContext(),
    browser.newContext({ viewport: { width: 390, height: 844 } }),
  ]);
  try {
    const [first, second] = await Promise.all([firstContext.newPage(), secondContext.newPage()]);
    await Promise.all([preparePage(first), preparePage(second)]);
    const ackFault = await dropCalendarWriteAckOnce(second);
    const room = `/en/room/${ROOM_CALENDAR_ROOM_ID}#chat`;
    const date = addCalendarDays(calendarToday(), 1);

    await first.goto(room);
    let firstCalendar = await openCalendar(first);
    await selectDay(firstCalendar, date);
    await firstCalendar.getByRole("combobox", { name: "Your marker" }).selectOption("star");
    await setOwnBusy(firstCalendar, false, "pm");
    await setOwnBusy(firstCalendar, true);
    await first.keyboard.press("Escape");
    await expect(firstCalendar).toBeHidden();
    await expect(first.locator("[data-calendar-busy]")).toHaveText("Busy");
    await leaveRoom(first);

    // The receiver enters an empty room and inherits its free calendar seat.
    await second.goto(room);
    await expect(second.locator("[data-calendar-busy]")).toHaveText("Busy");
    const secondCalendar = await openCalendar(second);
    const secondDay = await selectDay(secondCalendar, date);
    const secondMorning = periodCell(secondDay, "am");
    const secondAfternoon = periodCell(secondDay, "pm");
    await expect(secondMorning.locator('[data-calendar-marker="star"]')).toHaveCount(1);
    await expect(secondCalendar.locator('[data-calendar-toggle="am"]')).toHaveAccessibleName("Remove morning mark");
    await expect(secondCalendar.locator('[data-calendar-toggle="pm"]')).toHaveAccessibleName("Mark afternoon busy");

    await first.goto(room);
    firstCalendar = await openCalendar(first);
    let firstDay = await selectDay(firstCalendar, date);
    await setOwnBusy(firstCalendar, false);
    await setOwnBusy(firstCalendar, false, "pm");
    await expect(secondMorning.locator("[data-calendar-marker]")).toHaveCount(1);
    await expect(secondAfternoon.locator("[data-calendar-marker]")).toHaveCount(0);

    const uploadFetches = observeFetches(first);
    await firstCalendar.locator("[data-calendar-marker-file]").setInputFiles({
      name: "marker.png", mimeType: "image/png", buffer: MARKER_PNG,
    });
    await expect(firstCalendar.getByRole("combobox", { name: "Your marker" })).toHaveValue("image");
    await setOwnBusy(firstCalendar, true);
    await setOwnBusy(firstCalendar, true, "pm");
    await expect(secondMorning.locator("[data-calendar-marker]")).toHaveCount(2);
    await expect(secondAfternoon.locator("[data-calendar-marker]")).toHaveCount(1);
    await expect(secondMorning.locator('[data-calendar-marker="image"]')).toHaveJSProperty("naturalWidth", 48);
    await expect(secondAfternoon.locator('[data-calendar-marker="image"]')).toHaveJSProperty("naturalWidth", 48);
    expect(uploadFetches).toEqual([]);

    const fetches = observeFetches(second);
    ackFault.armed = true;
    const unconfirmedWrite = secondCalendar.locator('[data-calendar-toggle="am"]');
    await unconfirmedWrite.click();
    await expect.poll(() => ackFault.dropped).toBe(true);
    await expect(unconfirmedWrite).toBeDisabled();
    await expect(periodCell(firstDay, "am").locator("[data-calendar-marker]")).toHaveCount(1);
    await expect(periodCell(firstDay, "am").locator('[data-calendar-marker="image"]')).toHaveCount(1);
    await expect(periodCell(firstDay, "pm").locator('[data-calendar-marker="image"]')).toHaveCount(1);
    await expect(secondCalendar.getByRole("status")).toHaveText(/The save could not be confirmed/);
    await expect(unconfirmedWrite).toHaveAccessibleName("Mark morning busy");
    await expect(unconfirmedWrite).toBeEnabled();
    expect(ackFault.sent).toEqual(["calendar-set-busy", "calendar-subscribe"]);
    expect(fetches).toEqual([]);
    ackFault.armed = false;
    expect(await second.evaluate(() => window.__roomCalendarSignalingSockets.length)).toBe(1);

    await firstContext.setOffline(true);
    await first.evaluate(() => {
      const socket = window.__roomCalendarSignalingSockets.find((candidate) => candidate.readyState === WebSocket.OPEN);
      if (!socket) throw new Error("Expected an active room signaling socket.");
      socket.close(4001, "Test network loss");
    });
    await expect(firstCalendar).toHaveAttribute("data-calendar-ready", "false");
    await expect(firstCalendar.locator('[data-calendar-toggle="am"]')).toBeDisabled();
    await expect(firstCalendar.locator('[data-calendar-toggle="pm"]')).toBeDisabled();
    await expect(periodCell(firstDay, "am").locator('[data-calendar-marker="image"]')).toHaveCount(1);
    await setOwnBusy(secondCalendar, true);
    await firstContext.setOffline(false);

    await expect(firstCalendar).toHaveAttribute("data-calendar-ready", "true");
    await expect(periodCell(firstDay, "am").locator("[data-calendar-marker]")).toHaveCount(2);
    await first.reload();
    firstCalendar = await openCalendar(first);
    firstDay = await selectDay(firstCalendar, date);
    await expect(periodCell(firstDay, "am").locator("[data-calendar-marker]")).toHaveCount(2);
    await expect(periodCell(firstDay, "pm").locator('[data-calendar-marker="image"]')).toHaveJSProperty("naturalWidth", 48);
    await expect(firstCalendar.getByRole("combobox", { name: "Your marker" })).toHaveValue("image");

    await setOwnBusy(firstCalendar, false);
    await setOwnBusy(firstCalendar, false, "pm");
    await setOwnBusy(secondCalendar, false);
    await expect(firstDay.locator("[data-calendar-marker]")).toHaveCount(0);
    for (const [page, dialog] of [[first, firstCalendar], [second, secondCalendar]] as const) {
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
    await sendChat(first, second, "Calendar session message from the first browser");
    await sendChat(second, first, "Calendar session reply from the second browser");
    await Promise.all([leaveRoom(first), leaveRoom(second)]);
  } finally {
    await Promise.all([firstContext.close(), secondContext.close()]);
  }
});
