export const ROOM_CALENDAR_ROOM_ID = "1024";
export const ROOM_CALENDAR_TIME_ZONE = "Asia/Shanghai";
export const ROOM_CALENDAR_HISTORY_DAYS = 30;
export const CALENDAR_MARKER_IMAGE_SIZE = 48;
export const CALENDAR_MARKER_IMAGE_MAX_BYTES = 12 * 1024;

export type CalendarSeat = "A" | "B";
export const CALENDAR_PERIODS = ["am", "pm"] as const;
export type CalendarPeriod = typeof CALENDAR_PERIODS[number];

export const CALENDAR_STYLES = ["blue", "purple", "green", "orange", "star", "diamond", "moon", "flag"] as const;
export type CalendarPresetStyle = typeof CALENDAR_STYLES[number];
export type CalendarImageStyle = { kind: "image"; png: string };
export type CalendarStyle = CalendarPresetStyle | CalendarImageStyle;
export type CalendarStyles = Record<CalendarSeat, CalendarStyle>;

export const DEFAULT_CALENDAR_STYLES = { A: "blue", B: "purple" } as const satisfies CalendarStyles;

export type CalendarDay = { date: string; seats: CalendarSeat[]; periods: Record<CalendarPeriod, CalendarSeat[]> };

export type CalendarClientMessage =
  | { type: "calendar-subscribe"; requestId: string; month: string; preferredSeat?: CalendarSeat }
  | { type: "calendar-unsubscribe"; requestId: string }
  | { type: "calendar-set-busy"; requestId: string; date: string; period?: CalendarPeriod; busy: boolean }
  | { type: "calendar-set-style"; requestId: string; style: CalendarStyle };

export type CalendarServerMessage =
  | { type: "calendar-month"; requestId: string; month: string; today: string; seat: CalendarSeat; styles: CalendarStyles; days: CalendarDay[] }
  | { type: "calendar-change"; today: string; day?: CalendarDay; styles?: CalendarStyles }
  | { type: "calendar-presence"; hasUpcomingMarks: boolean }
  | { type: "calendar-ack"; requestId: string }
  | { type: "calendar-error"; requestId: string; code: "invalid" | "forbidden" | "not-subscribed" | "unavailable" };

export function isCalendarSeat(value: unknown): value is CalendarSeat {
  return value === "A" || value === "B";
}

export function isCalendarPeriod(value: unknown): value is CalendarPeriod {
  return value === "am" || value === "pm";
}

function isCalendarPng(value: unknown): value is string {
  if (typeof value !== "string" || value.length > Math.ceil(CALENDAR_MARKER_IMAGE_MAX_BYTES / 3) * 4
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const binary = atob(value);
  if (binary.length > CALENDAR_MARKER_IMAGE_MAX_BYTES || btoa(binary) !== value
    || !binary.startsWith("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")) return false;
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes.length < 45) return false;
  const view = new DataView(bytes.buffer);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 1 || width > CALENDAR_MARKER_IMAGE_SIZE || height < 1 || height > CALENDAR_MARKER_IMAGE_SIZE) return false;
  let hasImageData = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const size = view.getUint32(offset);
    const type = binary.slice(offset + 4, offset + 8);
    offset += size + 12;
    if (offset > bytes.length || type === "acTL") return false;
    if (type === "IDAT" && size > 0) hasImageData = true;
    if (type === "IEND") return hasImageData && size === 0 && offset === bytes.length;
  }
  return false;
}

export function isCalendarStyle(value: unknown): value is CalendarStyle {
  if (typeof value === "string") return CALENDAR_STYLES.some((style) => style === value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const image = value as Partial<CalendarImageStyle>;
  return image.kind === "image" && Object.keys(image).length === 2 && isCalendarPng(image.png);
}

export function isCalendarMonth(value: unknown): value is string {
  return typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const calendarDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: ROOM_CALENDAR_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function calendarToday(now = Date.now()): string {
  const parts = calendarDateFormat.formatToParts(now);
  const year = parts.find((part) => part.type === "year")!.value.padStart(4, "0");
  const month = parts.find((part) => part.type === "month")!.value;
  const day = parts.find((part) => part.type === "day")!.value;
  return `${year}-${month}-${day}`;
}

export function addCalendarDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}
