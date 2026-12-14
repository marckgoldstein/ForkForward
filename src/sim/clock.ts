import { CLOCK, MIN } from './config';

/**
 * How much simulation time passes while the player is away for `awayMs` real ms.
 * Full speed for the first 24 h, then 25% speed.
 */
export function offlineSimMs(awayMs: number): number {
  if (awayMs <= 0) return 0;
  const full = Math.min(awayMs, CLOCK.offlineFullSpeedMs);
  const slow = Math.max(0, awayMs - CLOCK.offlineFullSpeedMs) * CLOCK.offlineSlowRate;
  return full + slow;
}

/** Game date derived from simulation time: 1 real minute = 1 game week. */
export function gameDate(simMs: number): { year: number; week: number } {
  const days = (simMs / MIN) * CLOCK.gameDaysPerRealMinute;
  // Galaxy history can predate the start, so days may be negative.
  const year = CLOCK.startYear + Math.floor(days / 365);
  const week = Math.min(52, Math.floor((((days % 365) + 365) % 365) / 7) + 1);
  return { year, week };
}

export function formatGameDate(simMs: number): string {
  const { year, week } = gameDate(simMs);
  return `Week ${week}, ${year}`;
}

/** "as of Week 12, 2203 (31 years old)" for a picture that was true at `asOf`. */
export function formatAge(asOf: number, now: number): string {
  const years = (now - asOf) / ((365 / CLOCK.gameDaysPerRealMinute) * MIN);
  const age = years < 1 ? 'less than a year old' : `${Math.round(years)} year${Math.round(years) === 1 ? '' : 's'} old`;
  return `as of ${formatGameDate(asOf)} (${age})`;
}

export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / MIN));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
