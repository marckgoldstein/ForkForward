import { describe, expect, it } from 'vitest';
import { apply } from '../sim/commands';
import { advance } from '../sim/sim';
import { newGame } from '../sim/state';
import { needsYou } from './view-model';

describe('needsYou', () => {
  it('flags an idle drone and an idle fabricator on a new game', () => {
    const texts = needsYou(newGame(1, 0)).map((n) => n.text);
    expect(texts).toContain('1 drone(s) idle');
    expect(texts).toContain('Fabricator is idle');
  });

  it('warns that leaving will stop an operation with no reactor, then flags it once unpowered', () => {
    const s = newGame(1, 0);
    apply(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'operation' });
    advance(s, 10 * 60_000);
    apply(s, { type: 'assignDrone', droneId: 'd1', operationId: s.operations[0]!.id });
    advance(s, 20 * 60_000);
    expect(needsYou(s).some((n) => n.text.includes('will stop if you leave'))).toBe(true);
    apply(s, { type: 'travel', replicantId: 'r1', bodyId: 'b3' });
    advance(s, 21 * 60_000);
    expect(needsYou(s).some((n) => n.text.includes('without power'))).toBe(true);
  });
});
