// Minimal self-contained JavaScript SDK served at /sdk.js and /en_US/sdk.js.
// Supports FB.init, FB.login (including Embedded Signup popup & WA_EMBEDDED_SIGNUP events),
// FB.getLoginStatus, FB.getAuthResponse, FB.logout and FB.api.
// docs: facebook-login/web.md
// docs: business-messaging/whatsapp/embedded-signup/implementation.md
function buildSdkCoreSnippet(): string {
  return `  function buildDialogUrl(opts) {
    var params = new URLSearchParams();
    if (config.appId) params.set('client_id', String(config.appId));
    params.set('response_type', opts.response_type || 'code');
    params.set('display', 'popup');
    params.set('origin', global.location.origin);
    params.set('redirect_uri', opts.redirect_uri || (global.location.origin + '/'));
    if (opts.scope) params.set('scope', String(opts.scope));
    if (opts.state) params.set('state', String(opts.state));
    if (opts.config_id) params.set('config_id', String(opts.config_id));
    if (opts.auth_type) params.set('auth_type', String(opts.auth_type));
    if (opts.override_default_response_type) params.set('override_default_response_type', 'true');
    if (opts.extras) params.set('extras', JSON.stringify(opts.extras));
    var version = config.version ? '/' + config.version : '';
    return BASE_ORIGIN + version + '/dialog/oauth?' + params.toString();
  }

  function invokeCallback(cb, payload) {
    if (typeof cb === 'function') cb(payload);
  }`;
}

function buildSdkApiSnippet(): string {
  return `    api: function (path, arg1, arg2, arg3) {
      var method = 'GET';
      var params = {};
      var cb = null;
      if (typeof arg1 === 'function') {
        cb = arg1;
      } else if (typeof arg1 === 'string') {
        method = arg1.toUpperCase();
        if (typeof arg2 === 'function') cb = arg2;
        else { params = arg2 || {}; cb = arg3; }
      } else if (arg1 && typeof arg1 === 'object') {
        params = arg1;
        cb = typeof arg2 === 'function' ? arg2 : null;
      }
      var cleanPath = path.charAt(0) === '/' ? path : '/' + path;
      var version = config.version ? '/' + config.version : '';
      var url = new URL(BASE_ORIGIN + version + cleanPath);
      if (currentAuth && currentAuth.accessToken && !params.access_token) {
        url.searchParams.set('access_token', currentAuth.accessToken);
      }
      var fetchOpts = { method: method, headers: {} };
      if (method === 'GET' || method === 'DELETE') {
        Object.keys(params).forEach(function (k) { url.searchParams.set(k, String(params[k])); });
      } else {
        fetchOpts.headers['Content-Type'] = 'application/json';
        fetchOpts.body = JSON.stringify(params);
      }
      global.fetch(url.toString(), fetchOpts)
        .then(function (r) { return r.json(); })
        .then(function (json) { invokeCallback(cb, json); })
        .catch(function (err) { invokeCallback(cb, { error: { message: String(err) } }); });
    }`;
}

export function buildJsSdk(origin: string): string {
  const safeOrigin = JSON.stringify(origin);
  return `(function (global) {
  'use strict';
  var BASE_ORIGIN = ${safeOrigin};
  var config = { appId: null, version: 'v27.0' };
  var currentAuth = null;
  var currentStatus = 'unknown';
${buildSdkCoreSnippet()}
  var FB = {
    init: function (opts) {
      if (!opts || typeof opts !== 'object') return;
      config.appId = opts.appId || config.appId;
      config.version = opts.version || config.version;
    },
    getAuthResponse: function () { return currentAuth; },
    getLoginStatus: function (cb) { invokeCallback(cb, { status: currentStatus, authResponse: currentAuth }); },
    logout: function (cb) {
      currentAuth = null;
      currentStatus = 'unknown';
      invokeCallback(cb, { status: 'unknown', authResponse: null });
    },
    login: function (cb, opts) {
      var popup = global.open(buildDialogUrl(opts || {}), 'chatstage_oauth', 'width=560,height=720');
      var settled = false;
      function onMessage(event) {
        if (!event || !event.data) return;
        var data = event.data;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { return; } }
        if (data && data.type === 'CHATSTAGE_OAUTH_RESULT') {
          settled = true;
          global.removeEventListener('message', onMessage);
          currentAuth = data.authResponse || null;
          currentStatus = data.authResponse ? 'connected' : (data.status || 'not_authorized');
          invokeCallback(cb, { status: currentStatus, authResponse: currentAuth });
          if (popup && !popup.closed) popup.close();
        }
      }
      global.addEventListener('message', onMessage);
      if (!popup) {
        global.removeEventListener('message', onMessage);
        if (!settled) invokeCallback(cb, { status: 'unknown', authResponse: null });
      }
    },
${buildSdkApiSnippet()}
  };
  global.FB = FB;
  if (typeof global.fbAsyncInit === 'function') global.fbAsyncInit();
})(window);
`;
}
