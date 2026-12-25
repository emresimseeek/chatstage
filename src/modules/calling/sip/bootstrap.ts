// Wires SipMediaWsBridge, DefaultSipMediaFactory, and SipService together when CHATSTAGE_SIP_PORT is set.
import type { AccessController } from '../../../core/access.ts';
import { createLocalTls } from '../../../core/tls.ts';
import type { SimConfig, SimContext } from '../../../core/types.ts';
import type { WsUpgradeHandler } from '../../../core/websocket.ts';
import { DefaultSipMediaFactory } from './media/session.ts';
import { SipMediaWsBridge } from './media/ws-bridge.ts';
import { createSipService, type SipService } from './service.ts';
import { registerSipService } from './index.ts';

export async function startSipSubsystem(
  config: SimConfig,
  simContext: SimContext,
  access: AccessController,
  upgradeHandlers: WsUpgradeHandler[],
): Promise<{ sipService: SipService; sipPort: number; caPem: string }> {
  const sipWsBridge = new SipMediaWsBridge({ access, publicUrl: config.publicUrl });
  upgradeHandlers.push(sipWsBridge);
  const sipNames = [...new Set([...config.tlsNames, 'wa.meta.vc'])];
  const sipTls = createLocalTls(sipNames, config.caOutPath, Date.now(), config.dataDir);
  const mediaAddress = config.sipMediaAddress
    ?? (config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host);
  const mediaFactory = new DefaultSipMediaFactory({
    mediaAddress,
    ...(config.sipMediaPorts ? { portRange: { min: config.sipMediaPorts.start, max: config.sipMediaPorts.end } } : {}),
    onSessionCreated: (callId, session) => sipWsBridge.registerSession(callId, session),
    onSessionStopped: (callId) => sipWsBridge.removeSession(callId),
  });
  const sipService = createSipService(simContext, {
    tls: { certPem: sipTls.certPem, keyPem: sipTls.keyPem },
    mediaFactory,
  });
  registerSipService(simContext, sipService);
  const sipPort = await sipService.start();
  return { sipService, sipPort, caPem: sipTls.caPem };
}
