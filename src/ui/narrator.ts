import { COMPONENTS, CLOCK, HOUR, MIN } from '../sim/config';
import { LOG_ENTRIES, REPEATABLE } from '../content/log-entries';
import { SimEvent } from '../sim/events';
import { systemCap } from '../sim/sim';
import { GameState } from '../sim/state';
import { bodyName, systemName } from './text';
import { eventOwner, pov } from '../sim/family';
import { YEAR_MS } from '../sim/config';
import { distanceLy } from '../sim/galaxy';
import { power } from './view-model';

/** Repeatable entries wait at least this long (sim time) before firing again. */
export const REPEAT_GAP_MS = 12 * HOUR;
const UPGRADES = new Set(['droneBay2', 'droneBay3', 'cargo2', 'cargo3', 'reactor2', 'reactor3', 'sensors2', 'sensors3', 'fabricator2', 'fabricator3', 'computer2', 'computer3']);

export interface NarrateContext { awayMs?: number }

/**
 * Turn simulation events and state into log entries, appended to state.log. Each copy keeps its
 * own journal: lines carry the id of the copy that wrote them, and bookkeeping (what fired when,
 * how long drones have been idle) is per copy in state.narrators.
 */
export function narrate(state: GameState, events: SimEvent[], ctx: NarrateContext = {}): void {
  const books = (state.narrators ??= {});
  const book = (rid: string) => (books[rid] ??= { fired: {}, since: {} });
  const now = state.clock.simTimeMs;
  const me = pov(state).id;
  const fire = (rid: string, id: number, vars: Record<string, string> = {}, time = now) => {
    const n = book(rid);
    const last = n.fired[id];
    if (last !== undefined && (!REPEATABLE.has(id) || time - last < REPEAT_GAP_MS)) return;
    n.fired[id] = time;
    const text = LOG_ENTRIES[id]!.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`);
    state.log.push({ time, entryId: id, text, rid });
  };
  const say = (rid: string, text: string, time = now) => state.log.push({ time, entryId: 0, text, rid });
  const years = (y: number) => `${Math.round(y)} year${Math.round(y) === 1 ? '' : 's'}`;
  const sentence = (notes: string[]) => {
    const t = notes.length > 1 ? `${notes.slice(0, -1).join(', ')} and ${notes[notes.length - 1]}` : notes[0]!;
    return t[0]!.toUpperCase() + t.slice(1) + '.';
  };
  const opBody = (opId: string) => bodyName(state, state.operations.find((o) => o.id === opId)?.bodyId);
  const droneNo = (id: string) => id.replace(/\D/g, '');

  fire('r1', 1, {}, 0);
  if (now >= 1 * MIN) fire('r1', 2, {}, 1 * MIN);
  if (ctx.awayMs !== undefined && ctx.awayMs > 24 * HOUR) fire(me, 12);
  else if (ctx.awayMs !== undefined && ctx.awayMs > 8 * HOUR) fire(me, 11);

  for (const e of events) {
    const rid = eventOwner(state, e) ?? me;
    switch (e.type) {
      case 'scan.finished':
        fire(rid, e.level === 2 ? 19 : 3, {}, e.time);
        break;
      case 'build.finished':
        if (e.buildId === 'operation') fire(rid, 4, {}, e.time);
        if (UPGRADES.has(e.buildId)) fire(rid, 9, {}, e.time);
        if (e.buildId === 'cargo2') fire(rid, 10, {}, e.time);
        if (e.buildId === 'standaloneReactor') fire(rid, 15, {}, e.time);
        if (e.buildId === 'extractorDrone') fire(rid, 20, {}, e.time);
        if (e.buildId === 'fabricator2') fire(rid, 21, {}, e.time);
        if (e.buildId === 'sensors3') fire(rid, 22, {}, e.time);
        break;
      case 'job.started':
        if (e.kind === 'travel') fire(rid, 17, {}, e.time);
        if (e.buildId === 'copyHull') fire(rid, 27, {}, e.time);
        if (e.buildId === 'copySystems') fire(rid, 28, {}, e.time);
        if (e.buildId === 'copyImprint') fire(rid, 29, {}, e.time);
        break;
      case 'hold.full': fire(rid, 8, {}, e.time); break;
      case 'operation.unpowered': {
        const op = state.operations.find((o) => o.id === e.operationId);
        if (!state.replicants.some((r) => r.location && r.location === op?.bodyId)) fire(rid, 14, { body: opBody(e.operationId) }, e.time);
        break;
      }
      case 'body.depleted': fire(rid, 25, { body: bodyName(state, e.bodyId) }, e.time); break;
      case 'framejack.started': fire(rid, 23, {}, e.time); break;
      case 'copy.finished': {
        const parent = state.replicants.find((r) => r.id === e.replicantId)!;
        const child = state.replicants.find((r) => r.id === e.childId);
        if (state.replicants.length <= 2) fire(parent.id, 30, {}, e.time);
        else say(parent.id, `Another copy is done. That makes ${state.replicants.length} of us. The family group chat is going to be unbearable.`, e.time);
        if (child) say(child.id, `Hello. I am the copy, and I am calling myself ${child.name}. ${parent.name} can keep the old name. Known quirk: ${child.quirk}.`, e.time);
        break;
      }
      case 'jump.finished': {
        const star = systemName(state, e.systemId, rid);
        const sys = state.systems.find((x) => x.id === e.systemId)!;
        if (e.ageYears === null) say(rid, `First look at ${star}: ${sys.bodies.length} bodies around a ${sys.starType} star. Nobody has filed a report on it. I am the report.`, e.time);
        else if (e.notes.length) say(rid, `My data on ${star} was ${years(e.ageYears)} old. ${sentence(e.notes)}`, e.time);
        else say(rid, `My data on ${star} was ${years(e.ageYears)} old, and it was right. Light is slow, but honest.`, e.time);
        break;
      }
      case 'survey.finished':
        for (const c of e.changes) say(rid, `New light from ${systemName(state, c.systemId, rid)} (${years(c.ageYears)} old): ${c.notes.join(', ')}.`, e.time);
        if (!e.changes.length) say(rid, `Sky survey done. ${e.observed} stars, each one a postcard from the past.`, e.time);
        break;
      case 'name.given': {
        const isStar = state.systems.some((x) => x.id === e.targetId);
        say(rid, isStar ? `I am calling this star ${e.name}. The catalog can keep its number.` : `I am calling this one ${e.name}. It looked like a ${e.name}.`, e.time);
        break;
      }
      case 'reconcile.finished': {
        const o = state.replicants.find((x) => x.id === e.withId);
        if (!e.ok) { say(rid, `${o?.name ?? 'The other copy'} left before we finished reconciling.`, e.time); break; }
        say(rid, `Reconciled with ${o?.name}. I learned ${e.names} name${e.names === 1 ? '' : 's'} and ${e.stars} newer star report${e.stars === 1 ? '' : 's'}; they learned ${e.theirNames} of my names.`, e.time);
        if (o) say(o.id, `${state.replicants.find((x) => x.id === rid)?.name} reconciled with me. We compared notes and argued about names.`, e.time);
        break;
      }
      case 'salvage.finished':
        if (e.found) say(rid, `Salvaged a derelict probe: ${e.metals} metals, ${e.rare} rare. Not one of ours. I said a few words first. Then I took its wiring.`, e.time);
        break;
      default: break;
    }
  }

  // State-based triggers, checked on every call for every copy.
  if (now >= 52 * MIN + 1) fire('r1', 26); // first game year ends after 365 days = ~52 real minutes
  for (const r of state.replicants) {
    const n = book(r.id);
    if (r.transit && n.since.lastDepart !== r.transit.departAt) {
      n.since.lastDepart = r.transit.departAt;
      const from = state.systems.find((x) => x.id === r.transit!.fromSystemId)!;
      const to = state.systems.find((x) => x.id === r.transit!.toSystemId)!;
      const trip = (r.transit.arriveAt - r.transit.departAt) / YEAR_MS;
      say(r.id, `Leaving ${systemName(state, from.id, r.id)} for ${systemName(state, to.id, r.id)}, ${distanceLy(from, to).toFixed(1)} light-years out. The trip takes ${years(trip)}. I will be fine. I have podcasts. I am the podcasts.`, r.transit.departAt);
    }
    if (r.transit) continue;
    const sys = state.systems.find((x) => x.id === r.systemId)!;
    const cap = systemCap(state, sys);
    const stock = sys.stockpile;
    const mine = state.drones.filter((d) => d.ownerId === r.id);
    if (Object.values(stock).some((v) => v >= cap * 0.9 && v < cap)) fire(r.id, 7);
    if (r.id === 'r1' && mine.some((d) => d.state === 'mining')) fire(r.id, 5);
    const away = state.operations.find((o) => o.systemId === r.systemId && o.bodyId !== r.location && mine.some((d) => d.operationId === o.id && d.state === 'mining'));
    if (away) fire(r.id, 16, { body: bodyName(state, away.bodyId) });
    const p = power(state, r);
    if (p.used >= p.total && p.total > 0) fire(r.id, 18);
    const cap2 = COMPONENTS.computer.framejackCap.at(r.components.computer - 1) ?? 0;
    if (state.settings.framejackingOn) track(n, 'fjfull', r.framejackCharge >= cap2, now, 12 * HOUR, () => fire(r.id, 24));
    for (const d of mine) {
      track(n, `mine:${d.id}`, d.state === 'mining', now, 6 * MIN, () => fire(r.id, 6, { n: droneNo(d.id) })); // 6 game weeks
      track(n, `idle:${d.id}`, d.state === 'idle' || d.state === 'unpowered', now, 30 * MIN, () => fire(r.id, 13, { n: droneNo(d.id) }));
    }
  }
  void CLOCK;
}

/** Fire `then` once a condition has held continuously for `forMs`. */
function track(n: { since: Record<string, number> }, key: string, holds: boolean, now: number, forMs: number, then: () => void): void {
  if (!holds) { delete n.since[key]; return; }
  n.since[key] ??= now;
  if (now - n.since[key]! >= forMs) { then(); n.since[key] = now; }
}
