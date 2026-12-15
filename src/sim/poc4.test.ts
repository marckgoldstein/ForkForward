import { describe, expect, it } from 'vitest';
import { HOUR, MIN, YEAR_MS } from './config';
import { apply } from './commands';
import { distanceLy } from './galaxy';
import { report, send } from './messages';
import { RESEARCH } from './research';
import { advance } from './sim';
import { GameState, migrate, newGame } from './state';

const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};
const fam = { originalName: 'Hal', interests: ['chess', 'music', 'hiking'] };
/** POC 4 behaviour: the POC 5 copy AI stays off. */
const start = () => { const s = newGame(11, 0, 'poc4', fam); s.settings.copyAi = false; return s; };
const sysOf = (s: GameState, id: string) => s.systems.find((x) => x.id === id)!;

describe('POC 4 start', () => {
  it('has three copies at three stars, about 5 and 10 ly out', () => {
    const s = start();
    expect(s.replicants).toHaveLength(3);
    const home = s.systems[0]!;
    const d = s.replicants.slice(1).map((r) => distanceLy(home, sysOf(s, r.systemId)));
    expect(new Set(s.replicants.map((r) => r.systemId)).size).toBe(3);
    expect(d[0]).toBeGreaterThan(2);
    expect(d[1]!).toBeGreaterThan(d[0]!);
    expect(s.settings.needsFlagsOn).toBe(false);
  });
});

describe('messages', () => {
  it('arrive when the light front reaches a parked recipient', () => {
    const s = start();
    const [a, b] = s.replicants;
    const ly = distanceLy(sysOf(s, a!.systemId), sysOf(s, b!.systemId));
    const m = send(s, a!, b!.id, 'chatter', 'hi', 'hello');
    expect(m.arriveAt).toBeCloseTo(ly * YEAR_MS, -2);
    advance(s, m.arriveAt - 1000);
    expect(m.deliveredAt).toBeUndefined();
    const ev = advance(s, m.arriveAt + 1000);
    expect(m.deliveredAt).toBeDefined();
    expect(ev.some((e) => e.type === 'message.arrived')).toBe(true);
  });

  it('chase a recipient that moves while the message is in flight', () => {
    const s = start();
    const [a, , c] = s.replicants;
    const m = send(s, a!, c!.id, 'chatter', 'hi', 'hello');
    const before = m.arriveAt;
    // c heads home, toward the sender: the message meets it sooner.
    ok(s, { type: 'jump', replicantId: c!.id, systemId: a!.systemId });
    advance(s, s.clock.simTimeMs + MIN);
    expect(m.arriveAt).toBeLessThan(before);
    advance(s, m.arriveAt + 1000);
    expect(m.deliveredAt).toBeDefined();
  });

  it('a report updates memory and merges newer star knowledge', () => {
    const s = start();
    const [a, b] = s.replicants;
    ok(s, { type: 'survey', replicantId: b!.id });
    const ev = advance(s, s.clock.simTimeMs + 3 * HOUR);
    void ev;
    const before = a!.memory[b!.id]!.asOf;
    // b reports (learning a tech triggers one); force it directly:
    s.replicants[1]!.techs.push('efficientDrive');
    report(s, b!, 'Test report');
    const m = s.messages.find((x) => x.type === 'report' && x.to === a!.id)!;
    advance(s, m.arriveAt + 1000);
    expect(a!.memory[b!.id]!.asOf).toBeGreaterThan(before);
    expect(a!.memory[b!.id]!.techs).toContain('efficientDrive');
  });
});

describe('research', () => {
  it('follows branch order, costs rare and time, and belongs to that copy', () => {
    const s = start();
    const a = s.replicants[0]!;
    expect(apply(s, { type: 'research', replicantId: a.id, techId: 'longBaseline' }).ok).toBe(false);
    const rare = sysOf(s, a.systemId).stockpile.rare;
    ok(s, { type: 'research', replicantId: a.id, techId: 'efficientDrive' });
    expect(sysOf(s, a.systemId).stockpile.rare).toBe(rare - RESEARCH.rare[0]);
    advance(s, s.clock.simTimeMs + RESEARCH.timeMs[0] + MIN);
    expect(a.techs).toContain('efficientDrive');
    expect(s.replicants[1]!.techs).not.toContain('efficientDrive');
    expect(s.goals?.researched).toBe(true);
  });

  it('shared techs need a Reconcile, in branch order', () => {
    const s = start();
    const [a, b] = s.replicants;
    a!.techs.push('efficientDrive', 'longBaseline');
    ok(s, { type: 'sendMessage', replicantId: a!.id, to: b!.id, kind: 'share', techs: ['longBaseline'] });
    const m = s.messages.at(-1)!;
    advance(s, m.arriveAt + 1000);
    expect(b!.shared).toContain('longBaseline');
    expect(b!.techs).not.toContain('longBaseline');
    expect(apply(s, { type: 'reconcileTech', replicantId: b!.id, techId: 'longBaseline' }).ok).toBe(false);
    b!.techs.push('efficientDrive');
    ok(s, { type: 'reconcileTech', replicantId: b!.id, techId: 'longBaseline' });
    advance(s, s.clock.simTimeMs + 10 * MIN);
    expect(b!.techs).toContain('longBaseline');
    expect(s.goals?.sharedAbroad && s.goals?.reconciledShared).toBe(true);
  });

  it('the in-system info Reconcile passes techs as Shared', () => {
    const s = newGame(21, 0, 'poc3', fam);
    for (const bId of ['copyHull', 'copySystems', 'copyImprint'] as const) ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: bId });
    for (let i = 0; i < 40 && s.replicants.length === 1; i++) advance(s, s.clock.simTimeMs + HOUR);
    const [a, b] = s.replicants;
    a!.techs.push('spectroscopy');
    ok(s, { type: 'reconcile', replicantId: b!.id, withId: a!.id });
    advance(s, s.clock.simTimeMs + 1000);
    expect(b!.shared).toContain('spectroscopy');
  });
});

describe('admin and saves', () => {
  it('the cheat sheet sets amounts clamped to the cap and marks the save', () => {
    const s = start();
    ok(s, { type: 'setStock', replicantId: 'r1', amounts: { metals: 99999, volatiles: 5, rare: 0 } });
    const st = s.systems[0]!.stockpile;
    expect(st.metals).toBe(1500);
    expect(st.volatiles).toBe(5);
    expect(s.cheatsUsed).toBe(true);
  });

  it('a version 5 save migrates', () => {
    const s = newGame(3, 0, 'poc3', fam) as GameState & Record<string, unknown>;
    s.version = 5;
    delete (s as Partial<GameState>).messages;
    for (const r of s.replicants) { delete (r as Partial<typeof r>).techs; delete (r as Partial<typeof r>).shared; }
    const m = migrate(s)!;
    expect(m.version).toBe(7);
    expect(m.messages).toEqual([]);
    expect(m.replicants[0]!.techs).toEqual([]);
  });
});
