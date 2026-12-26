/* TableBook LAN — guest registration and login on a 375px phone (run by tests/lan/run_lan_tests.py). Synthetic data only. */
(function () {
  "use strict";
  const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const results = [];
  const frame = document.getElementById("phone");
  const W = function () { return frame.contentWindow; };
  const el = function (id) { return frame.contentDocument.getElementById(id); };
  const page = function () { return W().location.pathname; };
  const PASS = "synthetic-pass-1";

  function check(name, ok, detail) { results.push({ name: name, ok: !!ok, detail: ok ? "" : String(detail) }); }
  async function waitFor(fn, label) {
    const end = Date.now() + 15000;
    let last = "";
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (e) { last = " (" + e.message + ")"; }
      await new Promise(function (r) { setTimeout(r, 50); });
    }
    throw new Error("timeout: " + label + last);
  }
  function load(f, url) { return new Promise(function (r) { f.onload = function () { f.onload = null; r(); }; f.src = url; }); }
  function fits(name) {
    const root = frame.contentDocument.documentElement;
    check(name + " fits 375px without sideways scrolling", W().innerWidth === 375 && root.scrollWidth <= 375, root.scrollWidth);
  }
  function fill(values) { Object.keys(values).forEach(function (k) { el(k).value = values[k]; }); }
  const submit = function () { el("account-submit").click(); };
  const bar = function () { return el("account-bar").textContent; };
  const onMenu = function () { return waitFor(function () { return page() === "/menu.html" && el("account-bar").children.length; }, "menu page"); };
  const barLink = function (href) { frame.contentDocument.querySelector('#account-bar a[href="' + href + '"]').click(); };

  async function order() {
    if (!el("cart-form") || el("g-cart-btn").hidden) {
      (await waitFor(function () { return frame.contentDocument.querySelector('[data-add="caesar"]:not(:disabled)'); }, "dish")).click();
    }
    el("g-cart-btn").click();
    el("cart-submit").click();
    return waitFor(function () { return !el("status-view").hidden && W().TableBookGuest._state().lanOrder; }, "order");
  }

  async function run() {
    await load(frame, "/menu.html?t=" + encodeURIComponent(cfg.token));
    await onMenu();
    check("a guest without an account sees «Մուտք» and «Գրանցվել»", bar() === "ՄուտքԳրանցվել", bar());
    fits("menu page");
    const first = await order();
    check("ordering from the QR code works without an account", first.number === 1, first.number);

    // registration, starting with a dish in the cart
    el("status-new").click();
    frame.contentDocument.querySelector('[data-close-sheet]').click();
    frame.contentDocument.querySelector('[data-add="lemonade"]').click();
    barLink("register.html");
    await waitFor(function () { return page() === "/register.html" && !el("register-form").hidden; }, "register page");
    check("the page warns that the connection is not encrypted yet", el("register-form").textContent.indexOf("HTTPS") >= 0);
    fits("register page");
    submit();
    check("empty fields are reported one by one", frame.contentDocument.querySelectorAll(".g-field-error:not([hidden])").length === 5);
    fill({ firstName: "<b>Անի</b>", lastName: "Թեստյան", email: "ani@example", phone: "+374 91 000000", password: PASS });
    submit();
    await waitFor(function () { return !el("email-error").hidden; }, "server email error");
    check("the server's answer is shown next to the wrong field", el("email").getAttribute("aria-invalid") === "true" && el("phone-error").hidden);
    fits("register page with errors");
    el("email").value = "ani@example.com";
    submit();
    submit(); // double tap
    await onMenu();
    check("registration redirects to the menu with the guest's name", bar().indexOf("<b>Անի</b> Թեստյան") === 0 && !el("account-bar").querySelector("b"), bar());
    fits("signed-in menu page");
    await waitFor(function () { return W().TableBookGuest._state().lanTable; }, "table");
    check("the QR table and the cart survive registration", W().TableBookGuest._state().lanTable.name === cfg.tableName && !el("g-cart-btn").hidden);
    check("the session cookie is invisible to scripts", W().document.cookie.indexOf("tb_customer") < 0, W().document.cookie);
    const second = await order();
    check("a signed-in guest can order", second.number === 2, second.number);

    // a customer session is not a staff session
    const staff = document.getElementById("staff");
    await load(staff, "/index.html");
    await waitFor(function () { return !staff.contentDocument.getElementById("lan-login").hidden; }, "staff login");
    check("the staff page still asks a signed-in guest for staff login", true);
    const codes = await Promise.all(["/api/me", "/api/orders", "/api/reservations", "/api/users", "/api/tables"].map(function (p) {
      return fetch(p).then(function (r) { return r.status; });
    }));
    check("staff APIs refuse the guest's session", codes.join() === "401,401,401,401,401", codes.join());

    // logout, duplicate email, login
    await load(frame, "/register.html");
    await onMenu();
    check("a signed-in guest who opens the register page goes to the menu", true);
    el("account-logout").click();
    await waitFor(function () { return bar() === "ՄուտքԳրանցվել"; }, "logout");
    await load(frame, "/register.html");
    fill({ firstName: "Անի", lastName: "Թեստյան", email: "ANI@example.com", phone: "091000000", password: PASS });
    submit();
    await waitFor(function () { return !el("email-error").hidden; }, "duplicate");
    check("a second account with the same email is refused", el("email-error").textContent.indexOf("արդեն կա") >= 0 && page() === "/register.html");
    await load(frame, "/login.html");
    fits("login page");
    fill({ email: "ani@example.com", password: "wrong-pass" });
    submit();
    await waitFor(function () { return !el("account-error").hidden; }, "login error");
    check("a wrong password shows an Armenian error", el("account-error").textContent === "Սխալ էլ․ հասցե կամ գաղտնաբառ։", el("account-error").textContent);
    el("password").value = PASS;
    submit();
    await onMenu();
    check("login redirects to the menu with the guest's name", bar().indexOf("Թեստյան") > 0, bar());
    await waitFor(function () { return W().TableBookGuest._state().lanTable; }, "table after login");
    check("the QR table survives logout and login", true);
  }

  run().catch(function (e) { check("finished without exceptions", false, e.message); }).then(function () {
    const failed = results.filter(function (r) { return !r.ok; }).length;
    return fetch("/__test/results", { method: "POST", headers: { "Content-Type": "application/json", "X-TableBook": "1" },
      body: JSON.stringify({ results: results, passed: results.length - failed, failed: failed }) });
  });
})();
