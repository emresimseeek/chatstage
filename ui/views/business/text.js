// Business Manager view strings helper (exact key parity between EN and TR).
import { getLang, t } from '../../i18n/index.js';
import { enBiz } from './i18n-en.js';
import { trBiz } from './i18n-tr.js';

const DICTS = { en: enBiz, tr: trBiz };

export function bt(key, vars) {
  const dict = DICTS[getLang()] || enBiz;
  let text = dict[key] ?? enBiz[key] ?? t(key, vars);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
