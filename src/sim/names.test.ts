import { describe, expect, it } from 'vitest';
import { HOUR } from './config';
import { apply } from './commands';
import { autoName, reconcile } from './family';
import { generateGalaxy } from './galaxy';
import { bodyClass, defaultBodyNames, nameOf, starDesignation } from './names';
import { advance } from './sim';
import { GameState, newGame } from './state';
import { narrate } from '../ui/narrator';

const ok = (s: GameState, cmd: Parameters<typeof apply>[1]) => {
  const res = apply(s, cmd);
  if (!res.ok) throw new Error(res.error);
};
function withCopy(): GameState {
  const s = newGame(21, 0, 'poc3', { originalName: 'Hal', interests: ['chess', 'music', 'hiking'] });
  for (const b of ['copyHull', 'copySystems', 'copyImprint'] as const) ok(s, { type: 'queueBuild', replicantId: 'r1', buildId: b });
  for (let i = 0; i < 40 && s.replicants.length === 1; i++) narrate(s, advance(s, s.clock.simTimeMs + HOUR));
  return s;
}

describe('star and planet names', () => {
  it('stars get real-world style designations', () => {
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const re = /^((Alpha|Beta|Gamma|Delta|Epsilon|Zeta|Eta|Theta|Iota|Kappa|Lambda|Mu|Nu|Xi|Omicron|Pi|Rho|Sigma|Tau|Upsilon|Phi|Chi|Psi|Omega) [A-Z][a-z]+( [A-Z][a-z]+)?|\d+ [A-Z][a-z]+( [A-Z][a-z]+)?|(Gliese|GJ|HD|HIP|LHS|Ross|Wolf|LP) [\d-]+)( AB)?$/;
    for (let i = 0; i < 200; i++) expect(starDesignation(rng, i % 5 === 0)).toMatch(re);
  });

  it('planets are named Star-1, Star-2... by distance, belts are "Star Belt"', () => {
    expect(defaultBodyNames('Tau Ceti', [{ type: 'rocky' }, { type: 'belt' }, { type: 'gas' }])).toEqual(['Tau Ceti-1', 'Tau Ceti Belt', 'Tau Ceti-2']);
    const g = generateGalaxy(7);
    for (const sys of g.systems) {
      const planets = sys.bodies.filter((b) => b.type !== 'belt');
      planets.forEach((b, i) => expect(b.name).toBe(`${sys.name}-${i + 1}`));
    }
  });

  it('classes follow the IAU-style schema, with Jovian for big gas giants', () => {
    expect(bodyClass('gas', 1.3)).toBe('Jovian gas giant');
    expect(bodyClass('gas', 0.7)).toBe('Neptunian ice giant');
    expect(bodyClass('rocky', 1.0)).toBe('terrestrial');
    expect(bodyClass('dwarf', 1)).toBe('Plutoid dwarf planet');
  });

  it('names are deterministic per seed', () => {
    const a = generateGalaxy(99).systems.map((x) => x.name);
    expect(generateGalaxy(99).systems.map((x) => x.name)).toEqual(a);
  });

  it('you can rename a body only while orbiting it and a star only while in its system', () => {
    const s = newGame(3, 0, 'poc2');
    const r = s.replicants[0]!;
    const sys = s.systems.find((x) => x.id === r.systemId)!;
    const loc = r.location!;
    const other = sys.bodies.find((b) => b.id !== r.location)!;
    expect(apply(s, { type: 'rename', replicantId: 'r1', targetId: other.id, name: 'Nope' }).ok).toBe(false);
    ok(s, { type: 'rename', replicantId: 'r1', targetId: loc, name: 'Bedrock' });
    expect(nameOf(s, loc)).toBe('Bedrock');
    ok(s, { type: 'rename', replicantId: 'r1', targetId: sys.id, name: 'Sol Two' });
    expect(nameOf(s, sys.id)).toBe('Sol Two');
    const far = s.systems.find((x) => x.id !== sys.id)!;
    expect(apply(s, { type: 'rename', replicantId: 'r1', targetId: far.id, name: 'Faraway' }).ok).toBe(false);
    ok(s, { type: 'rename', replicantId: 'r1', targetId: loc, name: '  ' });
    expect(nameOf(s, loc)).toBe(sys.bodies.find((b) => b.id === loc)!.name);
  });

  it("a copy's names stay private until a Reconcile, and the newer name wins", () => {
    const s = withCopy();
    const [a, b] = s.replicants as [typeof s.replicants[0], typeof s.replicants[0]];
    const star = a.systemId;
    const def = nameOf(s, star, a.id);
    s.clock.simTimeMs += 1000;
    expect(autoName(s, b, star, 1, 1).length).toBeGreaterThan(0);
    expect(nameOf(s, star, b.id)).not.toBe(def);
    expect(nameOf(s, star, a.id)).toBe(def); // not aware yet
    ok(s, { type: 'reconcile', replicantId: a.id, withId: b.id });
    const evs = advance(s, s.clock.simTimeMs + HOUR);
    const done = evs.find((e) => e.type === 'reconcile.finished');
    expect(done && done.type === 'reconcile.finished' && done.names).toBeGreaterThan(0);
    expect(nameOf(s, star, a.id)).toBe(nameOf(s, star, b.id));
    // a later rename by a beats the older name from b
    ok(s, { type: 'rename', replicantId: a.id, targetId: star, name: 'Hal Prime' });
    reconcile(s, b, a);
    expect(nameOf(s, star, b.id)).toBe('Hal Prime');
  });

  it('Reconcile needs both copies in the same system', () => {
    const s = withCopy();
    const b = s.replicants[1]!;
    b.systemId = s.systems.find((x) => x.id !== b.systemId)!.id;
    expect(apply(s, { type: 'reconcile', replicantId: 'r1', withId: b.id }).ok).toBe(false);
  });
});
