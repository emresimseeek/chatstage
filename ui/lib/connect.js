// Shared entry point so any view can open the Connect dialog over the current page.
import { VALID_CHANNELS, navigate } from './router.js';

let opener = null;

/** Registers the handler that renders the Connect dialog over the active view. */
export function registerConnectOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
}

/** Opens the Connect your application dialog, optionally preselecting a channel. */
export function openConnect(channel) {
  const ch = VALID_CHANNELS.includes(channel) ? channel : '';
  if (opener) {
    opener(ch);
    return;
  }
  navigate({ view: 'connect', parts: ch ? [ch] : [] });
}
