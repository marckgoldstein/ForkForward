import { HOUR, MIN } from './config';
import { Replicant } from './state';

export type Branch = 'propulsion' | 'fabrication' | 'biology' | 'defense';
export type TechId =
  | 'efficientDrive' | 'longBaseline' | 'tenGDrive'
  | 'autonomyKernel' | 'precisionFab' | 'efficientReplication'
  | 'spectroscopy' | 'habitability' | 'cryoVolatiles'
  | 'flareShielding' | 'debrisSweeper' | 'threatAnalysis';

export interface TechDef { id: TechId; branch: Branch; tier: 1 | 2 | 3; name: string; effect: string }

export const BRANCHES: { id: Branch; name: string }[] = [
  { id: 'propulsion', name: 'Propulsion and sensors' },
  { id: 'fabrication', name: 'Fabrication' },
  { id: 'biology', name: 'Biology and planetology' },
  { id: 'defense', name: 'Defense' },
];

/** POC 4's 12 techs (spec tab "POC 4 spec", with Marck's edits). */
export const TECHS: TechDef[] = [
  { id: 'efficientDrive', branch: 'propulsion', tier: 1, name: 'Efficient drive', effect: 'Interstellar trips use 30% less fuel.' },
  { id: 'longBaseline', branch: 'propulsion', tier: 2, name: 'Long-baseline sensors', effect: 'Sky survey range +6 ly.' },
  { id: 'tenGDrive', branch: 'propulsion', tier: 3, name: '10G Drive', effect: 'Interstellar speed +50%.' },
  { id: 'autonomyKernel', branch: 'fabrication', tier: 1, name: 'Drone autonomy kernel', effect: '+3 autonomous drones.' },
  { id: 'precisionFab', branch: 'fabrication', tier: 2, name: 'Precision fabrication', effect: 'Builds take 20% less time.' },
  { id: 'efficientReplication', branch: 'fabrication', tier: 3, name: 'Efficient replication', effect: 'Copy stages cost 30% less.' },
  { id: 'spectroscopy', branch: 'biology', tier: 1, name: 'Spectroscopy', effect: 'Deep scans work on every body type.' },
  { id: 'habitability', branch: 'biology', tier: 2, name: 'Habitability survey', effect: 'Scanned bodies show a habitability profile (prepares for terraforming).' },
  { id: 'cryoVolatiles', branch: 'biology', tier: 3, name: 'Cryo-volatiles', effect: 'Your drones mine 50% more volatiles on icy bodies and gas giants.' },
  { id: 'flareShielding', branch: 'defense', tier: 1, name: 'Flare shielding', effect: 'Stellar flares no longer burn the stores of operations your drones work.' },
  { id: 'debrisSweeper', branch: 'defense', tier: 2, name: 'Debris sweeper', effect: 'Salvage takes half the time and yields 25% more.' },
  { id: 'threatAnalysis', branch: 'defense', tier: 3, name: 'Threat analysis', effect: 'Your warnings name the likely cause, and derelicts show their origin.' },
];

/** Research time and rare cost by tier (Marck set the costs to 3, 8 and 25). */
export const RESEARCH = { timeMs: [1 * HOUR, 3 * HOUR, 6 * HOUR], rare: [3, 8, 25] } as const;
/** Reconciling one shared tech. */
export const RECONCILE_TECH_MS = 5 * MIN;

export function tech(id: TechId): TechDef {
  return TECHS.find((t) => t.id === id)!;
}
export function has(r: Replicant, id: TechId): boolean {
  return (r.techs ?? []).includes(id);
}
/** The tech before this one in its branch, if any. */
export function prerequisite(id: TechId): TechId | null {
  const t = tech(id);
  return TECHS.find((x) => x.branch === t.branch && x.tier === t.tier - 1)?.id ?? null;
}
export function prereqMet(r: Replicant, id: TechId): boolean {
  const p = prerequisite(id);
  return p === null || has(r, p);
}
