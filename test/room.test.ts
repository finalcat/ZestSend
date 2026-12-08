import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addCalendarDays,
  calendarToday,
  DEFAULT_CALENDAR_STYLES,
  ROOM_CALENDAR_ROOM_ID,
  type CalendarClientMessage,
  type CalendarSeat,
} from "../src/shared/room-calendar-protocol";
import {
  SIGNALING_HEARTBEAT_CAPABILITY,
  SIGNALING_HEARTBEAT_REQUEST,
  SIGNALING_HEARTBEAT_RESPONSE,
} from "../src/shared/signaling-protocol";

type JsonMessage = Record<string, unknown> & { type?: string };
type SocketMessage = JsonMessage | string;

class MessageInbox {
  private messages: SocketMessage[] = [];
  private waiters: Array<{
    predicate: (message: SocketMessage) => boolean;
    resolve: (message: SocketMessage) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const raw = String(event.data);
      let message: SocketMessage = raw;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === "object" && parsed !== null) message = parsed as JsonMessage;
      } catch {
        // Keep protocol strings as strings for auto-response assertions.
      }
      const index = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (index < 0) {
        this.messages.push(message);
        return;
      }
      const [waiter] = this.waiters.splice(index, 1);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    });
  }

  next(predicate: (message: SocketMessage) => boolean, timeoutMs = 2_000): Promise<SocketMessage> {
    const index = this.messages.findIndex(predicate);
    if (index >= 0) {
      const [message] = this.messages.splice(index, 1);
      return Promise.resolve(message!);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const waiterIndex = this.waiters.indexOf(waiter);
          if (waiterIndex >= 0) this.waiters.splice(waiterIndex, 1);
          reject(new Error("Timed out waiting for WebSocket message."));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  nextType(type: string, timeoutMs?: number): Promise<JsonMessage> {
    return this.next((message) => typeof message !== "string" && message.type === type, timeoutMs) as Promise<JsonMessage>;
  }
}

const sockets = new Set<WebSocket>();

async function openRoomSocket(roomId: string, pathRoomId = roomId) {
  const id = env.ROOMS.idFromName(roomId);
  const stub = env.ROOMS.get(id);
  const response = await stub.fetch(`https://room.test/api/rooms/${pathRoomId}/ws`, {
    headers: { Upgrade: "websocket" },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`Expected WebSocket upgrade, got ${response.status}.`);
  socket.accept();
  sockets.add(socket);
  return { inbox: new MessageInbox(socket), socket, stub };
}

async function hello(
  socket: WebSocket,
  inbox: MessageInbox,
  mode: "new" | "resume-signaling" | "restart-peer" = "new",
  resumeToken?: string,
  capabilities?: string[],
) {
  const welcome = inbox.nextType("welcome");
  socket.send(JSON.stringify({
    type: "hello",
    mode,
    ...(resumeToken ? { resumeToken } : {}),
    ...(capabilities ? { capabilities } : {}),
  }));
  return welcome;
}

async function inspectRoom(stub: DurableObjectStub) {
  return runInDurableObject(stub, async (_instance, state) => ({
    alarm: await state.storage.getAlarm(),
    room: await state.storage.get<{
      epoch: number;
      slots: Array<{ connectionId: string | null; leaseExpiresAt: number | null; slotId: string; lastSeenAt?: number }>;
    }>("room-state-v2"),
  }));
}

afterEach(() => {
  for (const socket of sockets) {
    try {
      socket.close(1000, "Test cleanup");
    } catch {
      // The test may already have closed this socket.
    }
  }
  sockets.clear();
});

type RoomSocket = Awaited<ReturnType<typeof openRoomSocket>>;
type CalendarRequest = CalendarClientMessage extends infer Message
  ? Message extends { requestId: string } ? Omit<Message, "requestId"> : never
  : never;

const MARKER_PNG = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAZElEQVR4nO3PMQ0AIADAMNThCstYABEcDcmO/d3Yc52fGxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWhAAxrQgAY0oAENaEADGtCABjSgAQ1oQAMa0IAGNKABDWjAaxdtNDFp3v6s4AAAAABJRU5ErkJggg==";
const TOO_WIDE_MARKER_PNG = "iVBORw0KGgoAAAANSUhEUgAAADEAAAAwCAYAAAC4wJK5AAAAVklEQVR4nO3PQRHAIADAMNThapaxADJWuDz6b8aa37698fcABEQsiEoQlSAqQVSCqARRCaISRCWIShCVICpBVIKoBFEJohJEJYhKEJUgKkFUgqj0BOIA77Oyaf++rIMAAAAASUVORK5CYII=";

function requestCalendar(client: RoomSocket, message: CalendarRequest, responseType: string) {
  const requestId = crypto.randomUUID();
  const response = client.inbox.next((candidate) => typeof candidate !== "string"
    && candidate.type === responseType && candidate.requestId === requestId);
  client.socket.send(JSON.stringify({ ...message, requestId }));
  return response;
}

function subscribeCalendar(client: RoomSocket, date: string, preferredSeat?: CalendarSeat) {
  return requestCalendar(client, { type: "calendar-subscribe", month: date.slice(0, 7), preferredSeat }, "calendar-month");
}

async function leaveRoom(client: RoomSocket) {
  const left = client.inbox.nextType("left");
  client.socket.send(JSON.stringify({ type: "leave" }));
  await left;
}

describe("1024 room calendar protocol", () => {
  beforeEach(async () => {
    await runInDurableObject(env.ROOMS.getByName(ROOM_CALENDAR_ROOM_ID), async (_instance, state) => {
      for (const socket of state.getWebSockets()) socket.close(1000, "Calendar test reset");
      await state.storage.deleteAll();
    });
  });

  it("requires an admitted 1024 seat even if another Durable Object receives a 1024 URL", async () => {
    const today = calendarToday();
    const subscription = { type: "calendar-subscribe", month: today.slice(0, 7) } as const;
    const wrongRoom = await openRoomSocket("1023", ROOM_CALENDAR_ROOM_ID);
    expect((await hello(wrongRoom.socket, wrongRoom.inbox)).calendarAvailable).toBeUndefined();
    expect(await requestCalendar(wrongRoom, subscription, "calendar-error")).toMatchObject({ code: "forbidden" });

    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    expect(await requestCalendar(first, subscription, "calendar-error")).toMatchObject({ code: "forbidden" });
    expect(await hello(first.socket, first.inbox)).toMatchObject({ calendarAvailable: true, peerCount: 1 });
    expect(await subscribeCalendar(first, today)).toMatchObject({ seat: "A", days: [] });
    const second = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    expect(await hello(second.socket, second.inbox)).toMatchObject({ calendarAvailable: true, peerCount: 2 });
    expect(await subscribeCalendar(second, today, "A")).toMatchObject({ seat: "B", days: [] });

    const third = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    const rejected = third.inbox.nextType("error");
    third.socket.send(JSON.stringify({ type: "hello", mode: "new" }));
    expect(await rejected).toMatchObject({ code: "room-full" });
  });

  it("keeps both marks on a shared day and only pushes changes to current subscribers", async () => {
    const today = calendarToday();
    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(first.socket, first.inbox);
    await subscribeCalendar(first, today);
    const second = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(second.socket, second.inbox);
    await subscribeCalendar(second, today);

    const mark = { type: "calendar-set-busy", date: today, busy: true } as const;
    await Promise.all([
      requestCalendar(first, mark, "calendar-ack"),
      requestCalendar(second, mark, "calendar-ack"),
    ]);
    for (const client of [first, second]) {
      const updates = await Promise.all([client.inbox.nextType("calendar-change"), client.inbox.nextType("calendar-change")]);
      expect(updates[1]).toMatchObject({
        day: { date: today, seats: ["A", "B"], periods: { am: ["A", "B"], pm: ["A", "B"] } },
      });
    }

    await requestCalendar(first, mark, "calendar-ack");
    const afterRepeat = await subscribeCalendar(second, today);
    expect(afterRepeat).toMatchObject({ days: [{ date: today, seats: ["A", "B"] }] });
    await requestCalendar(first, { ...mark, busy: false }, "calendar-ack");
    // The next frame is the cancellation, so the repeated write produced no spurious update.
    expect(await second.inbox.nextType("calendar-change")).toMatchObject({ day: { date: today, seats: ["B"] } });

    await requestCalendar(second, { type: "calendar-unsubscribe" }, "calendar-ack");
    await requestCalendar(first, { type: "calendar-set-style", style: "star" }, "calendar-ack");
    expect(await subscribeCalendar(second, today)).toMatchObject({
      styles: { A: "star", B: DEFAULT_CALENDAR_STYLES.B },
      days: [{ date: today, seats: ["B"] }],
    });
    await requestCalendar(first, { type: "calendar-set-style", style: "moon" }, "calendar-ack");
    expect(await second.inbox.nextType("calendar-change")).toMatchObject({ styles: { A: "moon" } });
  });

  it("edits each half-day independently, including dates saved as legacy whole-day marks", async () => {
    const today = calendarToday();
    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await runInDurableObject(first.stub, (_instance, state) => state.storage.put(`room-calendar:v1:day:${today}`, { A: true, B: false }));
    await hello(first.socket, first.inbox);
    expect(await subscribeCalendar(first, today)).toMatchObject({
      days: [{ date: today, seats: ["A"], periods: { am: ["A"], pm: ["A"] } }],
    });
    const second = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(second.socket, second.inbox);
    await subscribeCalendar(second, today);
    await Promise.all([
      requestCalendar(first, { type: "calendar-set-busy", date: today, period: "am", busy: false }, "calendar-ack"),
      requestCalendar(second, { type: "calendar-set-busy", date: today, period: "am", busy: true }, "calendar-ack"),
    ]);
    expect(await subscribeCalendar(first, today)).toMatchObject({
      days: [{ date: today, seats: ["A", "B"], periods: { am: ["B"], pm: ["A"] } }],
    });
  });

  it("announces whether the room has any upcoming marks to occupants with the calendar closed", async () => {
    const today = calendarToday();
    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    // Past marks still in the retention window should not turn on the room indicator.
    await runInDurableObject(first.stub, (_instance, state) => state.storage.put(
      `room-calendar:v1:day:${addCalendarDays(today, -1)}`, { A: true, B: false },
    ));
    expect(await hello(first.socket, first.inbox)).toMatchObject({ calendarHasUpcomingMarks: false });
    await subscribeCalendar(first, today);
    const observer = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    expect(await hello(observer.socket, observer.inbox)).toMatchObject({ calendarHasUpcomingMarks: false });

    const mark = { type: "calendar-set-busy", date: today, period: "pm" } as const;
    await requestCalendar(first, { ...mark, busy: true }, "calendar-ack");
    expect(await observer.inbox.nextType("calendar-presence")).toMatchObject({ hasUpcomingMarks: true });
    await leaveRoom(observer);
    const lateObserver = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    expect(await hello(lateObserver.socket, lateObserver.inbox)).toMatchObject({ calendarHasUpcomingMarks: true });
    await requestCalendar(first, { ...mark, busy: false }, "calendar-ack");
    expect(await lateObserver.inbox.nextType("calendar-presence")).toMatchObject({ hasUpcomingMarks: false });
  });

  it("rejects non-PNG and oversized markers and restores a valid uploaded marker after reconnecting", async () => {
    const today = calendarToday();
    const client = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    const welcome = await hello(client.socket, client.inbox);
    await subscribeCalendar(client, today);
    for (const png of ["Y29ycnVwdA==", TOO_WIDE_MARKER_PNG]) {
      expect(await requestCalendar(client, { type: "calendar-set-style", style: { kind: "image", png } }, "calendar-error"))
        .toMatchObject({ code: "invalid" });
    }
    expect(await subscribeCalendar(client, today)).toMatchObject({ styles: DEFAULT_CALENDAR_STYLES });

    const image = { kind: "image", png: MARKER_PNG } as const;
    await requestCalendar(client, { type: "calendar-set-style", style: image }, "calendar-ack");
    expect(await client.inbox.nextType("calendar-change")).toMatchObject({ styles: { A: image, B: DEFAULT_CALENDAR_STYLES.B } });
    const resumed = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(resumed.socket, resumed.inbox, "resume-signaling", String(welcome.resumeToken));
    expect(await subscribeCalendar(resumed, today)).toMatchObject({ styles: { A: image, B: DEFAULT_CALENDAR_STYLES.B } });
  });

  it("keeps marks after both leave and preserves edit assignments when a seat resumes", async () => {
    const today = calendarToday();
    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    const firstWelcome = await hello(first.socket, first.inbox);
    expect(await subscribeCalendar(first, today, "B")).toMatchObject({ seat: "B" });
    await requestCalendar(first, { type: "calendar-set-busy", date: today, busy: true }, "calendar-ack");

    const resumed = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    expect(await hello(resumed.socket, resumed.inbox, "resume-signaling", String(firstWelcome.resumeToken)))
      .toMatchObject({ slotId: firstWelcome.slotId, resumed: true });
    expect(await subscribeCalendar(resumed, today, "A")).toMatchObject({ seat: "B", days: [{ date: today, seats: ["B"] }] });
    const second = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(second.socket, second.inbox);
    expect(await subscribeCalendar(second, today, "B")).toMatchObject({ seat: "A" });
    await leaveRoom(resumed);
    await leaveRoom(second);
    expect((await inspectRoom(second.stub)).room).toBeUndefined();

    const later = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(later.socket, later.inbox);
    expect(await subscribeCalendar(later, today, "B")).toMatchObject({ seat: "B", days: [{ date: today, seats: ["B"] }] });
    await requestCalendar(later, { type: "calendar-set-busy", date: today, busy: false }, "calendar-ack");
    expect(await subscribeCalendar(later, today, "B")).toMatchObject({ days: [] });
  });

  it("includes the last 30 Shanghai dates as read-only and clears older rows alongside a signaling lease", async () => {
    expect(calendarToday(Date.parse("2026-12-08T15:59:59Z"))).toBe("2026-12-08");
    expect(calendarToday(Date.parse("2026-12-08T16:00:00Z"))).toBe("2026-12-09");
    const today = calendarToday();
    const cutoff = addCalendarDays(today, -30);
    const expired = addCalendarDays(cutoff, -1);
    const first = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    await hello(first.socket, first.inbox);
    const second = await openRoomSocket(ROOM_CALENDAR_ROOM_ID);
    const secondWelcome = await hello(second.socket, second.inbox);
    const disconnected = first.inbox.nextType("peer-disconnected");
    second.socket.close(1000, "Network interruption");
    await disconnected;

    const expiredKey = `room-calendar:v1:day:${expired}`;
    const cutoffKey = `room-calendar:v1:day:${cutoff}`;
    await runInDurableObject(first.stub, async (_instance, state) => {
      await state.storage.put({ [cutoffKey]: { A: true, B: false }, [expiredKey]: { A: true, B: false } });
    });
    expect(await subscribeCalendar(first, expired)).toMatchObject({
      days: expired.slice(0, 7) === cutoff.slice(0, 7) ? [{ date: cutoff, seats: ["A"] }] : [],
    });
    expect(await subscribeCalendar(first, cutoff)).toMatchObject({ days: [{ date: cutoff, seats: ["A"] }] });
    expect(await requestCalendar(first, { type: "calendar-set-busy", date: cutoff, busy: false }, "calendar-error"))
      .toMatchObject({ code: "invalid" });

    await runInDurableObject(first.stub, async (_instance, state) => {
      const room = await state.storage.get<{ slots: Array<{ leaseExpiresAt: number | null; slotId: string }> }>("room-state-v2");
      const slot = room?.slots.find((candidate) => candidate.slotId === secondWelcome.slotId);
      if (!slot) throw new Error("Expected a disconnected signaling seat.");
      slot.leaseExpiresAt = Date.now() - 1;
      await state.storage.put({
        "room-state-v2": room,
        "room-calendar:v1:meta": { styles: DEFAULT_CALENDAR_STYLES, nextCleanupAt: Date.now() - 1 },
      });
      await state.storage.setAlarm(Date.now() + 5_000);
    });

    const peerLeft = first.inbox.nextType("peer-left");
    expect(await runDurableObjectAlarm(first.stub)).toBe(true);
    expect(await peerLeft).toMatchObject({ slotId: secondWelcome.slotId, reason: "lease-expired" });
    const result = await runInDurableObject(first.stub, async (_instance, state) => ({
      expired: await state.storage.get(expiredKey),
      cutoff: await state.storage.get(cutoffKey),
      alarm: await state.storage.getAlarm(),
    }));
    expect(result.expired).toBeUndefined();
    expect(result.cutoff).toEqual({ A: true, B: false });
    expect(result.alarm).toBeGreaterThan(Date.now());
  });
});

describe("Durable Object room protocol", () => {
  it("admits two participants and rejects a third", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    const firstWelcome = await hello(first.socket, first.inbox);
    expect(firstWelcome.peerCount).toBe(1);

    const firstNegotiation = first.inbox.nextType("negotiate");
    const second = await openRoomSocket(roomId);
    const secondWelcome = await hello(second.socket, second.inbox);
    expect(secondWelcome.peerCount).toBe(2);
    const negotiation = await firstNegotiation;
    expect(negotiation.slotId).toBe(secondWelcome.slotId);

    const third = await openRoomSocket(roomId);
    const rejection = third.inbox.nextType("error");
    third.socket.send(JSON.stringify({ type: "hello", mode: "new" }));
    expect((await rejection).code).toBe("room-full");
  });

  it("keeps the legacy first JSON ping handshake working", async () => {
    const client = await openRoomSocket(crypto.randomUUID());
    const welcome = client.inbox.nextType("welcome");
    const pong = client.inbox.nextType("pong");
    client.socket.send(JSON.stringify({ type: "ping" }));

    expect((await welcome).peerCount).toBe(1);
    expect((await pong).type).toBe("pong");
  });

  it("keeps legacy active heartbeats out of room Storage", async () => {
    const client = await openRoomSocket(crypto.randomUUID());
    await hello(client.socket, client.inbox);
    const before = (await inspectRoom(client.stub)).room;

    const pong = client.inbox.nextType("pong");
    client.socket.send(JSON.stringify({ type: "ping" }));
    await pong;

    const after = (await inspectRoom(client.stub)).room;
    expect(after).toEqual(before);
    expect(after?.slots[0]?.lastSeenAt).toBeUndefined();
  });

  it("auto-replies to the v3 heartbeat without admission or waking an evicted Durable Object", async () => {
    const client = await openRoomSocket(crypto.randomUUID());
    const pendingReply = client.inbox.next((message) => message === SIGNALING_HEARTBEAT_RESPONSE);
    client.socket.send(SIGNALING_HEARTBEAT_REQUEST);
    expect(await pendingReply).toBe(SIGNALING_HEARTBEAT_RESPONSE);

    const welcome = client.inbox.nextType("welcome");
    client.socket.send(JSON.stringify({
      type: "hello",
      mode: "new",
      capabilities: [SIGNALING_HEARTBEAT_CAPABILITY],
    }));
    expect(await welcome).toMatchObject({ peerCount: 1, heartbeatProtocol: "auto-response-v3" });
    expect((await inspectRoom(client.stub)).room?.slots).toHaveLength(1);

    await evictDurableObject(client.stub);
    const activeReply = client.inbox.next((message) => message === SIGNALING_HEARTBEAT_RESPONSE);
    client.socket.send(SIGNALING_HEARTBEAT_REQUEST);
    expect(await activeReply).toBe(SIGNALING_HEARTBEAT_RESPONSE);
    await expect(evictDurableObject(client.stub)).rejects.toThrow();
  });

  it("does not schedule active-session sweeps and only alarms for real deadlines", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    const pendingAlarm = (await inspectRoom(first.stub)).alarm;
    expect(pendingAlarm).not.toBeNull();
    await hello(first.socket, first.inbox);
    expect((await inspectRoom(first.stub)).alarm).toBeNull();

    const second = await openRoomSocket(roomId);
    await hello(second.socket, second.inbox);
    expect((await inspectRoom(first.stub)).alarm).toBeNull();

    const disconnected = first.inbox.nextType("peer-disconnected");
    second.socket.close(1000, "network interruption");
    await disconnected;
    expect((await inspectRoom(first.stub)).alarm).not.toBeNull();
  });

  it("clears a legacy periodic alarm after the upgraded room runs it", async () => {
    const client = await openRoomSocket(crypto.randomUUID());
    await hello(client.socket, client.inbox);
    await runInDurableObject(client.stub, (_instance, state) => state.storage.setAlarm(Date.now() + 60_000));

    expect((await inspectRoom(client.stub)).alarm).not.toBeNull();
    expect(await runDurableObjectAlarm(client.stub)).toBe(true);
    expect((await inspectRoom(client.stub)).alarm).toBeNull();
    expect(await runDurableObjectAlarm(client.stub)).toBe(false);
  });

  it("expires a lease once, notifies the waiting participant, and leaves no follow-up alarm", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    await hello(first.socket, first.inbox);
    const second = await openRoomSocket(roomId);
    const secondWelcome = await hello(second.socket, second.inbox);

    const disconnected = first.inbox.nextType("peer-disconnected");
    second.socket.close(1000, "network interruption");
    await disconnected;

    await runInDurableObject(first.stub, async (_instance, state) => {
      const room = await state.storage.get<{ slots: Array<{ leaseExpiresAt: number | null; slotId: string }> }>("room-state-v2");
      const slot = room?.slots.find((candidate) => candidate.slotId === secondWelcome.slotId);
      if (!slot) throw new Error("Disconnected participant slot was not persisted.");
      slot.leaseExpiresAt = Date.now() - 1;
      await state.storage.put("room-state-v2", room);
    });

    const peerLeft = first.inbox.nextType("peer-left");
    expect(await runDurableObjectAlarm(first.stub)).toBe(true);
    expect(await peerLeft).toMatchObject({ slotId: secondWelcome.slotId, reason: "lease-expired" });
    const after = await inspectRoom(first.stub);
    expect(after.room?.slots.map((slot) => slot.slotId)).toEqual([expect.any(String)]);
    expect(after.alarm).toBeNull();
    expect(await runDurableObjectAlarm(first.stub)).toBe(false);
  });

  it("times out pending handshakes and clears their one-shot alarm", async () => {
    const client = await openRoomSocket(crypto.randomUUID());
    await runInDurableObject(client.stub, (_instance, state) => {
      const socket = state.getWebSockets()[0];
      const attachment = socket?.deserializeAttachment() as { connectedAt: number; [key: string]: unknown } | null;
      if (!socket || !attachment) throw new Error("Pending socket attachment was not found.");
      socket.serializeAttachment({ ...attachment, connectedAt: Date.now() - 10_000 });
    });

    const timeoutMessage = client.inbox.nextType("error");
    expect(await runDurableObjectAlarm(client.stub)).toBe(true);
    expect((await timeoutMessage).code).toBe("hello-timeout");
    expect((await inspectRoom(client.stub)).alarm).toBeNull();
    expect(await runDurableObjectAlarm(client.stub)).toBe(false);
  });

  it("resumes a reserved seat, rotates its token, and ignores a delayed close from the old socket", async () => {
    const roomId = crypto.randomUUID();
    const original = await openRoomSocket(roomId);
    const firstWelcome = await hello(original.socket, original.inbox);
    const originalToken = firstWelcome.resumeToken;
    const slotId = firstWelcome.slotId;
    if (typeof originalToken !== "string" || typeof slotId !== "string") throw new Error("Welcome did not provide a resumable seat.");

    const replacement = await openRoomSocket(roomId);
    const replaced = original.inbox.nextType("replaced");
    const resumed = await hello(replacement.socket, replacement.inbox, "resume-signaling", originalToken);
    await replaced;
    expect(resumed).toMatchObject({ resumed: true, slotId, peerCount: 1 });
    expect(resumed.resumeToken).toEqual(expect.any(String));
    expect(resumed.resumeToken).not.toBe(originalToken);
    expect((await inspectRoom(replacement.stub)).room?.slots).toHaveLength(1);

    const staleResume = await openRoomSocket(roomId);
    const rejection = staleResume.inbox.nextType("error");
    staleResume.socket.send(JSON.stringify({ type: "hello", mode: "resume-signaling", resumeToken: originalToken }));
    expect((await rejection).code).toBe("resume-invalid");
  });

  it("allows only one of two simultaneous resumes to claim a seat token", async () => {
    const roomId = crypto.randomUUID();
    const original = await openRoomSocket(roomId);
    const firstWelcome = await hello(original.socket, original.inbox);
    const token = firstWelcome.resumeToken;
    if (typeof token !== "string") throw new Error("Welcome did not provide a resume token.");

    const firstResume = await openRoomSocket(roomId);
    const secondResume = await openRoomSocket(roomId);
    const firstResult = firstResume.inbox.next((message) => typeof message !== "string" && (message.type === "welcome" || message.type === "error"));
    const secondResult = secondResume.inbox.next((message) => typeof message !== "string" && (message.type === "welcome" || message.type === "error"));
    firstResume.socket.send(JSON.stringify({ type: "hello", mode: "resume-signaling", resumeToken: token }));
    secondResume.socket.send(JSON.stringify({ type: "hello", mode: "resume-signaling", resumeToken: token }));

    const results = await Promise.all([firstResult, secondResult]);
    expect(results.filter((message) => typeof message !== "string" && message.type === "welcome")).toHaveLength(1);
    expect(results.filter((message) => typeof message !== "string" && message.type === "error")).toMatchObject([
      expect.objectContaining({ code: "resume-invalid" }),
    ]);
    expect((await inspectRoom(original.stub)).room?.slots).toHaveLength(1);
  });

  it("rotates the peer session on restart and rejects signals from an earlier epoch", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    const firstWelcome = await hello(first.socket, first.inbox);
    const token = firstWelcome.resumeToken;
    const second = await openRoomSocket(roomId);
    const secondWelcome = await hello(second.socket, second.inbox);
    const oldEpoch = secondWelcome.epoch;
    const oldPeerSessionId = firstWelcome.peerSessionId;
    if (typeof token !== "string" || typeof oldEpoch !== "number" || typeof oldPeerSessionId !== "string"
      || typeof secondWelcome.peerSessionId !== "string" || typeof firstWelcome.slotId !== "string") {
      throw new Error("Welcome did not provide restart metadata.");
    }

    const replaced = first.inbox.nextType("replaced");
    const peerReady = second.inbox.nextType("peer-ready");
    const negotiation = second.inbox.nextType("negotiate");
    const restart = await openRoomSocket(roomId);
    const restarted = await hello(restart.socket, restart.inbox, "restart-peer", token);
    await replaced;
    await peerReady;
    await negotiation;
    if (typeof restarted.epoch !== "number") throw new Error("Restart welcome did not provide an epoch.");
    expect(restarted).toMatchObject({ resumed: true, slotId: firstWelcome.slotId });
    expect(restarted.peerSessionId).not.toBe(oldPeerSessionId);
    expect(restarted.epoch).toBeGreaterThan(oldEpoch);

    const staleSignal = restart.inbox.nextType("signal", 100);
    second.socket.send(JSON.stringify({
      type: "signal",
      epoch: oldEpoch,
      peerSessionId: secondWelcome.peerSessionId,
      payload: { candidate: { candidate: "candidate:stale" } },
    }));
    await expect(staleSignal).rejects.toThrow("Timed out");

    const forwarded = restart.inbox.nextType("signal");
    second.socket.send(JSON.stringify({
      type: "signal",
      epoch: restarted.epoch,
      peerSessionId: secondWelcome.peerSessionId,
      payload: { candidate: { candidate: "candidate:current" } },
    }));
    expect((await forwarded).payload).toEqual({ candidate: { candidate: "candidate:current" } });
  });

  it("releases a seat on explicit leave and admits the next participant", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    await hello(first.socket, first.inbox);
    const second = await openRoomSocket(roomId);
    await hello(second.socket, second.inbox);

    const peerLeft = first.inbox.nextType("peer-left");
    const left = second.inbox.nextType("left");
    second.socket.send(JSON.stringify({ type: "leave" }));
    expect((await left).type).toBe("left");
    expect(await peerLeft).toMatchObject({ reason: "explicit-leave", slotId: expect.any(String) });
    expect((await inspectRoom(first.stub)).room?.slots).toHaveLength(1);

    const next = await openRoomSocket(roomId);
    expect((await hello(next.socket, next.inbox)).peerCount).toBe(2);
  });

  it("keeps a lone disconnected seat without a timer and lazily frees it on the next admission", async () => {
    const roomId = crypto.randomUUID();
    const first = await openRoomSocket(roomId);
    const welcome = await hello(first.socket, first.inbox);
    first.socket.close(1000, "network interruption");

    let afterClose = await inspectRoom(first.stub);
    for (let attempt = 0; attempt < 20 && afterClose.room?.slots[0]?.connectionId !== null; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      afterClose = await inspectRoom(first.stub);
    }
    expect(afterClose.room?.slots[0]?.leaseExpiresAt).toEqual(expect.any(Number));
    expect(afterClose.alarm).toBeNull();

    await runInDurableObject(first.stub, async (_instance, state) => {
      const room = await state.storage.get<{ slots: Array<{ leaseExpiresAt: number | null; slotId: string }> }>("room-state-v2");
      const slot = room?.slots.find((candidate) => candidate.slotId === welcome.slotId);
      if (!slot) throw new Error("Disconnected participant slot was not persisted.");
      slot.leaseExpiresAt = Date.now() - 1;
      await state.storage.put("room-state-v2", room);
    });

    const next = await openRoomSocket(roomId);
    expect((await hello(next.socket, next.inbox)).peerCount).toBe(1);
    expect((await inspectRoom(next.stub)).room?.slots).toHaveLength(1);
  });

  it("rejects malformed and oversized signaling messages", async () => {
    const malformed = await openRoomSocket(crypto.randomUUID());
    const malformedError = malformed.inbox.nextType("error");
    malformed.socket.send("not-json");
    expect((await malformedError).code).toBe("invalid-message");

    const oversized = await openRoomSocket(crypto.randomUUID());
    const oversizedError = oversized.inbox.nextType("error");
    oversized.socket.send("x".repeat(128 * 1024 + 1));
    expect((await oversizedError).code).toBe("message-too-large");
  });
});
