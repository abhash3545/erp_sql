/** Pure rules for turning a month of attendance marks into days to pay. */
export type Mark = 'P' | 'A' | 'HD' | 'L' | 'LWP';
export type Summary = { present: number; absent: number; halfDay: number; paidLeave: number; unpaidLeave: number; weeklyOff: number; holidays: number; unmarked: number; marked: number; payable: number };

const pad = (n: number) => String(n).padStart(2, '0');
export const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
export const dayOfWeek = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/**
 * Weekly offs and holidays are paid. Absence, unpaid leave and half days are deducted.
 * `fromDay` is the first day of employment in this month (1 for everyone who joined earlier).
 * Days without a mark count as `unmarked`; they are not deducted here, the caller decides what to do with them.
 */
export function summarise(month: string, marks: Map<string, Mark>, weeklyOff: number, holidays: Set<string>, fromDay = 1, toDay = daysInMonth(month)): Summary {
  const dim = daysInMonth(month);
  const s: Summary = { present: 0, absent: 0, halfDay: 0, paidLeave: 0, unpaidLeave: 0, weeklyOff: 0, holidays: 0, unmarked: 0, marked: 0, payable: 0 };
  for (let d = Math.max(1, fromDay); d <= Math.min(dim, toDay); d++) {
    const iso = `${month}-${pad(d)}`;
    const m = marks.get(iso);
    if (m) {
      s.marked++;
      if (m === 'P') s.present++; else if (m === 'A') s.absent++; else if (m === 'HD') s.halfDay++; else if (m === 'L') s.paidLeave++; else s.unpaidLeave++;
    } else if (dayOfWeek(iso) === weeklyOff) s.weeklyOff++;
    else if (holidays.has(iso)) s.holidays++;
    else s.unmarked++;
  }
  const employed = Math.min(dim, toDay) - Math.max(1, fromDay) + 1;
  s.payable = Math.max(0, employed - s.absent - s.unpaidLeave - 0.5 * s.halfDay);
  // Whole days in the month before joining are not paid.
  s.payable = Math.max(0, s.payable);
  return s;
}

/** Working days (not weekly off, not holiday) in a date range, as ISO strings. */
export function workingDays(from: string, to: string, weeklyOff: number, holidays: Set<string>): string[] {
  const out: string[] = [];
  for (let t = new Date(`${from}T00:00:00Z`).getTime(); t <= new Date(`${to}T00:00:00Z`).getTime(); t += 86_400_000) {
    const iso = new Date(t).toISOString().slice(0, 10);
    if (dayOfWeek(iso) !== weeklyOff && !holidays.has(iso)) out.push(iso);
  }
  return out;
}
