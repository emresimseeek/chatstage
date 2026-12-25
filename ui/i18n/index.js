// Lightweight i18n helper supporting English and Turkish.
import { en } from './en.js';
import { tr } from './tr.js';

export const DICTS = { en, tr };
const STORAGE_KEY = 'chatstage.lang';

let currentLang = 'en';
try {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  if (saved === 'en' || saved === 'tr') currentLang = saved;
} catch {
  // Ignore storage restrictions.
}

const listeners = new Set();

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (lang !== 'en' && lang !== 'tr') return;
  currentLang = lang;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, lang);
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
  } catch {
    // Ignore storage restrictions.
  }
  for (const fn of listeners) fn(lang);
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key, vars, lang = currentLang) {
  const dict = DICTS[lang] || en;
  let text = dict[key] ?? en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
