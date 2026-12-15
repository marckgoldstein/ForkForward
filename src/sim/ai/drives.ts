// POC 5: each copy's personality. Drives are hidden from every other copy (Marck's decision);
// only the copy you are inhabiting sees its own, on the Ship screen.

export type Drive = 'explorer' | 'builder' | 'scientist' | 'replicator' | 'homebody' | 'social';
export const DRIVES: Drive[] = ['explorer', 'builder', 'scientist', 'replicator', 'homebody', 'social'];
export type Drives = Record<Drive, number>;

export const DRIVE_NAMES: Record<Drive, string> = {
  explorer: 'Explorer', builder: 'Builder', scientist: 'Scientist', replicator: 'Replicator', homebody: 'Homebody', social: 'Social',
};

/** The interest a nickname came from nudges one drive (+0.5 for a copy, +1 for the original). */
export const INTEREST_DRIVE: Record<string, Drive> = {
  astronomy: 'explorer', hiking: 'explorer', photography: 'explorer',
  woodworking: 'builder', tinkering: 'builder',
  chess: 'scientist', history: 'scientist', birdwatching: 'scientist',
  cooking: 'homebody', gardening: 'homebody',
  music: 'social', movies: 'social',
};

const clamp = (v: number) => Math.max(0, Math.min(3, Math.round(v * 100) / 100));

/** The original: each drive 0.5 to 2.5, plus 1 on its interest's drive. */
export function rollOriginal(roll: () => number, interest: string): Drives {
  const d = Object.fromEntries(DRIVES.map((k) => [k, 0.5 + roll() * 2])) as Drives;
  const nudge = INTEREST_DRIVE[interest];
  if (nudge) d[nudge] += 1;
  for (const k of DRIVES) d[k] = clamp(d[k]);
  return d;
}

/** A copy: its parent's drives, drifted by up to 0.4 each, plus 0.5 on its own interest's drive. */
export function inheritDrives(parent: Drives, roll: () => number, interest: string): Drives {
  const d = Object.fromEntries(DRIVES.map((k) => [k, parent[k] + (roll() * 0.8 - 0.4)])) as Drives;
  const nudge = INTEREST_DRIVE[interest];
  if (nudge) d[nudge] += 0.5;
  for (const k of DRIVES) d[k] = clamp(d[k]);
  return d;
}

/** "Very much an Explorer, a Scientist, not very Social": the top two drives, and the weakest if low. */
export function describeDrives(d: Drives): string {
  const sorted = [...DRIVES].sort((a, b) => d[b] - d[a]);
  const word = (k: Drive) => (d[k] >= 2.5 ? `very much a ${DRIVE_NAMES[k]}` : d[k] >= 1.5 ? `a ${DRIVE_NAMES[k]}` : `a bit of a ${DRIVE_NAMES[k]}`);
  const parts = [word(sorted[0]!), word(sorted[1]!)];
  const low = sorted[sorted.length - 1]!;
  if (d[low] < 0.7) parts.push(`not very ${low === 'social' ? 'social' : `much a ${DRIVE_NAMES[low]}`}`);
  const s = parts.join(', ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
