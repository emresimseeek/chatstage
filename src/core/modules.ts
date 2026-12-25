// Explicit registry of active modules under src/modules/*.
// To add a module, create src/modules/<name>/index.ts and add one line here.
import loginModule from '../modules/login/index.ts';
import type { SimModule } from './types.ts';

export const MODULES: readonly SimModule[] = [
  loginModule,
];
