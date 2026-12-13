import { COMPONENTS, CLOCK, HOUR, MIN } from '../sim/config';
import { LOG_ENTRIES, REPEATABLE } from '../content/log-entries';
import { SimEvent } from '../sim/events';
import { cargoCap } from '../sim/sim';
import { GameState } from '../sim/state';
import { bodyName } from './text';
import { power } from './view-model';

/** Repeatable entries wait at least this long (sim time) before firing again. */
export const REPEAT_GAP_MS = 12 * HOUR;
const UPGRADES = new Set(['droneBay2', 'droneBay3', 'cargo2', 'cargo3', 'reactor2', 'reactor3', 'sensors2', 'sensors3', 'fabricator2', 'fabricator3', 'computer2']);

export interface NarrateContext { awayMs?: number }

/**
 * Turn simulation events and state into log entries, appended to state.log.
 * Bookkeeping (what fired when, how long drones have been idle) lives in state.narrator.
 */
export function narrate(state: GameState, events: SimEvent[], ctx: NarrateContext = {}): void {
  const n = (state.narrator ??= { fired: {}, since: {} });
  const now = state.clock.simTimeMs;
  const fire = (id: number, vars: Record<string, string> = {}, time = now) => {
    const last = n.fired[id];
    if (last !== undefined && (!REPEATABLE.has(id) || time - last < REPEAT_GAP_MS)) return;
    n.fired[id] = time;
    const text = LOG_ENTRIES[id]!.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`);
    state.log.push({ time, entryId: id, text });
  };
  const opBody = (opId: string) => bodyName(state, state.operations.find((o) => o.id === opId)?.bodyId);
  const droneNo = (id: string) => id.replace(/\D/g, '');

  fire(1, {}, 0);
  if (now >= 1 * MIN) fire(2, {}, 1 * MIN);
  if (ctx.awayMs !== undefined && ctx.awayMs > 24 * HOUR) fire(12);
  else if (ctx.awayMs !== undefined && ctx.awayMs > 8 * HOUR) fire(11);

  for (const e of events) {
    switch (e.type) {
      case 'scan.finished':
        fire(e.level === 2 ? 19 : 3, {}, e.time);
        break;
      case 'build.finished':
        if (e.buildId === 'operation') fire(4, {}, e.time);
        if (UPGRADES.has(e.buildId)) fire(9, {}, e.time);
        if (e.buildId === 'cargo2') fire(10, {}, e.time);
        if (e.buildId === 'standaloneReactor') fire(15, {}, e.time);
        if (e.buildId === 'extractorDrone') fire(20, {}, e.time);
        if (e.buildId === 'fabricator2') fire(21, {}, e.time);
        if (e.buildId === 'sensors3') fire(22, {}, e.time);
        break;
      case 'job.started':
        if (e.kind === 'travel') fire(17, {}, e.time);
        if (e.buildId === 'copyHull') fire(27, {}, e.time);
        if (e.buildId === 'copySystems') fire(28, {}, e.time);
        if (e.buildId === 'copyImprint') fire(29, {}, e.time);
        break;
      case 'hold.full': fire(8, {}, e.time); break;
      case 'operation.unpowered':
        if (!state.replicants[0]!.location || state.operations.find((o) => o.id === e.operationId)?.bodyId !== state.replicants[0]!.location) {
          fire(14, { body: opBody(e.operationId) }, e.time);
        }
        break;
      case 'body.depleted': fire(25, { body: bodyName(state, e.bodyId) }, e.time); break;
      case 'framejack.started': fire(23, {}, e.time); break;
      case 'copy.finished': fire(30, {}, e.time); break;
      default: break;
    }
  }

  // State-based triggers, checked on every call.
  const r = state.replicants[0]!;
  const cap = cargoCap(r);
  const stock = state.systems[0]!.stockpile;
  if (Object.values(stock).some((v) => v >= cap * 0.9 && v < cap)) fire(7);
  if (state.drones.some((d) => d.state === 'mining')) fire(5);
  const away = state.operations.find((o) => o.bodyId !== r.location && state.drones.some((d) => d.operationId === o.id && d.state === 'mining'));
  if (away) fire(16, { body: bodyName(state, away.bodyId) });
  const p = power(state);
  if (p.used >= p.total && p.total > 0) fire(18);
  if (now >= 52 * MIN + 1) fire(26); // first game year ends after 365 days = ~52 real minutes
  const cap2 = COMPONENTS.computer.framejackCap.at(r.components.computer - 1) ?? 0;
  track(n, 'fjfull', r.framejackCharge >= cap2, now, 12 * HOUR, () => fire(24));
  for (const d of state.drones) {
    track(n, `mine:${d.id}`, d.state === 'mining', now, 6 * MIN, () => fire(6, { n: droneNo(d.id) })); // 6 game weeks
    track(n, `idle:${d.id}`, d.state === 'idle' || d.state === 'unpowered', now, 30 * MIN, () => fire(13, { n: droneNo(d.id) }));
  }
  void CLOCK;
}

/** Fire `then` once a condition has held continuously for `forMs`. */
function track(n: NonNullable<GameState['narrator']>, key: string, holds: boolean, now: number, forMs: number, then: () => void): void {
  if (!holds) { delete n.since[key]; return; }
  n.since[key] ??= now;
  if (now - n.since[key]! >= forMs) { then(); n.since[key] = now; }
}
