/* =========================================================
   TableBook — LAN պիլոտի API կլիենտ
   Այս ֆայլը էջին ավելացնում է միայն LAN սերվերը (server/tablebook_server.py)։
   GitHub Pages-ի դեմոյում այն չկա, և էջերն աշխատում են localStorage-ով։
   ========================================================= */
(function () {
  "use strict";
  if (!document.querySelector('meta[name="tablebook-backend"][content="lan"]')) return;

  // Պատասխան՝ { ok, status, data }․ ցանցային սխալի դեպքում status = 0
  function request(method, path, body, headers) {
    const opts = { method: method, credentials: "same-origin", headers: Object.assign({}, headers || {}) };
    if (method !== "GET") {
      opts.headers["Content-Type"] = "application/json";
      opts.headers["X-TableBook"] = "1"; // CSRF պաշտպանություն
      opts.body = JSON.stringify(body || {});
    }
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    }, function () {
      return { ok: false, status: 0, data: { error: "network" } };
    });
  }

  // Կրկնակի սեղմումներից պաշտպանող բանալի (idempotency key)
  function newKey() {
    const bytes = new Uint8Array(18);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  window.TableBookLAN = { enabled: true, request: request, newKey: newKey };
})();
