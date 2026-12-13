import { describe, expect, it } from 'vitest';
import { HOUR, MIN } from '../sim/config';
import { apply } from '../sim/commands';
import { advance } from '../sim/sim';
import { newGame } from '../sim/state';
import { narrate } from './narrator';

describe('narrator', () => {
  it('opens with entry 1 and fires entry 2 a minute later, once each', () => {
    const s = newGame(1, 0);
    narrate(s, []);
    expect(s.log.map((l) => l.entryId)).toEqual([1]);
    advance(s, 2 * MIN);
    narrate(s, []);
    narrate(s, []);
    expect(s.log.map((l) => l.entryId)).toEqual([1, 2]);
  });

  it('fires the first-operation and first-mining entries from events and state', () => {
    const s = newGame(1, 0);
    apply(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'operation' });
    narrate(s, advance(s, 10 * MIN));
    apply(s, { type: 'assignDrone', droneId: 'd1', operationId: s.operations[0]!.id });
    narrate(s, advance(s, 20 * MIN));
    const ids = s.log.map((l) => l.entryId);
    expect(ids).toContain(4);
    expect(ids).toContain(5);
  });

  it('repeats a repeatable entry only after the 12-hour gap and fills in placeholders', () => {
    const s = newGame(1, 0);
    s.clock.simTimeMs = 40 * MIN;
    narrate(s, []); // starts the idle timer for d1
    s.clock.simTimeMs = 80 * MIN;
    narrate(s, []);
    s.clock.simTimeMs = 2 * HOUR;
    narrate(s, []);
    expect(s.log.filter((l) => l.entryId === 13)).toHaveLength(1);
    expect(s.log.find((l) => l.entryId === 13)!.text).toContain('Drone 1 is idle');
    s.clock.simTimeMs = 14 * HOUR;
    narrate(s, []);
    expect(s.log.filter((l) => l.entryId === 13)).toHaveLength(2);
  });

  it('greets a long absence', () => {
    const s = newGame(1, 0);
    narrate(s, [], { awayMs: 9 * HOUR });
    expect(s.log.some((l) => l.entryId === 11)).toBe(true);
  });
});
