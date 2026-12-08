import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  addCalendarDays,
  CALENDAR_PERIODS,
  CALENDAR_STYLES,
  calendarToday,
  isCalendarSeat,
  isCalendarStyle,
  ROOM_CALENDAR_HISTORY_DAYS,
  ROOM_CALENDAR_ROOM_ID,
  ROOM_CALENDAR_TIME_ZONE,
  type CalendarClientMessage,
  type CalendarDay,
  type CalendarPeriod,
  type CalendarPresetStyle,
  type CalendarSeat,
  type CalendarServerMessage,
  type CalendarStyle,
} from "../../shared/room-calendar-protocol";
import { CALENDAR_MARKER_IMAGE_ACCEPT, CalendarMarkerImageError, prepareCalendarMarkerImage } from "../lib/calendar-marker-image";
import { cn } from "../lib/utils";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";

export type CalendarTransport = {
  sendCalendar(message: CalendarClientMessage): boolean;
  subscribeCalendar(listener: (message: CalendarServerMessage) => void): () => void;
};

type RoomCalendarProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  calendarReady: boolean;
  locale: "en" | "zh";
  transport: CalendarTransport;
};

type CalendarSnapshot = Extract<CalendarServerMessage, { type: "calendar-month" }>;
type CalendarUpdate = Extract<CalendarServerMessage, { type: "calendar-change" }>;
type CalendarWrite = Extract<CalendarClientMessage, { type: "calendar-set-busy" | "calendar-set-style" }>;
type CalendarStatus = "loading" | "ready" | "saving" | "error";

const REQUEST_TIMEOUT_MS = 8_000;
const PREFERRED_SEAT_KEY = `zestsend_calendar_seat_${ROOM_CALENDAR_ROOM_ID}`;

const copy = {
  en: {
    title: "Calendar",
    previous: "Previous month",
    next: "Next month",
    today: "Today",
    close: "Close calendar",
    weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    marker: "Your marker",
    image: "Image",
    upload: "Upload marker image",
    replaceImage: "Replace image",
    preparingImage: "Preparing image…",
    visibility: "Room participants can see the calendar. Each seat keeps its marks when someone else takes it.",
    mark: "Mark busy",
    remove: "Remove mark",
    periodHint: "AM above PM in each date.",
    periods: {
      am: { label: "Morning", short: "AM", mark: "Mark morning busy", remove: "Remove morning mark" },
      pm: { label: "Afternoon", short: "PM", mark: "Mark afternoon busy", remove: "Remove afternoon mark" },
    },
    empty: "No marks",
    unknown: "Marks unavailable",
    readOnly: "Past date · read only",
    expired: "Older marks have been cleared",
    loading: "Loading calendar…",
    saving: "Saving…",
    reconnecting: "Reconnecting…",
    offline: "Reconnecting · showing the last confirmed view.",
    loadFailed: "Could not load this month.",
    saveUnconfirmed: "The save could not be confirmed. Check the refreshed calendar before trying again.",
    refresh: "Refresh",
    imageErrors: {
      unsupported: "Choose a PNG, JPEG, WebP, or GIF image.",
      "too-large": "This image is too large to use as a marker.",
      invalid: "This image could not be prepared.",
    },
    styles: { blue: "Blue", purple: "Purple", green: "Green", orange: "Orange", star: "Star", diamond: "Diamond", moon: "Moon", flag: "Flag" },
  },
  zh: {
    title: "日历",
    previous: "上个月",
    next: "下个月",
    today: "今天",
    close: "关闭日历",
    weekdays: ["一", "二", "三", "四", "五", "六", "日"],
    marker: "我的标记样式",
    image: "图片",
    upload: "上传标记图片",
    replaceImage: "更换图片",
    preparingImage: "正在处理图片…",
    visibility: "房间内的参与者可查看日历。新参与者接手席位时，也会接手该席位的标记。",
    mark: "标记有事",
    remove: "取消标记",
    periodHint: "每个日期上方为上午，下方为下午。",
    periods: {
      am: { label: "上午", short: "上", mark: "标记上午有事", remove: "取消上午标记" },
      pm: { label: "下午", short: "下", mark: "标记下午有事", remove: "取消下午标记" },
    },
    empty: "无标记",
    unknown: "标记尚未加载",
    readOnly: "过去的日期 · 只读",
    expired: "更早的标记已清理",
    loading: "正在加载日历…",
    saving: "正在保存…",
    reconnecting: "正在重连…",
    offline: "正在重连 · 显示上次已确认的日历。",
    loadFailed: "无法加载本月日历。",
    saveUnconfirmed: "保存结果未确认，请查看刷新后的标记再重试。",
    refresh: "刷新",
    imageErrors: {
      unsupported: "请选择 PNG、JPEG、WebP 或 GIF 图片。",
      "too-large": "这张图片过大，无法用作标记。",
      invalid: "无法处理这张图片。",
    },
    styles: { blue: "蓝色", purple: "紫色", green: "绿色", orange: "橙色", star: "星星", diamond: "菱形", moon: "月亮", flag: "旗帜" },
  },
} as const;

const markerAppearance: Record<CalendarPresetStyle, { glyph: string; className: string }> = {
  blue: { glyph: "●", className: "text-[#38bdf8]" },
  purple: { glyph: "●", className: "text-[#a78bfa]" },
  green: { glyph: "●", className: "text-[#34d399]" },
  orange: { glyph: "●", className: "text-[#fb923c]" },
  star: { glyph: "★", className: "text-[#eab308]" },
  diamond: { glyph: "◆", className: "text-[#22c7b5]" },
  moon: { glyph: "☾", className: "text-[#818cf8]" },
  flag: { glyph: "⚑", className: "text-[#fb7185]" },
};

const control = "inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current disabled:cursor-default disabled:opacity-45";
const neutralControl = `${control} border-[var(--zest-dock-border)] bg-[var(--zest-btn-inactive)] enabled:hover:bg-[var(--zest-chip-info-bg)]`;

function Marker({ style }: { style: CalendarStyle }) {
  if (typeof style !== "string") return <img
    alt=""
    aria-hidden="true"
    className="size-3 shrink-0 rounded-[2px] object-contain"
    data-calendar-marker="image"
    draggable={false}
    src={`data:image/png;base64,${style.png}`}
  />;
  const appearance = markerAppearance[style];
  return <span aria-hidden="true" className={cn("inline-block leading-none", appearance.className)} data-calendar-marker={style}>{appearance.glyph}</span>;
}

function periodSeats(day: CalendarDay | undefined, period: CalendarPeriod): readonly CalendarSeat[] {
  return day?.periods?.[period] ?? day?.seats ?? [];
}

function preferredSeat(): CalendarSeat | undefined {
  try {
    const value = window.localStorage.getItem(PREFERRED_SEAT_KEY);
    return isCalendarSeat(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function rememberSeat(seat: CalendarSeat): void {
  try {
    window.localStorage.setItem(PREFERRED_SEAT_KEY, seat);
  } catch {
    // This preference is optional when storage is unavailable.
  }
}

function shiftMonth(month: string, offset: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

function defaultDateForMonth(month: string, today: string, oldestDate: string): string {
  if (month === today.slice(0, 7)) return today;
  return month === oldestDate.slice(0, 7) ? oldestDate : `${month}-01`;
}

function applyCalendarUpdate(snapshot: CalendarSnapshot, update: CalendarUpdate): CalendarSnapshot {
  const day = update.day;
  const changedDays = day?.date.slice(0, 7) === snapshot.month
    ? snapshot.days.filter((entry) => entry.date !== day.date).concat(day.seats.length ? [day] : [])
    : snapshot.days;
  return { ...snapshot, today: update.today, days: changedDays, styles: update.styles ?? snapshot.styles };
}

export function RoomCalendar({ open, onOpenChange, calendarReady, locale, transport }: RoomCalendarProps) {
  const titleId = useId();
  const labels = copy[locale];
  const [month, setMonth] = useState(() => calendarToday().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(calendarToday);
  const [snapshot, setSnapshot] = useState<CalendarSnapshot | null>(null);
  const [status, setStatus] = useState<CalendarStatus>("loading");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false);
  const [preparingImage, setPreparingImage] = useState(false);
  const [imageError, setImageError] = useState<CalendarMarkerImageError["code"] | null>(null);
  const sequence = useRef(0);
  const pending = useRef<{ requestId: string; kind: "read" | "write"; timer: number } | null>(null);
  const imagePreparation = useRef<AbortController | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  const nextRequestId = useCallback(() => `${Date.now().toString(36)}-${++sequence.current}`, []);
  const cancelPending = useCallback(() => {
    if (!pending.current) return;
    window.clearTimeout(pending.current.timer);
    pending.current = null;
  }, []);
  const refresh = useCallback(() => {
    setStatus("loading");
    setRefreshVersion((version) => version + 1);
  }, []);
  const confirmSaveByReading = useCallback(() => {
    setSaveUnconfirmed(true);
    refresh();
  }, [refresh]);

  const request = useCallback((message: CalendarClientMessage, kind: "read" | "write") => {
    cancelPending();
    const onFailure = kind === "read" ? () => setStatus("error") : confirmSaveByReading;
    const timer = window.setTimeout(() => {
      cancelPending();
      onFailure();
    }, REQUEST_TIMEOUT_MS);
    pending.current = { requestId: message.requestId, kind, timer };
    if (transport.sendCalendar(message)) return;
    cancelPending();
    onFailure();
  }, [cancelPending, confirmSaveByReading, transport]);

  useEffect(() => {
    if (!open || !calendarReady) return;
    const unsubscribeListener = transport.subscribeCalendar((message) => {
      if (message.type === "calendar-presence") return;
      if (message.type === "calendar-change") {
        setSnapshot((current) => current ? applyCalendarUpdate(current, message) : null);
        return;
      }

      const active = pending.current;
      if (!active || active.requestId !== message.requestId) return;
      if (message.type === "calendar-month" && active.kind === "read") {
        cancelPending();
        rememberSeat(message.seat);
        setSnapshot(message);
        setStatus("ready");
      } else if (message.type === "calendar-ack" && active.kind === "write") {
        cancelPending();
        setStatus("ready");
      } else if (message.type === "calendar-error") {
        cancelPending();
        if (active.kind === "write") confirmSaveByReading();
        else setStatus("error");
      }
    });

    return () => {
      unsubscribeListener();
      transport.sendCalendar({ type: "calendar-unsubscribe", requestId: nextRequestId() });
    };
  }, [calendarReady, cancelPending, confirmSaveByReading, nextRequestId, open, transport]);

  useEffect(() => {
    setStatus("loading");
    if (open && calendarReady) {
      request({ type: "calendar-subscribe", requestId: nextRequestId(), month, preferredSeat: preferredSeat() }, "read");
    }
    return cancelPending;
  }, [calendarReady, cancelPending, month, nextRequestId, open, refreshVersion, request]);

  useEffect(() => {
    if (!open || !calendarReady) return;
    const onVisible = () => {
      if (document.visibilityState === "visible" && !pending.current && !imagePreparation.current) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [calendarReady, open, refresh]);

  useEffect(() => () => imagePreparation.current?.abort(), [calendarReady, open, transport]);

  const today = snapshot?.today ?? calendarToday();
  const oldestDate = addCalendarDays(today, -ROOM_CALENDAR_HISTORY_DAYS);
  const visibleMonth = !calendarReady && snapshot ? snapshot.month : month;
  const visibleDate = selectedDate.slice(0, 7) === visibleMonth ? selectedDate : defaultDateForMonth(visibleMonth, today, oldestDate);
  const monthSnapshot = snapshot?.month === visibleMonth ? snapshot : null;
  const confirmed = open && calendarReady && status === "ready" && monthSnapshot !== null;
  const marks = new Map(monthSnapshot?.days.filter(({ date }) => date >= oldestDate).map((day) => [day.date, day]));
  const selectedDay = marks.get(visibleDate);
  const ownStyle = monthSnapshot?.styles[monthSnapshot.seat];
  const monthStart = new Date(`${visibleMonth}-01T00:00:00Z`);
  const monthEnd = new Date(monthStart);
  monthEnd.setUTCMonth(monthStart.getUTCMonth() + 1, 0);
  const leadingDays = (monthStart.getUTCDay() + 6) % 7;
  const calendarLocale = locale === "zh" ? "zh-CN" : "en-US";
  const monthLabel = new Intl.DateTimeFormat(calendarLocale, { year: "numeric", month: "long", timeZone: "UTC" }).format(monthStart);
  const dayFormatter = new Intl.DateTimeFormat(calendarLocale, { dateStyle: "full", timeZone: "UTC" });
  const dateLabel = (date: string) => dayFormatter.format(new Date(`${date}T00:00:00Z`));

  const changeOpen = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      cancelPending();
      imagePreparation.current?.abort();
      const date = calendarToday();
      setMonth(date.slice(0, 7));
      setSelectedDate(date);
      setSaveUnconfirmed(false);
      setImageError(null);
      setStatus("loading");
    }
    onOpenChange(nextOpen);
  }, [cancelPending, onOpenChange]);

  const showMonth = (nextMonth: string) => {
    setSelectedDate(defaultDateForMonth(nextMonth, today, oldestDate));
    if (nextMonth === month) return;
    setStatus("loading");
    setMonth(nextMonth);
  };

  const save = (message: CalendarWrite) => {
    if (!confirmed || pending.current) return;
    setSaveUnconfirmed(false);
    setStatus("saving");
    request(message, "write");
  };

  const uploadMarker = async (file: File) => {
    if (!confirmed || pending.current || imagePreparation.current) return;
    const preparation = new AbortController();
    imagePreparation.current = preparation;
    setPreparingImage(true);
    setImageError(null);
    try {
      const png = await prepareCalendarMarkerImage(file, preparation.signal);
      if (!preparation.signal.aborted) save({ type: "calendar-set-style", requestId: nextRequestId(), style: { kind: "image", png } });
    } catch (error) {
      if (!preparation.signal.aborted) setImageError(error instanceof CalendarMarkerImageError ? error.code : "invalid");
    } finally {
      imagePreparation.current = null;
      setPreparingImage(false);
    }
  };

  const statusText = !calendarReady
    ? (snapshot ? labels.offline : labels.reconnecting)
    : status === "error" ? labels.loadFailed : status === "saving" ? labels.saving : preparingImage ? labels.preparingImage : status === "loading" ? labels.loading : null;

  const navDisabled = !calendarReady || status === "saving" || preparingImage;
  const editDisabled = !confirmed || preparingImage;

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogContent aria-labelledby={titleId} aria-modal="true" className="max-w-lg text-[var(--zest-ink-strong)]" data-calendar-ready={confirmed}>
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <header className="flex items-start justify-between gap-4 border-b border-[var(--zest-dock-border)] pb-3">
          <div>
            <DialogTitle className="!text-xl !text-[var(--zest-ink-strong)]" id={titleId}>{labels.title}</DialogTitle>
            <p className="mt-0.5 text-xs opacity-70">{ROOM_CALENDAR_TIME_ZONE}</p>
          </div>
          <DialogClose aria-label={labels.close} data-dialog-autofocus />
        </header>

        <div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold sm:text-lg" data-calendar-month={visibleMonth}>{monthLabel}</h3>
            <div className="flex shrink-0 items-center gap-1.5">
              <button aria-label={labels.previous} className={neutralControl} disabled={navDisabled || month <= oldestDate.slice(0, 7)} onClick={() => showMonth(shiftMonth(month, -1))} type="button">
                <RiArrowLeftSLine aria-hidden="true" className="size-4" />
              </button>
              <button className={neutralControl} disabled={navDisabled} onClick={() => showMonth(today.slice(0, 7))} type="button">{labels.today}</button>
              <button aria-label={labels.next} className={neutralControl} disabled={navDisabled || month === "9999-12"} onClick={() => showMonth(shiftMonth(month, 1))} type="button">
                <RiArrowRightSLine aria-hidden="true" className="size-4" />
              </button>
            </div>
          </div>

          <p className="mt-2.5 text-xs opacity-65">{labels.periodHint}</p>
          <div className="mt-3 grid grid-cols-7 gap-1">
            {labels.weekdays.map((day) => <div className="py-1 text-center text-xs opacity-65" key={day}>{day}</div>)}
            {Array.from({ length: leadingDays }, (_, index) => <span aria-hidden="true" key={`empty-${index}`} />)}
            {Array.from({ length: monthEnd.getUTCDate() }, (_, index) => {
              const date = `${visibleMonth}-${String(index + 1).padStart(2, "0")}`;
              const day = marks.get(date);
              const rows = CALENDAR_PERIODS.map((period) => ({
                period,
                styles: monthSnapshot ? periodSeats(day, period).map((seat) => ({ seat, style: monthSnapshot.styles[seat] })) : [],
              }));
              const description = monthSnapshot ? rows.map(({ period, styles }) => {
                const names = styles.map(({ style }) => typeof style === "string" ? labels.styles[style] : labels.image);
                return `${labels.periods[period].label} · ${names.length ? names.join(", ") : labels.empty}`;
              }).join(" · ") : labels.unknown;
              return <button
                aria-current={date === today ? "date" : undefined}
                aria-label={`${dateLabel(date)} · ${description}`}
                aria-pressed={date === visibleDate}
                className={cn(
                  "flex min-h-14 min-w-0 flex-col items-center justify-center rounded-lg border border-[var(--zest-dock-border)] bg-[var(--zest-btn-inactive)] px-0.5 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current enabled:hover:bg-[var(--zest-chip-info-bg)]",
                  date === today && "font-bold text-[var(--zest-chip-info-fg)]",
                  date === visibleDate && "border-[var(--zest-chip-info-fg)] bg-[var(--zest-chip-info-bg)]",
                  date < oldestDate && "opacity-40",
                )}
                data-calendar-day={date}
                disabled={date < oldestDate}
                key={date}
                onClick={() => setSelectedDate(date)}
                type="button"
              >
                <span className="leading-4">{index + 1}</span>
                <span aria-hidden="true" className="mt-0.5 flex w-full flex-col text-[0.65rem]">
                  {rows.map(({ period, styles }) => <span
                    className={cn("flex h-3.5 min-w-0 items-center justify-center gap-0.5", period === "pm" && "border-t border-[var(--zest-dock-border)]")}
                    data-calendar-period={period}
                    key={period}
                  >
                    <span className="hidden text-[0.55rem] opacity-55 sm:inline">{labels.periods[period].short}</span>
                    {styles.map(({ seat, style }) => <Marker key={seat} style={style} />)}
                  </span>)}
                </span>
              </button>;
            })}
          </div>
        </div>

        <div className="grid gap-2 border-t border-[var(--zest-dock-border)] pt-3 text-sm">
          <div>
            <p className="font-medium">{dateLabel(visibleDate)}</p>
            {visibleDate < today && <p className="text-xs opacity-70">{visibleDate < oldestDate ? labels.expired : labels.readOnly}</p>}
          </div>
          {visibleDate >= today && <div className="grid grid-cols-2 gap-2">
            {CALENDAR_PERIODS.map((period) => {
              const ownMark = !!monthSnapshot && periodSeats(selectedDay, period).includes(monthSnapshot.seat);
              const periodCopy = labels.periods[period];
              return <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 rounded-lg border border-[var(--zest-dock-border)] p-2" key={period}>
                <span className="text-xs font-semibold">{periodCopy.label}</span>
                <button
                  aria-label={ownMark ? periodCopy.remove : periodCopy.mark}
                  className={`${control} border-[var(--zest-chip-info-fg)] bg-[var(--zest-chip-info-bg)] text-[var(--zest-chip-info-fg)] enabled:hover:bg-[var(--zest-btn-inactive)]`}
                  data-calendar-toggle={period}
                  disabled={editDisabled}
                  onClick={() => save({ type: "calendar-set-busy", requestId: nextRequestId(), date: visibleDate, period, busy: !ownMark })}
                  type="button"
                >{ownMark ? labels.remove : labels.mark}</button>
              </div>;
            })}
          </div>}
        </div>

        {ownStyle && <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            {labels.marker}
            <Marker style={ownStyle} />
            <select
              aria-label={labels.marker}
              className={`${neutralControl} min-w-20 text-[var(--zest-ink-strong)]`}
              disabled={editDisabled}
              onChange={(event) => {
                const style = event.currentTarget.value;
                if (!isCalendarStyle(style)) return;
                setImageError(null);
                save({ type: "calendar-set-style", requestId: nextRequestId(), style });
              }}
              value={typeof ownStyle === "string" ? ownStyle : "image"}
            >
              {CALENDAR_STYLES.map((style) => <option key={style} value={style}>{labels.styles[style]}</option>)}
              {typeof ownStyle !== "string" && <option disabled value="image">{labels.image}</option>}
            </select>
          </label>
          <button aria-label={labels.upload} className={neutralControl} disabled={editDisabled} onClick={() => imageInput.current?.click()} type="button">
            {typeof ownStyle === "string" ? labels.upload : labels.replaceImage}
          </button>
          <input
            accept={CALENDAR_MARKER_IMAGE_ACCEPT}
            aria-label={labels.upload}
            className="hidden"
            data-calendar-marker-file
            disabled={editDisabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void uploadMarker(file);
            }}
            ref={imageInput}
            type="file"
          />
        </div>}

        {imageError && <p className="text-xs text-[var(--zest-chip-warn-fg)]" role="alert">{labels.imageErrors[imageError]}</p>}

        <p className="text-xs leading-relaxed opacity-70">{labels.visibility}</p>

        {(statusText || saveUnconfirmed) && <div className="flex items-center justify-between gap-2 text-xs">
          <p aria-live="polite" className={cn(status === "error" || saveUnconfirmed ? "text-[var(--zest-chip-warn-fg)]" : "opacity-70")} role="status">
            {statusText}{statusText && saveUnconfirmed ? " " : ""}{saveUnconfirmed ? labels.saveUnconfirmed : ""}
          </p>
          {calendarReady && status === "error" && <button className={neutralControl} onClick={refresh} type="button">{labels.refresh}</button>}
        </div>}
      </div>
    </DialogContent>
  </Dialog>;
}
