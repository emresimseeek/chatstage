// Seed mode helpers shared by seed/index.ts and module seeders.
import type { SimContext } from '../src/core/types.ts';

export type SeedMode = 'full' | 'minimal';

export const SEED_MODE_OBJECT_ID = 'sim_seed_mode';

export function resolveSeedMode(raw?: string | null): SeedMode {
  const value = (raw ?? process.env.CHATSTAGE_SEED ?? 'full').trim().toLowerCase();
  return value === 'minimal' ? 'minimal' : 'full';
}

export function setSeedMode(ctx: SimContext, mode: SeedMode): void {
  const now = ctx.clock.nowMs();
  ctx.store.putObject({
    id: SEED_MODE_OBJECT_ID,
    type: 'SimSeedMode',
    fields: { id: SEED_MODE_OBJECT_ID, mode },
    created: now,
    updated: now,
    deleted: false,
  });
}

export function getSeedMode(ctx: SimContext): SeedMode {
  const obj = ctx.store.getObject(SEED_MODE_OBJECT_ID);
  if (obj?.fields.mode === 'minimal') return 'minimal';
  if (obj?.fields.mode === 'full') return 'full';
  return resolveSeedMode();
}

export function isMinimalSeed(ctx: SimContext): boolean {
  return getSeedMode(ctx) === 'minimal';
}
