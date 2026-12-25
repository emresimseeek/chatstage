// Control API client talking exclusively to /_sim/*.
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(method, path, body) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = null; }
  }
  if (!res.ok) {
    if (res.status === 401 && path !== '/_sim/auth/login' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chatstage:unauthorized'));
    }
    const errObj = json && json.error ? json.error : {};
    throw new ApiError(
      res.status,
      typeof errObj.code === 'string' ? errObj.code : `http_${res.status}`,
      typeof errObj.message === 'string' ? errObj.message : `Request failed (${res.status})`,
    );
  }
  return json;
}

function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const enc = encodeURIComponent;

export const api = {
  authStatus: () => request('GET', '/_sim/auth/status'),
  login: (password) => request('POST', '/_sim/auth/login', { password }),
  logout: () => request('POST', '/_sim/auth/logout', {}),
  getSecrets: () => request('GET', '/_sim/secrets'),
  renewSecrets: () => request('POST', '/_sim/secrets/renew', {}),
  getClientConfig: () => request('GET', '/_sim/config'),
  createBackup: (name) => request('POST', '/_sim/backup', name ? { name } : {}),
  signMedia: (id, ttlSeconds = 300) => request('POST', `/_sim/media/${enc(id)}/sign`, { ttlSeconds }),
  health: () => request('GET', '/_sim/health'),
  listBusinesses: (ch) => request('GET', `/_sim/${enc(ch)}/businesses`),
  listContacts: (ch, cursor, limit = 100) => request('GET', `/_sim/${enc(ch)}/contacts${qs({ cursor, limit })}`),
  createContact: (ch, data) => request('POST', `/_sim/${enc(ch)}/contacts`, data),
  listChats: (ch, business, limit = 100) => request('GET', `/_sim/${enc(ch)}/chats/${enc(business)}${qs({ limit })}`),
  listUnifiedChats: ({ channel, q, cursor, limit = 30 } = {}) =>
    request('GET', `/_sim/chats${qs({ channel, q, cursor, limit })}`),
  listActivity: ({ channel, business, contact, cursor, limit = 40 } = {}) =>
    request('GET', `/_sim/activity${qs({ channel, business, contact, cursor, limit })}`),
  getConnect: (account) => request('GET', `/_sim/connect${qs({ account })}`),
  listMessages: (ch, business, contact, cursor, limit = 30) =>
    request('GET', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages${qs({ cursor, limit })}`),
  sendMessage: (ch, business, contact, payload) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages`, payload),
  sendPostback: (ch, business, contact, title, payload, referral) => {
    if (ch === 'messenger') {
      return request('POST', `/_sim/messenger/chats/${enc(business)}/${enc(contact)}/postback`, { title, payload, ...(referral ? { referral } : {}) });
    }
    return request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages`, {
      type: 'postback',
      text: title,
      postback_title: title,
      postback_payload: payload,
      ...(referral ? { referral } : {}),
    });
  },
  markRead: (ch, business, contact, messageId) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/read`, { message_id: messageId }),
  sendTyping: (ch, business, contact, on) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/typing`, { on }),
  react: (ch, business, contact, messageId, emoji) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/reactions`, { message_id: messageId, emoji }),
  editMessage: (ch, business, contact, id, text) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages/${enc(id)}/edit`, { text }),
  unsendMessage: (ch, business, contact, id) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages/${enc(id)}/unsend`, {}),
  setMessageStatus: (ch, id, status, errorCode) => {
    const body = errorCode !== undefined ? { status, error_code: errorCode } : { status };
    return request('POST', `/_sim/${enc(ch)}/messages/${enc(id)}/status`, body);
  },
  getSettings: (ch) => request('GET', `/_sim/${enc(ch)}/settings`),
  saveSettings: (ch, settings) => request('POST', `/_sim/${enc(ch)}/settings`, settings),

  // Calling API
  listCalls: (limit = 50) => request('GET', `/_sim/calling/calls${qs({ limit })}`),
  startCall: (business, contact, sdp) => request('POST', '/_sim/calling/calls', { business, contact, sdp }),
  answerCall: (id, sdp) => request('POST', `/_sim/calling/calls/${enc(id)}/answer`, { sdp }),
  declineCall: (id) => request('POST', `/_sim/calling/calls/${enc(id)}/decline`, {}),
  hangupCall: (id) => request('POST', `/_sim/calling/calls/${enc(id)}/hangup`, {}),
  tickCalls: () => request('POST', '/_sim/calling/calls/tick', {}),
  getCallPermission: (business, contact) =>
    request('GET', `/_sim/calling/permissions/${enc(business)}/${enc(contact)}`),
  setCallPermission: (business, contact, state, until, contextId) => {
    const body = { state, until };
    if (contextId) body.context_id = contextId;
    return request('POST', `/_sim/calling/permissions/${enc(business)}/${enc(contact)}`, body);
  },

  // Messenger Calling API
  startMessengerCall: (business, contact, video = false) =>
    request('POST', '/_sim/messenger-calls/calls', { business, contact, video: Boolean(video) }),
  listMessengerCalls: (params = {}) => request('GET', `/_sim/messenger-calls/calls${qs(params)}`),
  getMessengerCall: (id) => request('GET', `/_sim/messenger-calls/calls/${enc(id)}`),
  answerMessengerCallSdp: (id, requestId, sdp, sdpRenegotiation) => {
    const body = { request_id: requestId, sdp };
    if (sdpRenegotiation) body.sdp_renegotiation = sdpRenegotiation;
    return request('POST', `/_sim/messenger-calls/calls/${enc(id)}/answer-sdp`, body);
  },
  acceptMessengerCall: (id, sdpRenegotiation, video) => {
    const body = {};
    if (sdpRenegotiation) body.sdp_renegotiation = sdpRenegotiation;
    if (typeof video === 'boolean') body.video = video;
    return request('POST', `/_sim/messenger-calls/calls/${enc(id)}/accept`, body);
  },
  updateMessengerCallMedia: (id, sdpRenegotiation, video, muted) =>
    request('POST', `/_sim/messenger-calls/calls/${enc(id)}/media`, {
      sdp_renegotiation: sdpRenegotiation,
      video: Boolean(video),
      muted: Boolean(muted),
    }),
  declineMessengerCall: (id) => request('POST', `/_sim/messenger-calls/calls/${enc(id)}/decline`, {}),
  hangupMessengerCall: (id) => request('POST', `/_sim/messenger-calls/calls/${enc(id)}/hangup`, {}),
  tickMessengerCalls: () => request('POST', '/_sim/messenger-calls/calls/tick', {}),
  getMessengerCallState: (business, contact) =>
    request('GET', `/_sim/messenger-calls/state/${enc(business)}/${enc(contact)}`),
  setMessengerCallPermission: (business, contact, state, until, messageId) => {
    const body = { state };
    if (until !== undefined && until !== null) body.until = until;
    if (messageId) body.message_id = messageId;
    return request('POST', `/_sim/messenger-calls/permissions/${enc(business)}/${enc(contact)}`, body);
  },
  getMessengerCallSettings: (business) =>
    request('GET', `/_sim/messenger-calls/settings/${enc(business)}`),
  saveMessengerCallSettings: (business, patch) =>
    request('POST', `/_sim/messenger-calls/settings/${enc(business)}`, patch),
  getFlow: (idOrName) => request('GET', `/_sim/whatsapp/flows/${enc(idOrName)}`),
  exchangeFlow: (idOrName, payload) => request('POST', `/_sim/whatsapp/flows/${enc(idOrName)}/exchange`, payload),
  recordClick: (business, contact, id, url) =>
    request('POST', `/_sim/whatsapp/chats/${enc(business)}/${enc(contact)}/messages/${enc(id)}/click`, url ? { url } : {}),

  // Connect API
  getConnect: (account) => request('GET', `/_sim/connect${qs({ account })}`),
  connectChannel: (ch, payload) => request('POST', `/_sim/connect/${enc(ch)}`, payload),
  checkConnect: (ch, callbackUrl) => request('POST', `/_sim/connect/${enc(ch)}/check`, { callback_url: callbackUrl }),
  disconnectChannel: (ch, account) => request('DELETE', `/_sim/connect/${enc(ch)}${qs({ account })}`),

  // Webhooks & Faults
  listWebhooks: (limit = 200) => request('GET', `/_sim/webhooks${qs({ limit })}`),
  listSkippedWebhooks: (limit = 50) => request('GET', `/_sim/webhooks/skipped${qs({ limit })}`),
  diagnoseWebhook: (object, objectId, field = 'messages') =>
    request('GET', `/_sim/webhooks/diagnose${qs({ object, objectId, field })}`),
  replayWebhook: (id) => request('POST', '/_sim/webhooks/replay', { id }),
  getFaults: () => request('GET', '/_sim/faults'),
  saveFaults: (state) => request('POST', '/_sim/faults', state),
  getLimits: () => request('GET', '/_sim/limits'),
  saveLimits: (patch) => request('POST', '/_sim/limits', patch),
  exhaustLimit: (ruleKey, bucketKey) => request('POST', '/_sim/limits/exhaust', bucketKey ? { ruleKey, bucketKey } : { ruleKey }),
  resetLimits: (opts = {}) => request('POST', '/_sim/limits/reset', opts),

  // World & Ads / Leads / Conversions / Business controls
  world: () => request('GET', '/_sim/world'),
  adsReview: (adId, result, reason) =>
    request('POST', `/_sim/ads/review/${enc(adId)}`, reason ? { result, reason } : { result }),
  adsAdvance: (hours) => request('POST', '/_sim/ads/advance', { hours }),
  adsGetSettings: () => request('GET', '/_sim/ads/settings'),
  adsSaveSettings: (patch) => request('POST', '/_sim/ads/settings', patch),
  listLeadSubmissions: (formId, limit = 50) =>
    request('GET', `/_sim/leads/${enc(formId)}/submissions${qs({ limit })}`),
  submitLead: (formId, answers) =>
    request('POST', `/_sim/leads/${enc(formId)}/submit`, { answers }),
  listConversionEvents: (cursor, pixelId, limit = 40) =>
    request('GET', `/_sim/conversions/events${qs({ cursor, pixel_id: pixelId, limit })}`),
  listPortfolios: () => request('GET', '/_sim/business/portfolios'),
  setPortfolioVerification: (id, status) =>
    request('POST', `/_sim/business/portfolios/${enc(id)}/verification`, { status }),
  listRestrictions: () => request('GET', '/_sim/business/restrictions'),
  setRestriction: (body) => request('POST', '/_sim/business/restrictions', body),
  getBizApp: (id) => request('GET', `/_sim/business/apps/${enc(id)}`),
  listAgencyRequests: () => request('GET', '/_sim/business/agency-requests'),
  resolveAgencyRequest: (id, action) =>
    request('POST', `/_sim/business/agency-requests/${enc(id)}/resolve`, { action }),
  reviewTemplate: (id, status, reason) =>
    request('POST', `/_sim/whatsapp/templates/${enc(id)}/review`, { status, reason }),
  updateTemplateQuality: (id, quality_score) =>
    request('POST', `/_sim/whatsapp/templates/${enc(id)}/quality`, { quality_score }),
  updateTemplateCategory: (id, category) =>
    request('POST', `/_sim/whatsapp/templates/${enc(id)}/category`, { category }),
  setPhoneState: (id, patch) => request('POST', `/_sim/whatsapp/phones/${enc(id)}/state`, patch),
  setWabaState: (id, patch) => request('POST', `/_sim/whatsapp/accounts/${enc(id)}/state`, patch),
  setCallingRestriction: (business, type, reason) =>
    request('POST', `/_sim/calling/restrictions/${enc(business)}`, { type, reason }),
  clearCallingRestriction: (business, type) =>
    request('DELETE', `/_sim/calling/restrictions/${enc(business)}/${enc(type)}`),
};
