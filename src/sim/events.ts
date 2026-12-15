import { BuildId, Resource } from './config';

/** Everything the simulation reports. The digest, log and telemetry listen to these. */
export type SimEvent = { time: number } & (
  | { type: 'job.started'; replicantId?: string; jobId: string; kind: string; buildId?: BuildId }
  | { type: 'build.finished'; replicantId?: string; buildId: BuildId; bodyId: string | null }
  | { type: 'scan.finished'; replicantId?: string; bodyId: string; level: 1 | 2 }
  | { type: 'travel.finished'; replicantId?: string; bodyId: string }
  | { type: 'drone.arrived'; droneId: string; operationId: string }
  | { type: 'hold.full'; systemId?: string; resource: Resource }
  | { type: 'body.depleted'; bodyId: string; resource: Resource }
  | { type: 'operation.unpowered'; operationId: string }
  | { type: 'operation.powered'; operationId: string }
  | { type: 'copy.finished'; replicantId: string; childId?: string }
  | { type: 'drone.moved'; droneId: string; operationId: string }
  | { type: 'framejack.started'; replicantId: string }
  | { type: 'survey.finished'; replicantId?: string; observed: number; changes: { systemId: string; ageYears: number; notes: string[] }[] }
  | { type: 'salvage.finished'; replicantId?: string; systemId: string; metals: number; rare: number; found: boolean }
  | { type: 'message.arrived'; replicantId: string; messageId: string; messageType: string }
  | { type: 'research.finished'; replicantId: string; techId: string; how: 'research' | 'reconcile' }
  | { type: 'research.boost'; replicantId: string; techId: string }
  | { type: 'drone.parked'; droneId: string; operationId: string }
  | { type: 'store.full'; operationId: string }
  | { type: 'delivery.sent'; operationId: string; droneId: string; toId: string }
  | { type: 'delivery.arrived'; operationId: string; droneId: string; got: Record<Resource, number> }
  | { type: 'name.given'; replicantId: string; targetId: string; name: string }
  | { type: 'reconcile.finished'; replicantId: string; withId: string; ok: boolean; names: number; stars: number; theirNames: number }
  | { type: 'ai.plan'; replicantId: string; goal: string; target: string | null; status: 'started' | 'done' | 'failed' | 'dropped'; label: string; why: string | null }
  | { type: 'ai.checkin'; replicantId: string; goal: string; target: string | null; waitMs: number }
  | { type: 'ai.decided'; replicantId: string; goal: string; target: string | null; go: boolean; verdict: 'go' | 'no' | null }
  | { type: 'ai.answered'; replicantId: string; kind: string; accepted: boolean }
  | { type: 'jump.finished'; replicantId?: string; systemId: string; ageYears: number | null; notes: string[]; wrong: boolean }
);
