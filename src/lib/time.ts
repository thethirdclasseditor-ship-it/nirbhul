import { BRAND } from '@config/brand';

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'] as const;

const BN_WEEKDAYS_SHORT = ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহ', 'শুক্র', 'শনি'] as const;

export function toBanglaDigits(value: number | string): string {
  return String(value).replace(/\d/g, (digit) => {
    const idx = Number(digit);
    return BN_DIGITS[idx] ?? digit;
  });
}

/**
 * Returns YYYY-MM-DD strictly in Asia/Dhaka (UTC+6), regardless of client OS timezone.
 */
export function getBdDateString(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: BRAND.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Returns remaining whole days until a target YYYY-MM-DD date in Bangladesh time.
 */
export function getDaysUntilExam(targetIsoDate: string): number {
  const todayIso = getBdDateString();
  const todayUtc = Date.parse(`${todayIso}T00:00:00Z`);
  const targetUtc = Date.parse(`${targetIsoDate}T00:00:00Z`);
  if (Number.isNaN(todayUtc) || Number.isNaN(targetUtc)) return 0;
  return Math.max(0, Math.ceil((targetUtc - todayUtc) / 86_400_000));
}

export interface StreakDaySlot {
  iso: string;
  shortLabel: string;
  isToday: boolean;
}

/**
 * Builds the last 7 Bangladesh-timezone dates ending today for the real streak bar.
 */
export function getLast7BdDays(): StreakDaySlot[] {
  const todayIso = getBdDateString();
  const anchorMs = Date.parse(`${todayIso}T12:00:00Z`);
  const slots: StreakDaySlot[] = [];

  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(anchorMs - offset * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    const weekday = BN_WEEKDAYS_SHORT[d.getUTCDay()] ?? 'দিন';
    slots.push({
      iso,
      shortLabel: weekday.slice(0, 2),
      isToday: offset === 0,
    });
  }

  return slots;
}
