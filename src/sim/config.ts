// All POC 1 tuning numbers live here (see "Starting numbers" in the POC 1 spec).
// Times are real milliseconds at fabricator level 1.

export const MIN = 60_000;
export const HOUR = 60 * MIN;

export type Resource = 'metals' | 'volatiles' | 'rare';
export type Cost = Partial<Record<Resource, number>>;

export const CLOCK = {
  /** 1 real minute = 1 game week. */
  gameDaysPerRealMinute: 7,
  startYear: 2189,
  tickMs: 1_000,
  /** Offline catch-up: full speed for this long, then OFFLINE_SLOW_RATE. */
  offlineFullSpeedMs: 24 * HOUR,
  offlineSlowRate: 0.25,
  digestAfterAwayMs: 5 * MIN,
} as const;

export const START = {
  generalDrones: 1,
  stock: { metals: 300, volatiles: 120, rare: 0 },
  framejackCharge: 0,
} as const;

export const POWER_DRAW = { generalDrone: 1, extractorDrone: 2, scan: 1, fabricator: 2 } as const;

export const COMPONENTS = {
  reactor: { power: [6, 10, 15] },
  droneBay: { maxDrones: [2, 4, 6] },
  fabricator: { speed: [1, 1.5, 2] },
  sensors: { levels: 3 },
  cargo: { cap: [600, 1500, 4000] },
  computer: { framejackCap: [4, 8, 12], autonomyCap: [5, 10, 15] },
} as const;

export const STANDALONE_REACTOR_POWER = 4;
export const OPERATION_SLOTS = { base: 2, perExpansion: 2 } as const;

// ---------- autonomous drones ----------

/** Drones mine at full rate only while a ship orbits their body; on a directive, away from the ship, at this share. */
export const AUTO_RATE = 0.8;
/** What an operation can hold (all resources together) before a drone must deliver it or a ship collects it. */
export const OP_STORE = 300;

export type BodyType = 'rocky' | 'belt' | 'gas' | 'icy' | 'dwarf';

/**
 * Per drone, per real hour, at full (supervised) rate. Rare requires a deep scan of the body.
 * Raised 25% when the 80% auto rate arrived, so drones on auto mine what drones used to.
 */
export const MINING_RATES: Record<BodyType, { general: Record<Resource, number>; extractorRare: number }> = {
  rocky: { general: { metals: 50, volatiles: 0, rare: 0 }, extractorRare: 0 },
  belt: { general: { metals: 50, volatiles: 0, rare: 1.875 }, extractorRare: 5 },
  gas: { general: { metals: 0, volatiles: 37.5, rare: 0 }, extractorRare: 0 },
  icy: { general: { metals: 0, volatiles: 37.5, rare: 0 }, extractorRare: 0 },
  dwarf: { general: { metals: 18.75, volatiles: 6.25, rare: 3.75 }, extractorRare: 10 },
};

export const SCAN_TIME = { surface: 10 * MIN, deep: 30 * MIN } as const;
/** In-system travel time range by distance band. */
export const TRAVEL_TIME = { near: 10 * MIN, mid: 22 * MIN, far: 32 * MIN, veryFar: 40 * MIN } as const;

export interface BuildDef { cost: Cost; timeMs: number }

export const BUILDS = {
  operation: { cost: { metals: 100 }, timeMs: 10 * MIN },
  operationExpansion: { cost: { metals: 150, volatiles: 30 }, timeMs: 1 * HOUR },
  standaloneReactor: { cost: { metals: 100, volatiles: 40 }, timeMs: 1.5 * HOUR },
  generalDrone: { cost: { metals: 60, volatiles: 20 }, timeMs: 30 * MIN },
  extractorDrone: { cost: { metals: 120, volatiles: 40, rare: 5 }, timeMs: 1 * HOUR },
  droneBay2: { cost: { metals: 120, volatiles: 30 }, timeMs: 1 * HOUR },
  droneBay3: { cost: { metals: 250, volatiles: 60, rare: 5 }, timeMs: 2 * HOUR },
  cargo2: { cost: { metals: 200, volatiles: 40 }, timeMs: 1 * HOUR },
  cargo3: { cost: { metals: 500, volatiles: 100, rare: 10 }, timeMs: 3 * HOUR },
  reactor2: { cost: { metals: 180, volatiles: 60 }, timeMs: 1.5 * HOUR },
  reactor3: { cost: { metals: 400, volatiles: 120, rare: 15 }, timeMs: 3 * HOUR },
  sensors2: { cost: { metals: 100, volatiles: 30 }, timeMs: 1 * HOUR },
  sensors3: { cost: { metals: 300, volatiles: 60, rare: 15 }, timeMs: 2 * HOUR },
  fabricator2: { cost: { metals: 250, volatiles: 50, rare: 10 }, timeMs: 1.5 * HOUR },
  fabricator3: { cost: { metals: 500, volatiles: 100, rare: 25 }, timeMs: 4 * HOUR },
  computer2: { cost: { metals: 120, volatiles: 20, rare: 10 }, timeMs: 1 * HOUR },
  computer3: { cost: { metals: 300, volatiles: 60, rare: 25 }, timeMs: 3 * HOUR },
  copyHull: { cost: { metals: 450 }, timeMs: 2 * HOUR },
  copySystems: { cost: { volatiles: 150, rare: 30 }, timeMs: 2 * HOUR },
  copyImprint: { cost: { rare: 30 }, timeMs: 1 * HOUR },
  drive2: { cost: { metals: 300, volatiles: 100, rare: 20 }, timeMs: 3 * HOUR },
  drive3: { cost: { metals: 600, volatiles: 200, rare: 60 }, timeMs: 5 * HOUR },
} as const satisfies Record<string, BuildDef>;

export type BuildId = keyof typeof BUILDS;

export const FRAMEJACK = { chargePerHour: 1, speed: 3, durationMs: 10 * MIN } as const;

// ---------- POC 2: exploration ----------

/** One game year in real ms (365 game days at 7 days per real minute, about 52 real minutes). */
export const YEAR_MS = (365 / CLOCK.gameDaysPerRealMinute) * MIN;

export const DRIVE = {
  /** Speed as a fraction of light speed by drive level; level 1 is in-system only. */
  speedC: [0, 0.25, 0.5],
  fuelPerLy: 15,
} as const;

/** Sky survey range in light-years by sensor level. */
export const SURVEY = { timeMs: 2 * HOUR, rangeLy: [8, 14, 20] } as const;
export const SALVAGE_TIME = 1 * HOUR;

export const GALAXY = {
  stars: 40,
  radiusLy: 20,
  minSeparationLy: 1.2,
  /** Timeline window per system, in game years relative to the start, and odds of a change per decade. */
  fromYear: -80,
  toYear: 260,
  changePerDecade: 0.1,
  goalDistanceLy: [8, 13.5],
} as const;

export const POC3_START = {
  stock: { metals: 1200, volatiles: 700, rare: 120 },
} as const;

export const POC2_START = {
  stock: { metals: 900, volatiles: 600, rare: 60 },
} as const;

// ---------- POC 3: building a copy at a chosen spec ----------

/** The upgrade builds that take each component from level 1 to its next levels. */
export const UPGRADE_CHAIN = {
  reactor: ['reactor2', 'reactor3'],
  droneBay: ['droneBay2', 'droneBay3'],
  fabricator: ['fabricator2', 'fabricator3'],
  sensors: ['sensors2', 'sensors3'],
  cargo: ['cargo2', 'cargo3'],
  computer: ['computer2', 'computer3'],
  drive: ['drive2', 'drive3'],
} as const satisfies Record<string, readonly BuildId[]>;

/** Each level a copy is built with above 1 adds this share of that upgrade's normal cost and time. */
export const COPY_UPGRADE_FACTOR = 0.25;

/** An info Reconcile between two copies in the same system: they swap star data, copy sightings and names. */
export const RECONCILE_TIME = 1; // instant (Marck: "instant for names"); techs it passes still need their own Reconcile
