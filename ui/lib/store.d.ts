export interface UiMessage {
  id: string;
  at: number;
  direction: 'in' | 'out';
  status?: string;
  text?: string;
  error?: { code: number; title: string };
}
export interface UiContact {
  id: string;
  name: string;
  handle?: string;
  picture?: string;
}
export interface UiChatSummary {
  contact: string;
  last_message?: { id: string; at: number } | null;
  unread?: number;
  window_open_until?: number | null;
}
export interface UiChatRow {
  contact: UiContact;
  lastMessage: { id: string; at: number } | null;
  unread: number;
  windowOpenUntil: number | null;
}
export interface UiMessageGroup {
  msg: UiMessage;
  isFirst: boolean;
  isLast: boolean;
  isMid: boolean;
  showDay: boolean;
}
export declare function upsertMessage(list: UiMessage[], incoming: UiMessage): UiMessage[];
export declare function applyStatusEvent(
  list: UiMessage[],
  ev: { id: string; status: string; error?: { code: number; title: string } },
): UiMessage[];
export declare function mergeChatsAndContacts(chats: UiChatSummary[], contacts: UiContact[]): UiChatRow[];
export declare function annotateMessageGroups(messages: UiMessage[]): UiMessageGroup[];
