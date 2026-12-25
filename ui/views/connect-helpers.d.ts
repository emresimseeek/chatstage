export interface ConnectValueItem {
  key: string;
  value: string;
  secret: boolean;
}

export interface ConnectChannelView {
  channel?: string;
  account?: { id: string; name: string } | null;
  connected?: boolean;
  last_delivery?: { at: number; http_status: number | null } | null;
  values?: ConnectValueItem[];
  callback_url?: string | null;
  verify_token?: string | null;
}

export interface ConnectResponseData {
  graph_url?: string | null;
  graph_http_url?: string | null;
  ca_url?: string | null;
  channels?: ConnectChannelView[];
}

export interface Step1Row {
  key: string;
  label: string;
  value: string;
  secret: boolean;
}

export const CHANNELS: readonly string[];
export const CHANNEL_META: Record<string, { badge: string; labelKey: string; object: string }>;
export function fieldLabel(key: string): string;
export function formatShortTime(tsMs: number): string;
export function describeChannelState(view: ConnectChannelView | null | undefined): { text: string; failing: boolean };
export function connectErrorText(err: { code?: string; status?: number; http_status?: number } | null | undefined): string;
export function buildStep1Rows(data: ConnectResponseData | null | undefined, channelView: ConnectChannelView | null | undefined): Step1Row[];
export function formatCopyAllText(rows: Step1Row[]): string;
export function maskSecretValue(raw: string): string;
