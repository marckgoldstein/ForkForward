import { BuildId, Resource } from './config';

/** Everything the simulation reports. The digest, log and telemetry listen to these. */
export type SimEvent = { time: number } & (
  | { type: 'job.started'; jobId: string; kind: string; buildId?: BuildId }
  | { type: 'build.finished'; buildId: BuildId; bodyId: string | null }
  | { type: 'scan.finished'; bodyId: string; level: 1 | 2 }
  | { type: 'travel.finished'; bodyId: string }
  | { type: 'drone.arrived'; droneId: string; operationId: string }
  | { type: 'hold.full'; resource: Resource }
  | { type: 'body.depleted'; bodyId: string; resource: Resource }
  | { type: 'operation.unpowered'; operationId: string }
  | { type: 'operation.powered'; operationId: string }
  | { type: 'copy.finished'; replicantId: string }
  | { type: 'drone.moved'; droneId: string; operationId: string }
  | { type: 'framejack.started'; replicantId: string }
  | { type: 'survey.finished'; observed: number; changes: { systemId: string; ageYears: number; notes: string[] }[] }
  | { type: 'salvage.finished'; systemId: string; metals: number; rare: number; found: boolean }
  | { type: 'jump.finished'; systemId: string; ageYears: number | null; notes: string[]; wrong: boolean }
);
