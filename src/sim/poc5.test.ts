import { beforeAll, describe, expect, it } from 'vitest';
import { HOUR, MIN, YEAR_MS } from './config';
import { apply } from './commands';
import { distanceLy } from './galaxy';
import { RESEARCH } from './research';
import { advance } from './sim';
import { GameState, migrate, newGame } from './state';
import { SimEvent } from './events';
import { DRIVES, describeDrives, inheritDrives, rollOriginal } from './ai/drives';
import { candidates, softCapMult } from './ai/goals';
import { think } from './ai/think';

const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};
const fam = { originalName: 'Hal', interests: ['chess', 'music', 'hiking'] };
const start = (seed = 7) => newGame(seed, 0, 'poc5', fam);
const sysOf = (s: GameState, id: string) => s.systems.find((x) => x.id === id)!;
let seedN = 1;
const roll = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; };

describe('drives', () => {
  it('roll in range, favor the interest, and drift a little when inherited', () => {
    const d = rollOriginal(roll, 'chess');
    for (const k of DRIVES) { expect(d[k]).toBeGreaterThanOrEqual(0.5); expect(d[k]).toBeLessThanOrEqual(3.5); }
    const child = inheritDrives(d, roll, 'hiking');
    for (const k of DRIVES) { expect(child[k]).toBeGreaterThanOrEqual(0); expect(child[k]).toBeLessThanOrEqual(3); }
    const drift = DRIVES.reduce((sum, k) => sum + Math.abs(child[k] - Math.min(3, d[k])), 0);
    expect(drift).toBeLessThan(DRIVES.length * 0.9 + 0.5);
    expect(describeDrives(d).length).toBeGreaterThan(5);
  });

  it('every POC 5 copy has drives and starts with the copy AI on', () => {
    const s = start();
    expect(s.settings.copyAi).toBe(true);
    for (const r of s.replicants) { expect(r.drives).toBeDefined(); expect(r.ai.plan).toBeNull(); }
  });
});

describe('goal scoring', () => {
  it('offers sensible, scored candidates', () => {
    const s = start();
    const r = s.replicants[1]!;
    const c = candidates(s, r);
    expect(c.length).toBeGreaterThan(3);
    for (const x of c) { expect(Number.isFinite(x.score)).toBe(true); expect(x.score).toBeGreaterThanOrEqual(0); }
    expect(c.some((x) => x.goal === 'research')).toBe(true);
  });

  it('a standing order tilts the scores', () => {
    const s = start();
    const r = s.replicants[1]!;
    const top = (order: GameState['replicants'][number]['ai']['order']) => { r.ai.order = order; return candidates(s, r).filter((x) => x.goal !== 'research').sort((a, b) => b.score - a.score)[0]!.goal; };
    expect(['survey', 'scan', 'travel']).toContain(top('explore'));
    expect(top('noTravel')).not.toBe('travel');
  });

  it('the soft cap slows growth past 15 copies and stops it at 30 unless ordered to grow', () => {
    const s = start();
    const r = s.replicants[0]!;
    const fill = (n: number) => { while (s.replicants.length < n) s.replicants.push({ ...r, id: `x${s.replicants.length}` }); };
    expect(softCapMult(s, null)).toBe(1);
    fill(15); expect(softCapMult(s, null)).toBeLessThan(1);
    fill(30); expect(softCapMult(s, null)).toBe(0);
    expect(softCapMult(s, 'grow')).toBeGreaterThan(0);
  });
});

describe('a family left alone (no player input)', () => {
  let s: GameState;
  const events: SimEvent[] = [];
  const idleRun: Record<string, number> = {};
  let worstIdle = 0;
  const at100: { copies: number; done: Record<string, number> } = { copies: 0, done: {} };
  beforeAll(() => {
    s = start(13);
    for (let y = 0; y < 200; y++) {
      events.push(...advance(s, s.clock.simTimeMs + YEAR_MS));
      if (y < 100) {
        for (const r of s.replicants) {
          const idle = r.id !== s.pov && !r.transit && !r.ai.plan && !r.ai.side && !s.jobs.some((j) => j.ownerId === r.id)
            && candidates(s, r).some((c) => c.goal !== 'travel' && c.score >= 0.05 && c.feasible >= 1);
          idleRun[r.id] = idle ? (idleRun[r.id] ?? 0) + 1 : 0;
          worstIdle = Math.max(worstIdle, idleRun[r.id]!);
        }
      }
      if (y === 99) { at100.copies = s.replicants.length; for (const r of s.replicants) at100.done[r.id] = r.ai.done; }
    }
  }, 120_000);

  it('keeps busy for the first 100 years', () => {
    expect(at100.copies).toBeGreaterThanOrEqual(3);
    // Every original copy the player isn't in has finished real work.
    for (const id of ['r2', 'r3']) expect(at100.done[id]).toBeGreaterThanOrEqual(5); // r1 is the player's copy
    // No plan fails more than 3 times in a row for any copy.
    const streak: Record<string, number> = {};
    let worst = 0;
    for (const e of events) {
      if (e.type !== 'ai.plan' || e.time > 100 * YEAR_MS) continue;
      if (e.status === 'failed') { streak[e.replicantId] = (streak[e.replicantId] ?? 0) + 1; worst = Math.max(worst, streak[e.replicantId]!); }
      if (e.status === 'done') streak[e.replicantId] = 0;
    }
    expect(worst).toBeLessThanOrEqual(3);
  });

  it('no copy at a star sits idle 2 years while it can afford a local goal', () => {
    expect(worstIdle).toBeLessThanOrEqual(2);
  });

  it('spreads to new stars over 200 years without passing 30 copies', () => {
    const home = new Set(['r1', 'r2', 'r3'].map((id) => s.replicants.find((r) => r.id === id)?.systemId));
    const starsNow = new Set(s.replicants.map((r) => r.transit?.toSystemId ?? r.systemId));
    const fresh = [...starsNow].filter((id) => !home.has(id));
    expect(starsNow.size).toBeGreaterThanOrEqual(5);
    expect(fresh.length).toBeGreaterThanOrEqual(2);
    expect(s.replicants.length).toBeLessThanOrEqual(30);
    expect(s.replicants.length).toBeGreaterThanOrEqual(5);
  });

  it('checks in before big moves', () => {
    expect(events.some((e) => e.type === 'ai.checkin')).toBe(true);
    expect(events.some((e) => e.type === 'ai.decided')).toBe(true);
  });
});

describe('check-ins', () => {
  const setup = () => {
    const s = start(11);
    s.settings.instantMessages = true;
    const r = s.replicants[1]!;
    r.drives.social = 3;
    r.components.drive = 2;
    const target = s.systems.find((x) => x.id !== r.systemId && !s.replicants.some((o) => o.systemId === x.id))!;
    Object.assign(sysOf(s, r.systemId).stockpile, { metals: 1500, volatiles: 1500 });
    r.ai.plan = { goal: 'travel', target: target.id, why: 'test', startedAt: s.clock.simTimeMs, fails: 0 };
    const ev: SimEvent[] = [];
    think(s, r, ev);
    return { s, r, target, ev };
  };

  it('a big move is announced to the family first', () => {
    const { s, r, ev } = setup();
    expect(r.ai.checkIn).not.toBeNull();
    expect(ev.some((e) => e.type === 'ai.checkin')).toBe(true);
    expect(s.messages.some((m) => m.from === r.id && m.to === 'r1' && m.request?.kind === 'checkin')).toBe(true);
  });

  it('"I wouldn\'t recommend that" talks a Social copy out of it', () => {
    const { s, r, target } = setup();
    advance(s, s.clock.simTimeMs + MIN);
    const q = s.messages.find((m) => m.from === r.id && m.to === 'r1' && m.request?.kind === 'checkin')!;
    ok(s, { type: 'sendMessage', replicantId: 'r1', to: r.id, kind: 'reply', replyTo: q.id, verdict: 'no' });
    const ev = advance(s, s.clock.simTimeMs + YEAR_MS / 4);
    const d = ev.find((e) => e.type === 'ai.decided' && e.replicantId === r.id);
    expect(d && d.type === 'ai.decided' && d.go).toBe(false);
    expect(r.transit?.toSystemId).not.toBe(target.id);
  });

  it('"Go for it" sends it on its way and announces the trip', () => {
    const { s, r, target } = setup();
    advance(s, s.clock.simTimeMs + MIN);
    const q = s.messages.find((m) => m.from === r.id && m.to === 'r1' && m.request?.kind === 'checkin')!;
    ok(s, { type: 'sendMessage', replicantId: 'r1', to: r.id, kind: 'reply', replyTo: q.id, verdict: 'go' });
    advance(s, s.clock.simTimeMs + 3 * YEAR_MS); // it finishes its sky survey (about two years) first
    expect(r.transit?.toSystemId).toBe(target.id);
    expect(s.messages.some((m) => m.from === r.id && m.trip?.toSystemId === target.id)).toBe(true);
  });

  it('players cannot send check-ins', () => {
    const s = start();
    expect(apply(s, { type: 'sendMessage', replicantId: 'r1', to: 'r2', kind: 'checkin' }).ok).toBe(false);
  });
});

describe('requests', () => {
  const ask = (social: number, homebody: number) => {
    const s = start(13);
    s.settings.instantMessages = true;
    const r = s.replicants[1]!;
    r.drives.social = social;
    r.drives.homebody = homebody;
    r.ai.plan = null;
    r.techs = [];
    ok(s, { type: 'sendMessage', replicantId: 'r1', to: r.id, kind: 'research', techId: 'efficientDrive' });
    const ev = advance(s, s.clock.simTimeMs + HOUR);
    return { s, r, ev };
  };

  it('a willing copy takes the job on', () => {
    const { r, ev } = ask(3, 3);
    expect(ev.some((e) => e.type === 'ai.answered' && e.accepted)).toBe(true);
    expect(r.ai.plan?.viaRequest ?? (r.techs.includes('efficientDrive') ? 'done' : undefined)).toBeDefined();
  });

  it('an unwilling copy refuses, and says so', () => {
    const { s, r, ev } = ask(0, 0);
    expect(ev.some((e) => e.type === 'ai.answered' && !e.accepted)).toBe(true);
    expect(s.messages.some((m) => m.from === r.id && m.to === 'r1' && m.subject.startsWith('Re:'))).toBe(true);
  });
});

describe('research in transit (5.3)', () => {
  const leave = (rare: number) => {
    const s = newGame(5, 0, 'poc5', fam);
    s.settings.copyAi = false;
    const r = s.replicants[0]!;
    const here = sysOf(s, r.systemId);
    here.stockpile.volatiles = 1500;
    here.stockpile.rare = rare;
    const to = s.systems.filter((x) => x.id !== r.systemId).sort((a, b) => distanceLy(here, a) - distanceLy(here, b))[0]!;
    return { s, r, here, to };
  };

  it('is paid from the hold between stars', () => {
    const { s, r, to } = leave(100);
    ok(s, { type: 'jump', replicantId: r.id, systemId: to.id });
    expect(r.transit).toBeTruthy();
    const before = r.hold.rare;
    expect(before).toBeGreaterThan(0);
    ok(s, { type: 'research', replicantId: r.id, techId: 'efficientDrive' });
    expect(r.hold.rare).toBe(before - RESEARCH.rare[0]);
    advance(s, s.clock.simTimeMs + RESEARCH.timeMs[0] + MIN);
    expect(r.techs).toContain('efficientDrive');
    expect(s.messages.some((m) => m.from === r.id && m.type === 'report')).toBe(true);
  });

  it('fails without rare in the hold', () => {
    const { s, r, to } = leave(0);
    ok(s, { type: 'jump', replicantId: r.id, systemId: to.id });
    const res = apply(s, { type: 'research', replicantId: r.id, techId: 'efficientDrive' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/hold/);
  });

  it('running research survives a jump; builds are still refused in transit', () => {
    const { s, r, to } = leave(100);
    ok(s, { type: 'research', replicantId: r.id, techId: 'efficientDrive' });
    ok(s, { type: 'jump', replicantId: r.id, systemId: to.id });
    expect(apply(s, { type: 'queueBuild', replicantId: r.id, buildId: 'generalDrone' }).ok).toBe(false);
    advance(s, s.clock.simTimeMs + RESEARCH.timeMs[0] + MIN);
    expect(r.techs).toContain('efficientDrive');
  });
});

describe('saves', () => {
  it('a version 6 save migrates with drives and the copy AI off', () => {
    const s = newGame(3, 0, 'poc4', fam) as GameState & Record<string, unknown>;
    s.version = 6;
    delete (s.settings as Partial<GameState['settings']>).copyAi;
    for (const r of s.replicants) { delete (r as Partial<typeof r>).drives; delete (r as Partial<typeof r>).ai; }
    const m = migrate(s)!;
    expect(m.version).toBe(7);
    expect(m.settings.copyAi).toBe(false);
    for (const r of m.replicants) { expect(r.drives).toBeDefined(); expect(r.ai.plan).toBeNull(); }
  });
});
