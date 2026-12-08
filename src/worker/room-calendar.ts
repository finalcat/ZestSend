import {
  addCalendarDays,
  CALENDAR_PERIODS,
  calendarToday,
  DEFAULT_CALENDAR_STYLES,
  ROOM_CALENDAR_HISTORY_DAYS,
  type CalendarDay,
  type CalendarPeriod,
  type CalendarSeat,
  type CalendarStyles,
} from "../shared/room-calendar-protocol";

const CALENDAR_CONFIGURATION_KEY = "room-calendar:v1:meta";
const CALENDAR_DAY_PREFIX = "room-calendar:v1:day:";
const CLEANUP_BATCH_SIZE = 64;
const SEATS = ["A", "B"] as const satisfies readonly CalendarSeat[];

type CalendarFlags = Record<CalendarSeat, boolean>;
type CalendarDayFlags = Record<CalendarPeriod, CalendarFlags>;
type StoredCalendarFlags = CalendarDayFlags | CalendarFlags;
type CalendarConfiguration = { styles: CalendarStyles; nextCleanupAt: number | null };
type CalendarStorage = DurableObjectStorage | DurableObjectTransaction;

function dayKey(date: string): string {
  return `${CALENDAR_DAY_PREFIX}${date}`;
}

function dayFlags(stored: StoredCalendarFlags = { A: false, B: false }): CalendarDayFlags {
  return "am" in stored ? stored : { am: stored, pm: stored };
}

function calendarDay(date: string, flags: CalendarDayFlags): CalendarDay {
  return {
    date,
    seats: SEATS.filter((seat) => flags.am[seat] || flags.pm[seat]),
    periods: {
      am: SEATS.filter((seat) => flags.am[seat]),
      pm: SEATS.filter((seat) => flags.pm[seat]),
    },
  };
}

function nextCalendarMidnight(today: string): number {
  // Midnight in Asia/Shanghai at UTC+08:00.
  return Date.parse(`${today}T16:00:00.000Z`);
}

export async function readCalendarConfiguration(storage: CalendarStorage): Promise<CalendarConfiguration> {
  return await storage.get<CalendarConfiguration>(CALENDAR_CONFIGURATION_KEY)
    ?? { styles: DEFAULT_CALENDAR_STYLES, nextCleanupAt: null };
}

export function saveCalendarConfiguration(storage: CalendarStorage, configuration: CalendarConfiguration): Promise<void> {
  return storage.put(CALENDAR_CONFIGURATION_KEY, configuration);
}

export async function hasUpcomingCalendarMarks(storage: CalendarStorage, today: string): Promise<boolean> {
  const entries = await storage.list({ prefix: CALENDAR_DAY_PREFIX, start: dayKey(today), limit: 1 });
  return entries.size > 0;
}

export async function readCalendarMonth(storage: CalendarStorage, month: string, today: string): Promise<CalendarDay[]> {
  const oldest = addCalendarDays(today, -ROOM_CALENDAR_HISTORY_DAYS);
  if (month < oldest.slice(0, 7)) return [];
  const firstOfMonth = `${month}-01`;
  const entries = await storage.list<StoredCalendarFlags>({
    start: dayKey(firstOfMonth < oldest ? oldest : firstOfMonth),
    end: dayKey(`${month}-32`),
    limit: 31,
  });
  return Array.from(entries, ([key, flags]) => calendarDay(key.slice(CALENDAR_DAY_PREFIX.length), dayFlags(flags)));
}

// The caller schedules any deadline change in the same storage transaction.
export async function writeCalendarDay(
  storage: DurableObjectTransaction,
  seat: CalendarSeat,
  date: string,
  busy: boolean,
  today: string,
  period?: CalendarPeriod,
): Promise<{ day: CalendarDay; nextCleanupAt?: number | null } | null> {
  const key = dayKey(date);
  const flags = dayFlags(await storage.get<StoredCalendarFlags>(key));
  const periods = period ? [period] : CALENDAR_PERIODS;
  if (periods.every((candidate) => flags[candidate][seat] === busy)) return null;

  const updated = { ...flags };
  for (const candidate of periods) updated[candidate] = { ...flags[candidate], [seat]: busy };
  const day = calendarDay(date, updated);
  const result = { day };
  if (day.seats.length) {
    await storage.put(key, updated);
  } else {
    await storage.delete(key);
  }

  const configuration = await readCalendarConfiguration(storage);
  if (configuration.nextCleanupAt === null && day.seats.length) {
    const nextCleanupAt = nextCalendarMidnight(today);
    await saveCalendarConfiguration(storage, { ...configuration, nextCleanupAt });
    return { ...result, nextCleanupAt };
  }
  if (configuration.nextCleanupAt !== null && !day.seats.length) {
    const remaining = await storage.list({ prefix: CALENDAR_DAY_PREFIX, limit: 1 });
    if (!remaining.size) {
      await saveCalendarConfiguration(storage, { ...configuration, nextCleanupAt: null });
      return { ...result, nextCleanupAt: null };
    }
  }
  return result;
}

export async function cleanupCalendarDays(
  storage: DurableObjectTransaction,
  now: number,
): Promise<{ nextCleanupAt: number | null; today?: string }> {
  const configuration = await readCalendarConfiguration(storage);
  if (configuration.nextCleanupAt === null || configuration.nextCleanupAt > now) {
    return { nextCleanupAt: configuration.nextCleanupAt };
  }

  const today = calendarToday(now);
  const cutoff = dayKey(addCalendarDays(today, -ROOM_CALENDAR_HISTORY_DAYS));
  const expired = await storage.list({ start: CALENDAR_DAY_PREFIX, end: cutoff, limit: CLEANUP_BATCH_SIZE });
  if (expired.size) await storage.delete([...expired.keys()]);

  const remaining = await storage.list({ prefix: CALENDAR_DAY_PREFIX, limit: 1 });
  const first = remaining.keys().next().value;
  const nextCleanupAt = first === undefined ? null : first < cutoff ? now + 1_000 : nextCalendarMidnight(today);
  await saveCalendarConfiguration(storage, { ...configuration, nextCleanupAt });
  return { nextCleanupAt, today };
}
