// Manages auto-generated server-mode password and control-key files in the data directory.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_SECRET_LENGTH, readSecretFile } from './access.ts';

function readExistingSecret(filePath: string, label: string): string {
  const value = readFileSync(filePath, 'utf8').replace(/\r?\n$/, '').trim();
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`${label} (${filePath}) must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  return value;
}

/**
 * Returns the secret from `configuredPath` when provided. Otherwise reads or generates
 * a strong secret file inside `dataDir` with mode 0600 (never logged or returned over HTTP).
 */
export function resolveServerSecret(
  configuredPath: string | undefined,
  envName: string,
  dataDir: string,
  filename: string,
): string {
  if (configuredPath) {
    const val = readSecretFile(configuredPath, envName, true);
    if (!val) throw new Error(`${envName} is required`);
    return val;
  }
  const target = join(dataDir, filename);
  try {
    return readExistingSecret(target, filename);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') throw err;
  }
  const generated = randomBytes(24).toString('base64url');
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(target, `${generated}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { chmodSync(target, 0o600); } catch { /* Windows ignores POSIX mode bits */ }
    return generated;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      return readExistingSecret(target, filename);
    }
    throw err;
  }
}
