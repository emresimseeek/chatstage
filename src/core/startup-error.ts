// Plain-language startup checks and error formatting with actionable next steps.

export const MIN_NODE_MAJOR = 26;

export function checkNodeVersion(version = process.versions.node): void {
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) {
    throw new Error(
      `Node.js ${MIN_NODE_MAJOR} or newer is required (found v${version}). Install Node.js ${MIN_NODE_MAJOR} (see .nvmrc) or run with Docker.`,
    );
  }
}

export function formatStartupError(err: unknown, context: { dataDir?: string } = {}): string {
  const rec = err && typeof err === 'object' ? (err as NodeJS.ErrnoException & { port?: number }) : undefined;
  const code = rec?.code;
  const message = err instanceof Error ? err.message : String(err);

  if (code === 'EADDRINUSE') {
    const port = typeof rec?.port === 'number' ? ` ${rec.port}` : '';
    return `Port${port} is already in use. Stop the process using it, or set CHATSTAGE_HTTP_PORT / CHATSTAGE_HTTPS_PORT to a free port.`;
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    const dir = context.dataDir ?? 'data';
    return `Data folder "${dir}" is not writable (${code}). Check folder permissions (uid 1000 in Docker), or set CHATSTAGE_DATA to a writable folder.`;
  }
  return message;
}
