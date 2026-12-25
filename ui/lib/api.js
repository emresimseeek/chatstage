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
  health: () => request('GET', '/_sim/health'),
  listBusinesses: (ch) => request('GET', `/_sim/${enc(ch)}/businesses`),
  listContacts: (ch, cursor, limit = 100) => request('GET', `/_sim/${enc(ch)}/contacts${qs({ cursor, limit })}`),
  createContact: (ch, data) => request('POST', `/_sim/${enc(ch)}/contacts`, data),
  listChats: (ch, business, limit = 100) => request('GET', `/_sim/${enc(ch)}/chats/${enc(business)}${qs({ limit })}`),
  listMessages: (ch, business, contact, cursor, limit = 30) =>
    request('GET', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages${qs({ cursor, limit })}`),
  sendMessage: (ch, business, contact, payload) =>
    request('POST', `/_sim/${enc(ch)}/chats/${enc(business)}/${enc(contact)}/messages`, payload),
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
  getCallPermission: (business, contact) =>
    request('GET', `/_sim/calling/permissions/${enc(business)}/${enc(contact)}`),
  setCallPermission: (business, contact, state, until) =>
    request('POST', `/_sim/calling/permissions/${enc(business)}/${enc(contact)}`, { state, until }),

  // Webhooks & Faults
  listWebhooks: (limit = 200) => request('GET', `/_sim/webhooks${qs({ limit })}`),
  replayWebhook: (id) => request('POST', '/_sim/webhooks/replay', { id }),
  getFaults: () => request('GET', '/_sim/faults'),
  saveFaults: (state) => request('POST', '/_sim/faults', state),
};
