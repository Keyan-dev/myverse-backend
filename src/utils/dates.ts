export type RecurrenceCadence = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    throw new Error(`Expected YYYY-MM-DD date string, received "${dateStr}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${dateStr}"`);
  }
  return { year, month, day };
}

function formatDateParts(year: number, month: number, day: number): string {
  return `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Returns the local calendar date (YYYY-MM-DD) for a UTC instant in an IANA timezone.
 */
export function getLocalDateString(instant: Date, timeZone = 'Asia/Kolkata'): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error(`Failed to format date in timezone "${timeZone}"`);
  }
  return `${year}-${month}-${day}`;
}

function getTimeZoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);

  const num = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    num('year'),
    num('month') - 1,
    num('day'),
    num('hour'),
    num('minute'),
    num('second')
  );
  // Strip milliseconds for clean offset subtraction
  const instantSec = Math.floor(instant.getTime() / 1000) * 1000;
  return asUtc - instantSec;
}

/**
 * Converts local midnight (YYYY-MM-DD 00:00:00) in an IANA timezone to a UTC Date.
 */
export function localMidnightToUtc(dateStr: string, timeZone = 'Asia/Kolkata'): Date {
  const { year, month, day } = parseDateParts(dateStr);
  const naiveUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const initialOffset = getTimeZoneOffsetMs(new Date(naiveUtcMs), timeZone);
  const firstPass = new Date(naiveUtcMs - initialOffset);
  // Second pass handles DST transitions cleanly
  const refinedOffset = getTimeZoneOffsetMs(firstPass, timeZone);
  return new Date(naiveUtcMs - refinedOffset);
}

/**
 * Returns [startUtc, endUtcExclusive) covering one full calendar day in the owner's timezone.
 */
export function getLocalDayUtcRange(
  dateStr: string,
  timeZone = 'Asia/Kolkata'
): { startUtc: Date; endUtcExclusive: Date } {
  const nextDateStr = addDaysToDateString(dateStr, 1);
  return {
    startUtc: localMidnightToUtc(dateStr, timeZone),
    endUtcExclusive: localMidnightToUtc(nextDateStr, timeZone),
  };
}

export function getLocalMonthUtcRange(
  yearMonth: string,
  timeZone = 'Asia/Kolkata'
): { periodStart: string; periodEnd: string; startUtc: Date; endUtcExclusive: Date } {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!match) {
    throw new Error(`Expected YYYY-MM string, received "${yearMonth}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month "${yearMonth}"`);
  }
  const lastDay = daysInMonth(year, month);
  const periodStart = formatDateParts(year, month, 1);
  const periodEnd = formatDateParts(year, month, lastDay);
  const nextMonthYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextMonthStart = formatDateParts(nextMonthYear, nextMonth, 1);

  return {
    periodStart,
    periodEnd,
    startUtc: localMidnightToUtc(periodStart, timeZone),
    endUtcExclusive: localMidnightToUtc(nextMonthStart, timeZone),
  };
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const { year, month, day } = parseDateParts(dateStr);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return formatDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Computes the next YYYY-MM-DD occurrence deterministically, clamping month-end and Feb 29 safely.
 */
export function computeNextDueDate(
  currentDateStr: string,
  cadence: RecurrenceCadence,
  preferredDayOfMonth?: number
): string {
  const { year, month, day } = parseDateParts(currentDateStr);
  const anchorDay = preferredDayOfMonth ?? day;

  switch (cadence) {
    case 'DAILY':
      return addDaysToDateString(currentDateStr, 1);
    case 'WEEKLY':
      return addDaysToDateString(currentDateStr, 7);
    case 'MONTHLY': {
      const nextYear = month === 12 ? year + 1 : year;
      const nextMonth = month === 12 ? 1 : month + 1;
      const clampedDay = Math.min(anchorDay, daysInMonth(nextYear, nextMonth));
      return formatDateParts(nextYear, nextMonth, clampedDay);
    }
    case 'YEARLY': {
      const nextYear = year + 1;
      const clampedDay = Math.min(anchorDay, daysInMonth(nextYear, month));
      return formatDateParts(nextYear, month, clampedDay);
    }
  }
}

/** Converts YYYY-MM-DD to a UTC-midnight Date suitable for Prisma `@db.Date` columns. */
export function dateStringToPrismaDate(dateStr: string): Date {
  const { year, month, day } = parseDateParts(dateStr);
  return new Date(Date.UTC(year, month - 1, day));
}

/** Converts a Prisma `@db.Date` UTC Date back to YYYY-MM-DD. */
export function prismaDateToDateString(date: Date): string {
  return formatDateParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}
