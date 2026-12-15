import { BUILDS, BuildId, Resource } from '../sim/config';
import { SimEvent } from '../sim/events';
import { GameState } from '../sim/state';
import { defaultName, nameOf } from '../sim/names';
import { TechId, tech } from '../sim/research';

export const BUILD_NAMES: Record<BuildId, string> = {
  operation: 'Mining operation',
  operationExpansion: 'Operation expansion',
  standaloneReactor: 'Standalone fusion reactor',
  generalDrone: 'General drone',
  extractorDrone: 'Extractor drone',
  droneBay2: 'Drone bay 2', droneBay3: 'Drone bay 3',
  cargo2: 'Cargo hold 2', cargo3: 'Cargo hold 3',
  reactor2: 'Reactor 2', reactor3: 'Reactor 3',
  sensors2: 'Sensors 2', sensors3: 'Sensors 3',
  fabricator2: 'Fabricator 2', fabricator3: 'Fabricator 3',
  computer2: 'Computer core 2', computer3: 'Computer core 3',
  drive2: 'Drive 2', drive3: 'Drive 3',
  copyHull: 'Copy: hull', copySystems: 'Copy: systems', copyImprint: 'Copy: mind imprint',
};

const RES_SHORT: Record<Resource, string> = { metals: 'M', volatiles: 'V', rare: 'R' };

export function costText(id: BuildId): string {
  const c = BUILDS[id].cost as Partial<Record<Resource, number>>;
  return (['metals', 'volatiles', 'rare'] as Resource[])
    .filter((r) => c[r])
    .map((r) => `${c[r]}${RES_SHORT[r]}`)
    .join(' ');
}

/** A body's name as the given copy (default: the one you are) knows it. */
export function bodyName(state: GameState, id: string | null | undefined, rid?: string): string {
  if (!id) return 'deep space';
  return nameOf(state, id, rid);
}

export function systemName(state: GameState, id: string | null | undefined, rid?: string): string {
  if (!id || !state.systems.some((s) => s.id === id)) return 'somewhere';
  return nameOf(state, id, rid);
}

function opBody(state: GameState, opId: string): string {
  return bodyName(state, state.operations.find((o) => o.id === opId)?.bodyId);
}

/** One line per event for the log and digest; null for events not worth showing. */
export function eventText(state: GameState, e: SimEvent): string | null {
  switch (e.type) {
    case 'build.finished': return `${BUILD_NAMES[e.buildId]} finished${e.bodyId ? ` at ${bodyName(state, e.bodyId)}` : ''}.`;
    case 'scan.finished': return `${e.level === 2 ? 'Deep' : 'Surface'} scan of ${bodyName(state, e.bodyId)} complete.`;
    case 'travel.finished': return `Arrived at ${bodyName(state, e.bodyId)}.`;
    case 'drone.arrived': return `Drone ${e.droneId} arrived at the ${opBody(state, e.operationId)} operation.`;
    case 'hold.full': return `Cargo hold full of ${e.resource}. Anything more is lost.`;
    case 'body.depleted': return `${bodyName(state, e.bodyId)} has no ${e.resource} left.`;
    case 'operation.unpowered': return `The ${opBody(state, e.operationId)} operation lost power.`;
    case 'operation.powered': return `The ${opBody(state, e.operationId)} operation has power again.`;
    case 'copy.finished': return 'The copy is complete. There are two of us now.';
    case 'drone.moved': return `Drone ${e.droneId} ran out of rock and is moving to the ${opBody(state, e.operationId)} operation.`;
    case 'framejack.started': return 'Framejacking engaged.';
    case 'survey.finished': return `Sky survey complete: ${e.observed} star${e.observed === 1 ? '' : 's'} observed${e.changes.length ? `, ${e.changes.length} changed since last look` : ''}.`;
    case 'salvage.finished': return e.found ? `Salvaged the derelict: +${e.metals} metals, +${e.rare} rare.` : 'The derelict was gone before salvage finished.';
    case 'message.arrived': {
      const m = state.messages.find((x) => x.id === e.messageId);
      const from = m ? state.replicants.find((x) => x.id === m.from)?.name : undefined;
      return m ? `${m.type === 'warning' ? 'Warning' : 'Message'} from ${from ?? '?'}: ${m.subject}` : 'A message arrived.';
    }
    case 'research.finished': return `${e.how === 'research' ? 'Research complete' : 'Reconciled'}: ${tech(e.techId as TechId).name}. ${tech(e.techId as TechId).effect}`;
    case 'research.boost': return `A discovery sped up research on ${tech(e.techId as TechId).name}: half the remaining time.`;
    case 'drone.parked': return `Drone ${e.droneId} finished the ${opBody(state, e.operationId)} operation and found nowhere with room and a reactor. It is parked, waiting for new orders.`;
    case 'store.full': return `The ${opBody(state, e.operationId)} operation's store is full and there is no ship in the system to deliver to. Mining there has stopped.`;
    case 'delivery.sent': return `Drone ${e.droneId} is flying the ${opBody(state, e.operationId)} operation's store to ${state.replicants.find((x) => x.id === e.toId)?.name ?? 'the ship'}.`;
    case 'delivery.arrived': {
      const got = (['metals', 'volatiles', 'rare'] as const).filter((r) => e.got[r] >= 1).map((r) => `+${Math.floor(e.got[r])} ${r}`).join(', ');
      return got ? `Drone ${e.droneId} delivered ${got} from ${opBody(state, e.operationId)}.` : `Drone ${e.droneId} reached the ship but the hold was full; it is taking the load back.`;
    }
    case 'name.given': return `Named ${state.systems.some((x) => x.id === e.targetId) ? 'the star' : defaultName(state, e.targetId)} "${e.name}".`;
    case 'reconcile.finished': return e.ok ? `Reconcile complete: ${e.names} new names, ${e.stars} newer star reports.` : 'Reconcile interrupted.';
    case 'jump.finished': return `Arrived at ${systemName(state, e.systemId)}.`;
    case 'job.started': return null;
    case 'ai.plan': return e.status === 'started' ? `New plan: ${e.label}${e.why ? ` (${e.why})` : ''}.` : e.status === 'done' ? `Done: ${e.label}.` : e.status === 'failed' ? `Gave up on: ${e.label}${e.why ? ` (${e.why})` : ''}.` : `Dropped: ${e.label}${e.why ? ` (${e.why})` : ''}.`;
    case 'ai.checkin': return `Checked in with the family before ${e.goal === 'travel' ? `leaving for ${systemName(state, e.target ?? undefined)}` : 'building a copy'}.`;
    case 'ai.decided': return e.go ? `Decided to go ahead${e.verdict ? ` (the family said "${e.verdict === 'go' ? 'go for it' : "I wouldn't"}")` : ''}.` : 'Decided against it after hearing from the family.';
    case 'ai.answered': return `${e.accepted ? 'Accepted' : 'Turned down'} a request (${e.kind === 'come' ? 'come here' : e.kind === 'sendTech' ? 'send a tech' : 'research'}).`;
  }
}
