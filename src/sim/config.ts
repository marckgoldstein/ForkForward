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
  stock: { metals: 150, volatiles: 60, rare: 0 },
  framejackCharge: 0,
} as const;

export const POWER_DRAW = { generalDrone: 1, extractorDrone: 2, scan: 1, fabricator: 2 } as const;

export const COMPONENTS = {
  reactor: { power: [6, 10, 15] },
  droneBay: { maxDrones: [2, 4, 6] },
  fabricator: { speed: [1, 1.5, 2] },
  sensors: { levels: 3 },
  cargo: { cap: [250, 600, 1500] },
  computer: { framejackCap: [4, 8] },
} as const;

export const STANDALONE_REACTOR_POWER = 4;
export const OPERATION_SLOTS = { base: 2, perExpansion: 2 } as const;

export type BodyType = 'rocky' | 'belt' | 'gas' | 'icy' | 'dwarf';

/** Per drone, per real hour. Rare requires a deep scan of the body. */
export const MINING_RATES: Record<BodyType, { general: Record<Resource, number>; extractorRare: number }> = {
  rocky: { general: { metals: 25, volatiles: 0, rare: 0 }, extractorRare: 0 },
  belt: { general: { metals: 25, volatiles: 0, rare: 0.5 }, extractorRare: 2 },
  gas: { general: { metals: 0, volatiles: 20, rare: 0 }, extractorRare: 0 },
  icy: { general: { metals: 0, volatiles: 20, rare: 0 }, extractorRare: 0 },
  dwarf: { general: { metals: 10, volatiles: 5, rare: 1 }, extractorRare: 4 },
};

export const SCAN_TIME = { surface: 10 * MIN, deep: 30 * MIN } as const;
/** In-system travel time range by distance band. */
export const TRAVEL_TIME = { near: 10 * MIN, mid: 22 * MIN, far: 32 * MIN, veryFar: 40 * MIN } as const;

export interface BuildDef { cost: Cost; timeMs: number }

export const BUILDS = {
  operation: { cost: { metals: 80, volatiles: 20 }, timeMs: 30 * MIN },
  operationExpansion: { cost: { metals: 150, volatiles: 30 }, timeMs: 1 * HOUR },
  standaloneReactor: { cost: { metals: 150, volatiles: 60 }, timeMs: 1.5 * HOUR },
  generalDrone: { cost: { metals: 60, volatiles: 20 }, timeMs: 30 * MIN },
  extractorDrone: { cost: { metals: 120, volatiles: 40, rare: 5 }, timeMs: 1 * HOUR },
  droneBay2: { cost: { metals: 120, volatiles: 30 }, timeMs: 1 * HOUR },
  droneBay3: { cost: { metals: 250, volatiles: 60, rare: 5 }, timeMs: 2 * HOUR },
  cargo2: { cost: { metals: 200, volatiles: 40 }, timeMs: 1 * HOUR },
  cargo3: { cost: { metals: 500, volatiles: 100, rare: 10 }, timeMs: 3 * HOUR },
  reactor2: { cost: { metals: 180, volatiles: 60 }, timeMs: 1.5 * HOUR },
  reactor3: { cost: { metals: 400, volatiles: 120, rare: 15 }, timeMs: 3 * HOUR },
  sensors2: { cost: { metals: 150, volatiles: 30 }, timeMs: 1 * HOUR },
  sensors3: { cost: { metals: 300, volatiles: 60, rare: 15 }, timeMs: 2 * HOUR },
  fabricator2: { cost: { metals: 250, volatiles: 50, rare: 10 }, timeMs: 2 * HOUR },
  fabricator3: { cost: { metals: 500, volatiles: 100, rare: 25 }, timeMs: 4 * HOUR },
  computer2: { cost: { metals: 120, volatiles: 20, rare: 10 }, timeMs: 1 * HOUR },
  copyHull: { cost: { metals: 450 }, timeMs: 3 * HOUR },
  copySystems: { cost: { volatiles: 150, rare: 30 }, timeMs: 3 * HOUR },
  copyImprint: { cost: { rare: 30 }, timeMs: 2 * HOUR },
} as const satisfies Record<string, BuildDef>;

export type BuildId = keyof typeof BUILDS;

export const FRAMEJACK = { chargePerHour: 1, speed: 3, durationMs: 10 * MIN } as const;
