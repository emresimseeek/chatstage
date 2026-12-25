// Same-origin login gate and continuation page for the OAuth dialog in server mode.
// Preserves all dialog query parameters without relaxing SameSite=Strict or using inline scripts.
import { uiSecurityHeaders } from '../../core/access.ts';
import type { OutgoingResponse } from '../../core/types.ts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeRelativeUrl(raw: string): string {
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    return raw;
  }
  return '/dialog/oauth';
}

export function renderDialogGatePage(returnUrl: string, status = 401): OutgoingResponse {
  const safeTarget = sanitizeRelativeUrl(returnUrl);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to continue - chatstage</title>
<style>body{font-family:system-ui,sans-serif;background:#f1f0ec;color:#1a1917;margin:0;padding:32px;display:flex;justify-content:center;align-items:center;min-height:100vh;box-sizing:border-box}
main{width:100%;max-width:380px;background:#fbfbfa;border:1px solid #e1dfd8;border-radius:14px;padding:24px;box-sizing:border-box}
h1{font-size:18px;margin:0 0 6px}p{font-size:13px;color:#56534d;margin:0 0 16px;line-height:1.45}
label{display:block;font-size:12px;font-weight:600;color:#56534d;margin-bottom:6px}
input{width:100%;padding:9px 12px;border:1px solid #cfccc3;border-radius:6px;font-size:14px;box-sizing:border-box;margin-bottom:12px}
.actions{display:flex;gap:8px;flex-wrap:wrap}
button,.btn{display:inline-flex;align-items:center;justify-content:center;padding:9px 16px;border-radius:6px;border:1px solid #cfccc3;background:#f4f3ef;color:#1a1917;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none}
.primary{background:#0f766e;border-color:#0f766e;color:#fff}
.error{padding:8px 10px;border-radius:6px;background:#fcebe9;color:#b42318;font-size:12px;margin-bottom:12px}</style></head>
<body><main>
<h1>Sign in required</h1>
<p>Sign in to chatstage to continue to the OAuth authorization dialog. If you are already signed in, use Continue to send your session from this origin.</p>
<div id="gate-error" class="error" hidden></div>
<form id="gate-form" data-return="${escapeHtml(safeTarget)}">
<label for="gate-password">Password</label>
<input id="gate-password" type="password" autocomplete="current-password" required>
<div class="actions">
<button type="submit" class="primary">Sign in &amp; continue</button>
<a class="btn" href="${escapeHtml(safeTarget)}">Continue</a>
</div></form></main>
<script src="/oauth-gate.js" defer></script></body></html>`;
  return {
    status,
    body: null,
    raw: Buffer.from(html, 'utf8'),
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-store', ...uiSecurityHeaders() },
  };
}

export function renderGateScript(): OutgoingResponse {
  const js = `'use strict';
(function () {
  var form = document.getElementById('gate-form');
  var errBox = document.getElementById('gate-error');
  var pwInput = document.getElementById('gate-password');
  if (!form) return;
  var rawTarget = form.getAttribute('data-return') || '/dialog/oauth';
  var target = (rawTarget.charAt(0) === '/' && rawTarget.charAt(1) !== '/') ? rawTarget : '/dialog/oauth';
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (errBox) errBox.hidden = true;
    fetch('/_sim/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ password: pwInput ? pwInput.value : '' })
    }).then(function (res) {
      if (res.ok) {
        window.location.replace(target);
        return null;
      }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (errBox) {
          errBox.textContent = (data && data.error && data.error.message) || 'Sign-in failed';
          errBox.hidden = false;
        }
      });
    }).catch(function () {
      if (errBox) {
        errBox.textContent = 'Network error while signing in';
        errBox.hidden = false;
      }
    });
  });
})();
`;
  return {
    status: 200,
    body: null,
    raw: Buffer.from(js, 'utf8'),
    contentType: 'application/javascript; charset=utf-8',
    headers: { 'Cache-Control': 'no-store', ...uiSecurityHeaders() },
  };
}
