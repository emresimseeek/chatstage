// Standard Graph API response headers observed on the real API.
import { buildWwwAuthenticate, shouldSendWwwAuthenticate, type GraphError } from './errors.ts';
import type { IncomingRequest } from './types.ts';

const SIM_FB_REV = '1019000000';
const SIM_CONNECTION_QUALITY =
  'EXCELLENT; q=0.9, rtt=10, rtx=0, c=10, mss=1380, tbw=1000, tp=-1, tpl=-1, uplat=10, ullat=0';

export function buildBaseGraphHeaders(req: IncomingRequest, traceId: string): Record<string, string> {
  const version = req.version;
  const debugToken = Buffer.from(`sim-debug-${traceId}`, 'utf8').toString('base64');
  return {
    'facebook-api-version': version,
    'x-fb-request-id': traceId,
    'x-fb-trace-id': traceId,
    'x-fb-rev': SIM_FB_REV,
    'x-fb-debug': debugToken,
    'x-fb-connection-quality': SIM_CONNECTION_QUALITY,
    'x-fb-server-load': '10',
    'x-ad-api-version-warning': `The call has been auto-upgraded to ${version} as ${version} is the default version.`,
  };
}

export function applyErrorHeaders(headers: Record<string, string>, err: GraphError): void {
  if (shouldSendWwwAuthenticate(err)) {
    headers['www-authenticate'] = buildWwwAuthenticate(err);
  }
  // Observed on real API: bad-token parse error, invalid appsecret_proof and GraphBatchException omit facebook-api-version.
  if (
    err.errorType === 'GraphBatchException' ||
    (err.code === 190 && err.subcode === undefined && err.message.includes('Cannot parse access token')) ||
    (err.code === 100 && err.errorType === 'GraphMethodException' && err.message.includes('appsecret_proof'))
  ) {
    delete headers['facebook-api-version'];
  }
}
