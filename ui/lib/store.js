// Pure state merge/normalization helpers and lightweight pub/sub store.
export function createStore(initial) {
  let state = { ...initial };
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      state = typeof patch === 'function' ? patch(state) : { ...state, ...patch };
      for (const fn of listeners) fn(state);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export function sortMessagesAsc(list) {
  const byId = new Map();
  for (const m of list || []) {
    if (m && m.id) byId.set(m.id, m);
  }
  return [...byId.values()].sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.id).localeCompare(String(b.id)));
}

export function upsertMessage(list, incoming) {
  const next = list.slice();
  const idx = next.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) next[idx] = { ...next[idx], ...incoming };
  else next.push(incoming);
  return sortMessagesAsc(next);
}

export function applyStatusEvent(list, ev) {
  const idx = list.findIndex((m) => m.id === ev.id);
  if (idx < 0) return list;
  const next = list.slice();
  next[idx] = {
    ...next[idx],
    status: ev.status,
    error: ev.error ?? (ev.status === 'failed' ? next[idx].error : undefined),
  };
  return next;
}

export function mergeChatsAndContacts(chats, contacts) {
  const chatByContact = new Map();
  for (const c of chats || []) {
    if (c && c.contact) chatByContact.set(c.contact, c);
  }
  const rows = [];
  const seen = new Set();
  for (const c of chats || []) {
    if (!c || !c.contact) continue;
    const contactObj = (contacts || []).find((x) => x.id === c.contact) || {
      id: c.contact,
      name: c.contact,
      handle: c.contact,
      picture: '',
    };
    rows.push({
      contact: contactObj,
      lastMessage: c.last_message || null,
      unread: Number(c.unread) || 0,
      windowOpenUntil: c.window_open_until || null,
    });
    seen.add(c.contact);
  }
  for (const ct of contacts || []) {
    if (!ct || !ct.id || seen.has(ct.id)) continue;
    rows.push({
      contact: ct,
      lastMessage: null,
      unread: 0,
      windowOpenUntil: null,
    });
  }
  rows.sort((a, b) => (b.lastMessage?.at || 0) - (a.lastMessage?.at || 0));
  return rows;
}

export function unifiedChatKey(row) {
  return `${row?.channel || ''}:${row?.business?.id || ''}:${row?.contact?.id || ''}`;
}

export function mergeUnifiedChats(existing, incoming) {
  const byKey = new Map();
  for (const r of existing || []) {
    if (r && r.contact?.id) byKey.set(unifiedChatKey(r), r);
  }
  for (const r of incoming || []) {
    if (r && r.contact?.id) byKey.set(unifiedChatKey(r), r);
  }
  return [...byKey.values()];
}

export function sortUnifiedChats(rows, sortMode = 'last') {
  const list = (rows || []).slice();
  list.sort((a, b) => {
    if (sortMode === 'name') {
      const n = String(a.contact?.name || a.contact?.handle || '').localeCompare(
        String(b.contact?.name || b.contact?.handle || ''),
        undefined,
        { sensitivity: 'base' },
      );
      if (n !== 0) return n;
    } else if (sortMode === 'unread') {
      const au = Number(a.unread) > 0 ? 1 : 0;
      const bu = Number(b.unread) > 0 ? 1 : 0;
      if (bu !== au) return bu - au;
      if ((Number(b.unread) || 0) !== (Number(a.unread) || 0)) return (Number(b.unread) || 0) - (Number(a.unread) || 0);
    }
    const at = Number(a.last?.at) || 0;
    const bt = Number(b.last?.at) || 0;
    if (bt !== at) return bt - at;
    return String(a.contact?.name || '').localeCompare(String(b.contact?.name || ''), undefined, { sensitivity: 'base' });
  });
  return list;
}

const GROUP_WINDOW_MS = 60_000;

export function annotateMessageGroups(messages) {
  const result = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const prev = i > 0 ? messages[i - 1] : null;
    const next = i < messages.length - 1 ? messages[i + 1] : null;
    const samePrev = Boolean(
      prev &&
      prev.direction === msg.direction &&
      sameCalendarDay(prev.at, msg.at) &&
      Math.abs((msg.at || 0) - (prev.at || 0)) <= GROUP_WINDOW_MS,
    );
    const sameNext = Boolean(
      next &&
      next.direction === msg.direction &&
      sameCalendarDay(msg.at, next.at) &&
      Math.abs((next.at || 0) - (msg.at || 0)) <= GROUP_WINDOW_MS,
    );
    result.push({
      msg,
      isFirst: !samePrev,
      isLast: !sameNext,
      isMid: samePrev && sameNext,
      showDay: !prev || !sameCalendarDay(prev.at, msg.at),
    });
  }
  return result;
}

function sameCalendarDay(a, b) {
  const da = new Date(a || 0);
  const db = new Date(b || 0);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

