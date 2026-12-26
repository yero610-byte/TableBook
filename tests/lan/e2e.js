/* TableBook LAN pilot — browser end-to-end test (run by tests/lan/run_lan_tests.py).
   Guest phone (390px iframe) → server → kitchen board (iframe), on the real server.
   Configuration (random synthetic accounts and a table token) arrives in the URL #fragment. */
(function () {
  "use strict";

  const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const results = [];
  const logBox = document.getElementById("log");
  const guestFrame = document.getElementById("guest");
  const staffFrame = document.getElementById("staff");

  function log(text, fail) {
    const line = document.createElement("div");
    line.textContent = text;
    if (fail) line.className = "fail";
    logBox.appendChild(line);
  }
  function check(name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: ok ? "" : String(detail === undefined ? "" : detail) });
    log((ok ? "✓ " : "✗ ") + name + (ok ? "" : " — " + detail), !ok);
  }
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  async function waitFor(fn, timeout, label) {
    const end = Date.now() + (timeout || 10000);
    let last;
    while (Date.now() < end) {
      try { last = fn(); if (last) return last; } catch (e) { last = e; }
      await sleep(100);
    }
    throw new Error("timeout: " + (label || fn.toString().slice(0, 80)) + (last instanceof Error ? " (" + last.message + ")" : ""));
  }
  function load(frame, url) {
    return new Promise(function (resolve) {
      frame.onload = function () { frame.onload = null; resolve(frame.contentWindow); };
      frame.src = url;
    });
  }
  function reload(frame) {
    return new Promise(function (resolve) {
      frame.onload = function () { frame.onload = null; resolve(frame.contentWindow); };
      frame.contentWindow.location.reload();
    });
  }
  const G = function () { return guestFrame.contentWindow; };
  const S = function () { return staffFrame.contentWindow; };
  const gd = function () { return guestFrame.contentDocument; };
  const sd = function () { return staffFrame.contentDocument; };

  async function api(method, path, body, headers, opts) {
    const h = Object.assign({}, headers || {});
    if (method !== "GET") { h["Content-Type"] = "application/json"; h["X-TableBook"] = "1"; }
    const res = await fetch(path, Object.assign({ method: method, headers: h, credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body) }, opts || {}));
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, data: data };
  }
  function newKey() {
    const b = new Uint8Array(18);
    crypto.getRandomValues(b);
    return Array.from(b, function (x) { return x.toString(16).padStart(2, "0"); }).join("");
  }

  async function login(user, pass) {
    const doc = sd();
    await waitFor(function () { return doc.getElementById("lan-login") && !doc.getElementById("lan-login").hidden; }, 8000, "login overlay");
    doc.getElementById("lan-user").value = user;
    doc.getElementById("lan-pass").value = pass;
    doc.getElementById("lan-login-submit").click();
  }

  function kitchenTicket(number) {
    return Array.prototype.find.call(sd().querySelectorAll("#kitchen-board .ticket"), function (t) {
      return t.querySelector(".ticket-num").textContent === "#" + number;
    });
  }

  async function run() {
    /* ---------- 1. Unauthorized access ---------- */
    await api("POST", "/api/logout", {});
    check("anonymous GET /api/orders → 401", (await api("GET", "/api/orders")).status === 401);
    check("anonymous GET /api/menu → 401", (await api("GET", "/api/menu")).status === 401);
    check("anonymous PUT /api/menu → 401", (await api("PUT", "/api/menu", { menu: {}, revision: 1 })).status === 401);
    check("anonymous status change → 401", (await api("POST", "/api/orders/1/status", { from: "new", to: "preparing" })).status === 401);
    check("forged table token → 403", (await api("GET", "/api/guest/session", undefined, { "X-Table-Token": "Z".repeat(32) })).status === 403);
    check("order without table token → 403",
      (await api("POST", "/api/guest/orders", { items: [{ itemId: "caesar", qty: 1 }] }, { "Idempotency-Key": newKey() })).status === 403);
    check("order without X-TableBook header → 403", (await fetch("/api/guest/orders", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Table-Token": cfg.token, "Idempotency-Key": newKey() },
      body: JSON.stringify({ items: [{ itemId: "caesar", qty: 1 }] }) })).status === 403);

    /* ---------- 2. Staff page: login overlay, wrong password, kitchen login ---------- */
    await load(staffFrame, "/index.html");
    check("admin page runs in LAN mode", S().TableBookLAN && S().TableBookLAN.enabled === true);
    await login(cfg.kitchen.user, "wrong-password-0000");
    await waitFor(function () { return !sd().getElementById("lan-login-error").hidden; }, 8000, "login error");
    check("wrong password shows an error and keeps the overlay", !sd().getElementById("lan-login").hidden);
    check("no orders rendered before login", sd().querySelectorAll("#kitchen-board .ticket").length === 0);
    await login(cfg.kitchen.user, cfg.kitchen.pass);
    await waitFor(function () { return sd().getElementById("lan-login").hidden; }, 8000, "kitchen login");
    check("kitchen account lands on the kitchen board", sd().getElementById("view-kitchen").classList.contains("active"));
    check("kitchen account cannot see the menu editor nav",
      sd().querySelector('.nav-btn[data-view="menu"]').hidden === true);
    check("user chip shows the kitchen account", sd().getElementById("lan-user-name").textContent.indexOf(cfg.kitchen.user) === 0);
    check("demo banner relabelled to LAN pilot", sd().querySelector("#view-kitchen .demo-banner").textContent.indexOf("LAN պիլոտ") >= 0);

    /* ---------- 3. Guest phone opens the table QR link ---------- */
    await load(guestFrame, "/menu.html?t=" + encodeURIComponent(cfg.token));
    await waitFor(function () { return G().TableBookGuest._state().lanTable; }, 8000, "guest table session");
    check("guest sees its table from the QR token", gd().getElementById("g-table-pill").textContent === cfg.tableName);
    check("token removed from the address bar", G().location.search.indexOf("t=") < 0);
    check("guest page is in pilot mode, not demo", gd().querySelector(".g-demo").textContent.indexOf("Պիլոտ") >= 0);
    await waitFor(function () { return gd().querySelector('[data-add="caesar"]'); }, 8000, "menu cards");

    /* ---------- 4. Order with 5 rapid taps on "send" ---------- */
    gd().querySelector('[data-add="caesar"]').click();
    gd().querySelector('[data-add="caesar"]').click();
    gd().querySelector('[data-add="cappuccino"]').click();
    gd().getElementById("g-cart-btn").click();
    await waitFor(function () { return !gd().getElementById("cart-form").hidden; }, 4000, "cart form");
    gd().getElementById("cart-note").value = "E2E · առանց սոխի";
    const submit = gd().getElementById("cart-submit");
    for (let i = 0; i < 5; i++) submit.click();
    check("submit button is disabled while sending", submit.disabled === true);
    const order = await waitFor(function () { return G().TableBookGuest._state().lanOrder; }, 8000, "guest order");
    check("guest gets an order number and tracking id", order.number > 0 && order.tracking && !order.id);
    check("server computed the total (2×4800 + 1600)", order.total === 2 * 4800 + 1600, order.total);
    await waitFor(function () { return !gd().getElementById("status-view").hidden; }, 4000, "status view");
    check("guest status view shows the order", gd().getElementById("status-title").textContent === "Պատվեր #" + order.number);

    /* ---------- 5. Kitchen receives the order by polling ---------- */
    await waitFor(function () { return kitchenTicket(order.number); }, 10000, "kitchen ticket");
    const ticket = kitchenTicket(order.number);
    check("kitchen ticket is in the New column", ticket.closest(".kitchen-col").classList.contains("kitchen-new"));
    check("kitchen ticket shows the table and dishes",
      ticket.textContent.indexOf(cfg.tableName) >= 0 && ticket.textContent.indexOf("2×") >= 0 && ticket.textContent.indexOf("E2E") >= 0);
    const all = (await api("GET", "/api/orders")).data.orders.filter(function (o) { return o.tableName === cfg.tableName; });
    check("5 rapid taps created exactly one order", all.length === 1, all.length);
    check("orders are not kept in browser localStorage", S().localStorage.getItem("tablebook_orders") === null);
    check("new-order badge counts the order", sd().getElementById("nav-kitchen-badge").textContent === "1");

    /* ---------- 6. Status change on the kitchen board reaches the phone ---------- */
    const moveBtn = kitchenTicket(order.number).querySelector('[data-action="order-move"][data-dir="1"]');
    moveBtn.click();
    moveBtn.click(); // double tap: the second click must not skip a step
    await waitFor(function () { return kitchenTicket(order.number).closest(".kitchen-col").classList.contains("kitchen-preparing"); }, 6000, "moved");
    await sleep(500);
    const after = (await api("GET", "/api/orders")).data.orders.filter(function (o) { return o.number === order.number; })[0];
    check("double tap on the kitchen button moved the order one step only", after.status === "preparing", after.status);
    await waitFor(function () { return G().TableBookGuest._state().lanOrder.status === "preparing"; }, 8000, "guest status sync");
    await waitFor(function () { return gd().querySelector("#status-tracker .is-current"); }, 4000, "tracker");
    check("guest phone shows «Պատրաստվում է» as the current step",
      gd().querySelector("#status-tracker .is-current").textContent === "Պատրաստվում է");

    /* ---------- 7. Refresh persistence ---------- */
    await reload(guestFrame);
    await waitFor(function () { return G().TableBookGuest._state().lanOrder; }, 8000, "guest order after reload");
    check("guest reload keeps table and order (token in sessionStorage)",
      G().TableBookGuest._state().lanTable.name === cfg.tableName && G().TableBookGuest._state().lanOrder.number === order.number);
    check("guest track pill shows the live status", gd().getElementById("g-track-pill-text").textContent.indexOf("#" + order.number) === 0);
    await reload(staffFrame);
    await waitFor(function () { return kitchenTicket(order.number); }, 8000, "kitchen ticket after reload");
    check("staff reload keeps the session (no login prompt)", sd().getElementById("lan-login").hidden);
    check("order still «preparing» after reload", kitchenTicket(order.number).closest(".kitchen-col").classList.contains("kitchen-preparing"));

    /* ---------- 8. Parallel duplicate requests with the same idempotency key ---------- */
    const key = newKey();
    const body = { items: [{ itemId: "lemonade", qty: 1 }], note: "" };
    const parallel = await Promise.all([0, 1, 2, 3, 4].map(function () {
      return api("POST", "/api/guest/orders", body, { "X-Table-Token": cfg.token, "Idempotency-Key": key });
    }));
    const statuses = parallel.map(function (r) { return r.status; }).sort();
    check("parallel same-key requests: one 201, rest 200 replays", statuses.join(",") === "200,200,200,200,201", statuses.join(","));
    check("parallel same-key requests share one order number",
      new Set(parallel.map(function (r) { return r.data.order.number; })).size === 1);

    /* ---------- 9. Staff account: QR panel, menu availability sync ---------- */
    sd().querySelector('[data-action="lan-logout"]').click();
    await waitFor(function () { return !sd().getElementById("lan-login").hidden; }, 6000, "logout");
    check("logout returns to the login overlay", (await api("GET", "/api/me")).status === 401);
    await login(cfg.staff.user, cfg.staff.pass);
    await waitFor(function () { return sd().getElementById("lan-login").hidden; }, 8000, "staff login");
    S().switchView("settings");
    await waitFor(function () { return sd().querySelectorAll("#lan-qr-grid .lan-qr-card").length === 10; }, 8000, "QR cards");
    const img = sd().querySelector("#lan-qr-grid img");
    await waitFor(function () { return img.complete && img.naturalWidth > 0; }, 6000, "QR image");
    check("staff QR panel lists 10 tables with loaded QR images", img.naturalWidth > 0);
    check("QR links contain unguessable tokens", sd().querySelector(".lan-qr-url").value.indexOf("/menu.html?t=") > 0);

    S().switchView("menu");
    const toggle = await waitFor(function () { return sd().querySelector('[data-avail="bruschetta"]'); }, 6000, "availability toggle");
    toggle.click();
    await waitFor(function () { return S().AdminMenu._state().menu.items.some(function (i) { return i.id === "bruschetta" && !i.available; }); }, 6000, "saved");
    await reload(guestFrame);
    await waitFor(function () { return gd().querySelector('[data-dish="bruschetta"]'); }, 8000, "guest menu after reload");
    check("dish marked sold out by staff is unavailable on the phone",
      gd().querySelector('[data-dish="bruschetta"]').classList.contains("is-unavailable") &&
      gd().querySelector('[data-add="bruschetta"]').disabled);
    const sold = await api("POST", "/api/guest/orders", { items: [{ itemId: "bruschetta", qty: 1 }] },
      { "X-Table-Token": cfg.token, "Idempotency-Key": newKey() });
    check("server refuses the sold-out dish even if a client sends it", sold.status === 409 && sold.data.error === "unavailable");
    sd().querySelector('[data-avail="bruschetta"]').click();
    await waitFor(function () { return S().AdminMenu._state().menu.items.some(function (i) { return i.id === "bruschetta" && i.available; }); }, 6000, "restored");
    check("availability restored through the admin UI", true);

    /* ---------- 10. «Օգտատերեր» (Admin only) ---------- */
    check("manager does not see the «Օգտատերեր» page", sd().getElementById("nav-users").hidden === true);
    check("manager gets 403 from the users API", (await api("GET", "/api/users")).status === 403);
    await relogin(cfg.admin.user, cfg.admin.pass);
    await waitFor(function () { return !sd().getElementById("nav-users").hidden; }, 6000, "users nav");
    check("Admin sees «Օգտատերեր» in the sidebar", sd().getElementById("nav-users").textContent.indexOf("Օգտատերեր") >= 0);
    sd().getElementById("nav-users").click();
    await waitFor(function () { return sd().querySelectorAll("#users-list tbody tr").length >= 3; }, 15000, "users list");
    check("users page lists the accounts with roles",
      sd().getElementById("view-users").classList.contains("active") && sd().querySelector("#users-list").textContent.indexOf("@e2e-kitchen") >= 0);
    const selfRow = Array.prototype.find.call(sd().querySelectorAll("#users-list tbody tr"), function (tr) { return tr.textContent.indexOf("(դուք)") >= 0; });
    check("own row has no «Անջատել» button", selfRow && !selfRow.querySelector('[data-action="users-toggle"]'));

    await waitFor(function () { return !sd().getElementById("guest-accounts-badge").hidden; }, 6000, "guest accounts switch");
    check("LAN mode without HTTPS: guest accounts are off and cannot be turned on",
      sd().getElementById("guest-accounts-badge").textContent === "Անջատված" && sd().getElementById("guest-accounts-toggle").disabled &&
      sd().getElementById("guest-accounts-text").textContent.indexOf("HTTPS") >= 0);

    sd().querySelector('[data-action="users-add"]').click();
    await waitFor(function () { return sd().getElementById("user-modal").classList.contains("open"); }, 3000, "user modal");
    sd().getElementById("u-username").value = "e2e.waiter";
    sd().getElementById("u-display").value = "Մատուցող E2E";
    sd().getElementById("u-role").value = "waiter";
    const lanBanner = sd().getElementById("users-policy").textContent;
    check("LAN banner: any 4–12 characters, Admin included", lanBanner.indexOf("4–12") >= 0 && lanBanner.indexOf("Ադմին") >= 0);
    sd().getElementById("u-password").value = "abc";
    sd().getElementById("u-password2").value = "abc";
    sd().getElementById("user-submit").click();
    check("a 3-character password is refused in the form", sd().getElementById("user-error").textContent.indexOf("4") >= 0);
    sd().getElementById("u-password").value = "abcdefghijklm";
    sd().getElementById("u-password2").value = "abcdefghijklm";
    sd().getElementById("user-submit").click();
    check("a 13-character password is refused in the form", sd().getElementById("user-error").textContent.indexOf("12") >= 0);
    sd().querySelector('[data-action="users-generate"][data-target="u"]').click();
    const waiterPw = sd().getElementById("u-password").value;
    check("«Գեներացնել» fills a 12-character password",
      waiterPw.length === 12 && sd().getElementById("u-password2").value === waiterPw && /[A-Z]/.test(waiterPw) && /[0-9]/.test(waiterPw));
    sd().getElementById("user-submit").click();
    await waitFor(function () { return sd().querySelector("#users-list").textContent.indexOf("@e2e.waiter") >= 0; }, 15000, "new user row");
    check("new waiter appears with the Մատուցող role", rowOf("e2e.waiter").querySelector(".role-badge").textContent === "Մատուցող");

    sd().querySelector('[data-action="users-add"]').click();
    sd().getElementById("u-username").value = "E2E.Waiter";
    sd().querySelector('[data-action="users-generate"][data-target="u"]').click();
    sd().getElementById("user-submit").click();
    await waitFor(function () { return !sd().getElementById("user-error").hidden; }, 15000, "duplicate error");
    check("duplicate user name (any letter case) is refused", sd().getElementById("user-error").textContent.indexOf("զբաղված") >= 0);
    S().closeModal("user-modal");

    rowOf("e2e.waiter").querySelector('[data-action="users-password"]').click();
    await waitFor(function () { return sd().getElementById("password-modal").classList.contains("open"); }, 3000, "password modal");
    sd().querySelector('[data-action="users-generate"][data-target="p"]').click();
    const newPw = sd().getElementById("p-password").value;
    sd().getElementById("password-submit").click();
    await waitFor(function () { return !sd().getElementById("password-modal").classList.contains("open"); }, 15000, "password saved");
    check("password reset through the users page", newPw.length === 12 && newPw !== waiterPw);

    await relogin("e2e.waiter", newPw);
    check("waiter lands on «Պատվերներ»", sd().getElementById("view-orders").classList.contains("active"));
    check("waiter sees neither the menu editor nor «Օգտատերեր»",
      sd().querySelector('.nav-btn[data-view="menu"]').hidden && sd().getElementById("nav-users").hidden);
    check("waiter cannot read the users list", (await api("GET", "/api/users")).status === 403);

    await relogin(cfg.admin.user, cfg.admin.pass);
    sd().getElementById("nav-users").click();
    await waitFor(function () { return rowOf("e2e.waiter"); }, 15000, "users list again");
    rowOf("e2e.waiter").querySelector('[data-action="users-toggle"]').click();
    await waitFor(function () { return sd().getElementById("confirm-modal").classList.contains("open"); }, 3000, "confirm");
    sd().getElementById("confirm-ok").click();
    await waitFor(function () { return rowOf("e2e.waiter") && rowOf("e2e.waiter").classList.contains("is-inactive"); }, 15000, "deactivated");
    check("deactivated account is marked «Անջատված»", rowOf("e2e.waiter").textContent.indexOf("Անջատված") >= 0);
    sd().querySelector('[data-action="lan-logout"]').click();
    await login("e2e.waiter", newPw);
    await waitFor(function () { return !sd().getElementById("lan-login-error").hidden; }, 15000, "refused login");
    check("deactivated account cannot sign in", !sd().getElementById("lan-login").hidden);
  }

  function rowOf(username) {
    return Array.prototype.find.call(sd().querySelectorAll("#users-list tbody tr"), function (tr) {
      return tr.querySelector(".users-handle").textContent === "@" + username;
    });
  }

  async function relogin(user, pass) {
    if (sd().getElementById("lan-login").hidden) {
      sd().querySelector('[data-action="lan-logout"]').click();
      await waitFor(function () { return !sd().getElementById("lan-login").hidden; }, 6000, "logout before " + user);
    }
    await login(user, pass);
    await waitFor(function () { return sd().getElementById("lan-login").hidden; }, 8000, "login " + user);
  }

  async function finish(error) {
    if (error) check("E2E run finished without exceptions", false, error.message || error);
    const failed = results.filter(function (r) { return !r.ok; }).length;
    await api("POST", "/__test/results", { results: results, passed: results.length - failed, failed: failed });
    log("passed=" + (results.length - failed) + " failed=" + failed);
  }

  // Screenshot mode: kitchen logged in, a phone order moved to «preparing» (no assertions)
  async function shot() {
    document.getElementById("log").hidden = true;
    await load(staffFrame, "/index.html");
    await login(cfg.kitchen.user, cfg.kitchen.pass);
    await waitFor(function () { return sd().getElementById("lan-login").hidden; }, 8000);
    await load(guestFrame, "/menu.html?t=" + encodeURIComponent(cfg.token));
    await waitFor(function () { return gd().querySelector('[data-add="ribeye"]'); }, 8000);
    gd().querySelector('[data-add="ribeye"]').click();
    gd().querySelector('[data-add="red-wine"]').click();
    gd().querySelector('[data-add="red-wine"]').click();
    gd().getElementById("g-cart-btn").click();
    gd().getElementById("cart-note").value = "Medium rare";
    gd().getElementById("cart-submit").click();
    const order = await waitFor(function () { return G().TableBookGuest._state().lanOrder; }, 8000);
    await waitFor(function () { return kitchenTicket(order.number); }, 10000);
    kitchenTicket(order.number).querySelector('[data-action="order-move"][data-dir="1"]').click();
    await waitFor(function () { return G().TableBookGuest._state().lanOrder.status === "preparing"; }, 8000);
    document.title = "SHOT-READY";
  }

  // Screenshot mode for the «Օգտատերեր» page
  async function shotUsers() {
    document.getElementById("log").hidden = true;
    guestFrame.hidden = true;
    await load(staffFrame, "/index.html");
    await login(cfg.admin.user, cfg.admin.pass);
    await waitFor(function () { return !sd().getElementById("nav-users").hidden; }, 8000);
    sd().getElementById("nav-users").click();
    await waitFor(function () { return sd().querySelectorAll("#users-list tbody tr").length >= 3; }, 8000);
    document.title = "SHOT-READY";
  }

  // Explicit local demo mode: any 1-12 character passwords, for every role
  async function demoRun() {
    guestFrame.hidden = true;
    await load(staffFrame, "/index.html");
    await login(cfg.admin.user, cfg.admin.pass);
    await waitFor(function () { return sd().getElementById("lan-login").hidden; }, 8000, "demo admin login");
    check("demo Admin signs in with a 1-character password", (await api("GET", "/api/me")).data.user.role === "admin");
    check("user chip shows «ԴԵՄՈ»", sd().getElementById("lan-user-name").textContent.indexOf("ԴԵՄՈ") >= 0);
    sd().getElementById("nav-users").click();
    await waitFor(function () { return sd().querySelectorAll("#users-list tbody tr").length >= 1; }, 15000, "users list");
    const banner = sd().getElementById("users-policy").textContent;
    check("users page explains the demo rule (1–12, no complexity)", banner.indexOf("Դեմո ռեժիմ") >= 0 && banner.indexOf("1–12") >= 0);

    sd().querySelector('[data-action="users-add"]').click();
    sd().getElementById("u-username").value = "demo.cook";
    sd().getElementById("u-role").value = "kitchen";
    sd().getElementById("u-password").value = "abcdefghijklm";
    sd().getElementById("u-password2").value = "abcdefghijklm";
    sd().getElementById("user-submit").click();
    check("13 characters are refused in demo mode", !sd().getElementById("user-error").hidden &&
      sd().getElementById("user-error").textContent.indexOf("12") >= 0);
    sd().querySelector('[data-action="users-generate"][data-target="u"]').click();
    check("generated demo password fits the 12-character limit", sd().getElementById("u-password").value.length === 12);
    sd().getElementById("u-password").value = "k";
    sd().getElementById("u-password2").value = "k";
    sd().getElementById("user-submit").click();
    await waitFor(function () { return sd().querySelector("#users-list").textContent.indexOf("@demo.cook") >= 0; }, 15000, "demo user row");
    check("Admin creates a Kitchen account with the password «k»", true);

    sd().querySelector('[data-action="users-add"]').click();
    sd().getElementById("u-username").value = "demo.boss";
    sd().getElementById("u-role").value = "admin";
    sd().getElementById("u-password").value = "password";
    sd().getElementById("u-password2").value = "password";
    sd().getElementById("user-submit").click();
    await waitFor(function () { return sd().querySelector("#users-list").textContent.indexOf("@demo.boss") >= 0; }, 15000, "demo admin row");
    check("a second Admin with «password» is accepted (no complexity rules)", true);

    await relogin("demo.cook", "k");
    check("kitchen demo account signs in and lands on the kitchen board", sd().getElementById("view-kitchen").classList.contains("active"));
    check("role permissions still apply in demo mode", (await api("GET", "/api/users")).status === 403 &&
      (await api("GET", "/api/tables")).status === 403);
  }

  if (cfg.mode === "shot") shot();
  else if (cfg.mode === "demo") demoRun().then(function () { return finish(); }, finish);
  else if (cfg.mode === "users-shot") shotUsers();
  else run().then(function () { return finish(); }, finish);
})();
