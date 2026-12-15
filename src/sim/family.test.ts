import { describe, expect, it } from 'vitest';
import { HOUR, YEAR_MS } from './config';
import { apply } from './commands';
import { COPY_BASE, copySpecExtra, INTERESTS, eventOwner, pov, switchPov } from './family';
import { distanceLy } from './galaxy';
import { advance } from './sim';
import { GameState, newGame } from './state';
import { narrate } from '../ui/narrator';
import { needsYou } from '../ui/view-model';

const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};
const family = { originalName: 'Hal', interests: ['chess', 'music', 'hiking'] };

/** Build a full copy for `rid` and run the clock until it is done. */
function buildCopy(s: GameState, rid: string): void {
  for (const b of ['copyHull', 'copySystems', 'copyImprint'] as const) ok(s, { type: 'queueBuild', replicantId: rid, buildId: b });
  const before = s.replicants.length;
  for (let i = 0; i < 40 && s.replicants.length === before; i++) narrate(s, advance(s, s.clock.simTimeMs + HOUR));
}

/** These tests check POC 3 behaviour, so the POC 5 copy AI stays off. */
const passive = <T extends { settings: { copyAi?: boolean } }>(s: T): T => { s.settings.copyAi = false; return s; };

describe('POC 3 copies', () => {
  it('finishing the imprint makes a new copy with the kit, a nickname from the interests, a quirk and its own log', () => {
    const s = passive(newGame(21, 0, 'poc3', family));
    expect(pov(s).name).toBe('Hal');
    buildCopy(s, 'r1');
    const child = s.replicants[1]!;
    expect(child.parentId).toBe('r1');
    expect(child.components).toEqual({ ...COPY_BASE }); // no spec chosen: everything at level 1
    expect(family.interests.flatMap((i) => INTERESTS[i]!)).toContain(child.name);
    expect(child.quirk.length).toBeGreaterThan(0);
    expect(s.drones.filter((d) => d.ownerId === child.id)).toHaveLength(1);
    expect(s.knowledge[child.id]).toEqual(s.knowledge.r1);
    expect(s.log.some((l) => l.rid === child.id && l.text.includes(child.name))).toBe(true);
    expect(s.replicants[0]!.copyStage).toBe(0);
  });

  it('switching changes whose view you have and leaves the other copy running', () => {
    const s = passive(newGame(22, 0, 'poc3', family));
    buildCopy(s, 'r1');
    const child = s.replicants[1]!;
    ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'reactor2' });
    switchPov(s, child.id);
    expect(pov(s).id).toBe(child.id);
    expect(needsYou(s).some((n) => n.text === 'Fabricator is idle')).toBe(true); // the child's, not the parent's
    advance(s, s.clock.simTimeMs + 2 * HOUR);
    expect(s.replicants[0]!.components.reactor).toBe(2); // the parent kept building
    expect(s.inhabited).toEqual(['r1', child.id]);
  });

  it('a copy remembers another as it last saw it, with its age', () => {
    const s = passive(newGame(23, 0, 'poc3', family));
    buildCopy(s, 'r1');
    const child = s.replicants[1]!;
    const home = s.systems[0]!;
    const to = s.systems.slice(1).sort((a, b) => distanceLy(home, a) - distanceLy(home, b))[0]!;
    child.components.drive = 2; // as if built with Drive 2
    const left = s.clock.simTimeMs;
    ok(s, { type: 'jump', replicantId: child.id, systemId: to.id });
    advance(s, s.clock.simTimeMs + 3 * HOUR);
    const mem = s.replicants[0]!.memory[child.id]!;
    expect(mem.systemId).toBe(home.id);
    expect(mem.doing).toContain(to.name);
    expect(mem.asOf).toBe(left);
    // The child, meanwhile, remembers the parent from the moment it left.
    expect(child.memory.r1!.asOf).toBe(left);
    expect((s.clock.simTimeMs - mem.asOf) / YEAR_MS).toBeGreaterThan(3);
  });

  it('events belong to the copy that caused them', () => {
    const s = passive(newGame(24, 0, 'poc3', family));
    buildCopy(s, 'r1');
    const child = s.replicants[1]!;
    ok(s, { type: 'survey', replicantId: child.id });
    const ev = advance(s, s.clock.simTimeMs + 3 * HOUR).find((e) => e.type === 'survey.finished')!;
    expect(eventOwner(s, ev)).toBe(child.id);
  });

  it('builds a copy at a chosen spec up to parity, paying a quarter of each upgrade by component', () => {
    const s = passive(newGame(26, 0, 'poc3', family));
    const parent = s.replicants[0]!; // Fabricator 2, Sensors 2, Cargo 2, Drone bay 2, Drive 2
    const spec = { ...parent.components };
    const extra = copySpecExtra(spec);
    // fabricator2 + sensors2 + cargo2 + droneBay2 + drive2, each at 25%
    expect(extra.cost).toEqual({ metals: Math.round(0.25 * (250 + 100 + 200 + 120 + 300)), volatiles: Math.round(0.25 * (50 + 30 + 40 + 30 + 100)), rare: Math.round(0.25 * (10 + 20)) });
    expect(extra.timeMs).toBeCloseTo(0.25 * (1.5 + 1 + 1 + 1 + 3) * HOUR);
    expect(apply(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'copySystems', spec: { ...spec, reactor: 2 } }).ok).toBe(false); // better than the parent
    const v0 = s.systems[0]!.stockpile.volatiles;
    ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'copyHull' });
    ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'copySystems', spec });
    expect(v0 - s.systems[0]!.stockpile.volatiles).toBe(150 + extra.cost.volatiles);
    const job = s.jobs.find((j) => j.payload.kind === 'build' && j.payload.buildId === 'copySystems')!;
    expect(job.durationMs).toBeCloseTo(2 * HOUR + extra.timeMs);
    ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: 'copyImprint' });
    for (let i = 0; i < 40 && s.replicants.length === 1; i++) advance(s, s.clock.simTimeMs + HOUR);
    expect(s.replicants[1]!.components).toEqual(spec);
  });

  it('a copy can build its own copy once it has Fabricator 2', () => {
    const s = passive(newGame(25, 0, 'poc3', family));
    buildCopy(s, 'r1');
    const child = s.replicants[1]!;
    expect(apply(s, { type: 'queueBuild', replicantId: child.id, buildId: 'copyHull' }).ok).toBe(false);
    Object.assign(s.systems[0]!.stockpile, { metals: 1500, volatiles: 1500, rare: 300 });
    ok(s, { type: 'queueBuild', replicantId: child.id, buildId: 'fabricator2' });
    advance(s, s.clock.simTimeMs + 2 * HOUR);
    buildCopy(s, child.id);
    const grandchild = s.replicants[2]!;
    expect(grandchild.parentId).toBe(child.id);
    expect(grandchild.generation).toBe(2);
  });
});
