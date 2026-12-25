// Explicit registry of active modules under src/modules/*.
// To add a module, create src/modules/<name>/index.ts and add one line here.
import adsModule from '../modules/ads/index.ts';
import audiencesModule from '../modules/audiences/index.ts';
import businessModule from '../modules/business/index.ts';
import callingModule from '../modules/calling/index.ts';
import catalogModule from '../modules/catalog/index.ts';
import conversionsModule from '../modules/conversions/index.ts';
import instagramModule from '../modules/instagram/index.ts';
import leadsModule from '../modules/leads/index.ts';
import loginModule from '../modules/login/index.ts';
import messengerCallsModule from '../modules/messenger-calls/index.ts';
import messengerModule from '../modules/messenger/index.ts';
import oauthModule from '../modules/oauth/index.ts';
import pagesModule from '../modules/pages/index.ts';
import whatsappModule from '../modules/whatsapp/index.ts';
import type { SimModule } from './types.ts';

export const MODULES: readonly SimModule[] = [
  audiencesModule,
  businessModule,
  callingModule,
  catalogModule,
  conversionsModule,
  instagramModule,
  leadsModule,
  oauthModule,
  loginModule,
  messengerCallsModule,
  messengerModule,
  pagesModule,
  whatsappModule,
  adsModule,
];
