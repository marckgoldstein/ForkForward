import { describe, expect, it } from 'vitest';
import { HOUR, MIN } from './config';
import { formatDuration, formatGameDate, gameDate, offlineSimMs } from './clock';

describe('offlineSimMs', () => {
  it('runs at full speed for the first 24 hours', () => {
    expect(offlineSimMs(10 * HOUR)).toBe(10 * HOUR);
    expect(offlineSimMs(24 * HOUR)).toBe(24 * HOUR);
  });
  it('runs at 25% after 24 hours', () => {
    expect(offlineSimMs(28 * HOUR)).toBe(25 * HOUR);
  });
  it('ignores negative time', () => {
    expect(offlineSimMs(-5)).toBe(0);
  });
});

describe('game date', () => {
  it('maps 1 real minute to 1 game week', () => {
    expect(gameDate(0)).toEqual({ year: 2189, week: 1 });
    expect(gameDate(1 * MIN)).toEqual({ year: 2189, week: 2 });
    expect(formatGameDate(0)).toBe('Week 1, 2189');
  });
  it('rolls over the year after about 52 minutes', () => {
    expect(gameDate(53 * MIN).year).toBe(2190);
  });
});

describe('formatDuration', () => {
  it('formats hours and minutes', () => {
    expect(formatDuration(90 * MIN)).toBe('1h 30m');
    expect(formatDuration(12 * MIN)).toBe('12m');
  });
});
