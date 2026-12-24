export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86_400;

/** "60 seconds", "6 hours", "3 days": the largest unit that divides the time. */
export function durationText(seconds: number): string {
  if (seconds === 0) return 'no time';
  for (const [size, unit] of [
    [DAY, 'day'],
    [HOUR, 'hour'],
    [MINUTE, 'minute'],
  ] as const) {
    if (seconds >= size && seconds % size === 0) {
      return `${seconds / size} ${unit}${seconds === size ? '' : 's'}`;
    }
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

export const toSeconds = (at: Date | string): number => Math.floor(new Date(at).getTime() / 1000);
export const fromSeconds = (seconds: number): string => new Date(seconds * 1000).toISOString();
/** The last second of a calendar day in UTC: an invoice due on a date can be paid all that day. */
export const endOfDay = (date: string): number => Math.floor(Date.parse(`${date}T23:59:59Z`) / 1000);
export const dateOf = (at: Date | string | number): string =>
  new Date(typeof at === 'number' ? at * 1000 : at).toISOString().slice(0, 10);
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY * 1000).toISOString().slice(0, 10);
