import { GameState } from '../sim/state';

const LIMIT = 5000;

/** Append a telemetry record (real time). Stays in the save; exported as JSON for playtest write-ups. */
export function record(state: GameState, kind: string, data: Record<string, unknown> = {}, nowReal = Date.now()): void {
  state.telemetry.push({ time: nowReal, kind, data: { ...data, sim: Math.round(state.clock.simTimeMs) } });
  if (state.telemetry.length > LIMIT) state.telemetry.splice(0, state.telemetry.length - LIMIT);
}

export function download(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
