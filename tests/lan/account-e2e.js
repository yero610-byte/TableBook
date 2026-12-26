/* TableBook LAN — guest registration, login, profile and logout on a 375px phone (run by tests/lan/run_lan_tests.py). Synthetic data only. */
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

  const avatar = function () { return el("account-avatar"); };
  const profile = function (id) { return el("profile-" + id).textContent; };
  const onProfile = function () { return waitFor(function () { return page() === "/profile.html" && !el("profile-view").hidden; }, "profile page"); };
  const onLogin = function () { return waitFor(function () { return page() === "/login.html" && !el("login-form").hidden; }, "login page"); };
  const customer = function () { return fetch("/api/customer/me").then(function (r) { return r.json(); }).then(function (d) { return d.customer; }); };

  async function order() {
    if (!el("cart-form") || el("g-cart-btn").hidden) {
      (await waitFor(function () { return frame.contentDocument.querySelector('[data-add="caesar"]:not(:disabled)'); }, "dish")).click();
    }
    const before = (W().TableBookGuest._state().lanOrder || {}).number; // an earlier order may still be tracked
    el("g-cart-btn").click();
    el("cart-submit").click();
    return waitFor(function () {
      const placed = W().TableBookGuest._state().lanOrder;
      return !el("status-view").hidden && placed && placed.number !== before && placed;
    }, "order");
  }

  const staff = document.getElementById("staff");
  const sel = function (id) { return staff.contentDocument.getElementById(id); };
  const post = function (path, body) {
    return fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-TableBook": "1" }, body: JSON.stringify(body || {}) });
  };
  async function adminPage() {
    await post("/api/login", { username: cfg.admin.user, password: cfg.admin.pass });
    await load(staff, "/index.html");
    await waitFor(function () { return !sel("nav-users").hidden && !sel("guest-accounts-badge").hidden; }, "admin page");
    sel("nav-users").click();
  }
  const badge = function () { return sel("guest-accounts-badge").textContent; };

  async function run() {
    // OFF by default
    await load(frame, "/login.html");
    await waitFor(function () { return page() === "/menu.html" && W().TableBookGuest; }, "login page while off");
    check("while guest accounts are off the login page leads to the menu", true);
    check("while guest accounts are off the menu has no account links", !el("account-bar") && !frame.contentDocument.querySelector('a[href="login.html"], a[href="register.html"]'));
    await adminPage();
    check("the Admin sees the switch, off by default, with the made-up data warning", badge() === "Անջատված" &&
      sel("guest-accounts-text").textContent.indexOf("միայն հորինված տվյալներ") >= 0, badge());
    sel("guest-accounts-toggle").click();
    await waitFor(function () { return badge() === "Միացված"; }, "switched on");
    check("the Admin turns guest accounts on", true);
    await post("/api/logout");
    await load(staff, "about:blank");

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
    check("the page warns: no HTTPS, made-up data only", !el("account-http-note").hidden && el("account-http-note").textContent.indexOf("միայն հորինված տվյալներ") >= 0);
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
    check("registration redirects to the menu; the initials avatar replaces the links", bar() === "BԹ" && el("account-bar").children.length === 1, bar());
    const box = avatar().getBoundingClientRect();
    check("the avatar is a 44px circle inside the screen", box.width === 44 && box.height === 44 && box.right <= 375 &&
      W().getComputedStyle(avatar()).borderRadius === "50%", [box.width, box.height, box.right].join());
    check("the avatar names its target in Armenian", avatar().getAttribute("aria-label").indexOf("Իմ պրոֆիլը") === 0, avatar().getAttribute("aria-label"));
    fits("signed-in menu page");
    await waitFor(function () { return W().TableBookGuest._state().lanTable; }, "table");
    check("the QR table and the cart survive registration", W().TableBookGuest._state().lanTable.name === cfg.tableName && !el("g-cart-btn").hidden);
    check("the session cookie is invisible to scripts", W().document.cookie.indexOf("tb_customer") < 0, W().document.cookie);
    const second = await order();
    check("a signed-in guest can order", second.number === 2, second.number);

    // profile
    await load(frame, "/menu.html");
    await waitFor(avatar, "avatar after reload");
    check("the avatar stays after a reload", bar() === "BԹ", bar());
    avatar().click();
    await onProfile();
    check("the avatar opens «Իմ պրոֆիլը»", frame.contentDocument.querySelector("h1").textContent === "Իմ պրոֆիլը");
    const shown = ["firstName", "lastName", "email", "phone"].map(profile).join("|");
    check("the profile shows the guest's own four fields as plain text", shown === "<b>Անի</b>|Թեստյան|ani@example.com|+37491000000", shown);
    fits("profile page");
    W().location.reload();
    await new Promise(function (r) { frame.onload = function () { frame.onload = null; r(); }; });
    await onProfile();
    check("the profile survives a reload", profile("email") === "ani@example.com");

    // a customer session is not a staff session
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
    avatar().click();
    await onProfile();
    const realFetch = W().fetch;
    W().fetch = function () { return Promise.reject(new Error("offline")); };
    el("account-logout").click();
    await waitFor(function () { return !el("account-error").hidden; }, "logout error");
    W().fetch = realFetch;
    check("a logout that did not reach the server is reported, not faked", page() === "/profile.html" && !el("account-logout").disabled && !!(await customer()));
    el("account-logout").click();
    await onLogin();
    check("logout ends the session and opens the login page", (await customer()) === null);
    await load(frame, "/profile.html");
    await onLogin();
    check("the profile without a session redirects to login", true);
    await load(frame, "/menu.html");
    await onMenu();
    check("after logout the menu shows «Մուտք» and «Գրանցվել» again", bar() === "ՄուտքԳրանցվել" && !avatar(), bar());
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
    check("login redirects to the menu with the avatar", !!avatar() && bar() === "BԹ", bar());
    await waitFor(function () { return W().TableBookGuest._state().lanTable; }, "table after login");
    check("the QR table survives logout and login", true);

    // the session ends elsewhere while the profile is open
    avatar().click();
    await onProfile();
    await fetch("/api/customer/logout", { method: "POST", headers: { "Content-Type": "application/json", "X-TableBook": "1" }, body: "{}" });
    W().dispatchEvent(new (W().PageTransitionEvent)("pageshow", { persisted: true }));
    await onLogin();
    check("a profile restored with «Հետ» after logout goes to login", true);

    // the Admin turns the feature off while a guest is signed in
    fill({ email: "ani@example.com", password: PASS });
    submit();
    await onMenu();
    await adminPage();
    sel("guest-accounts-toggle").click();
    await waitFor(function () { return sel("confirm-modal").classList.contains("open"); }, "confirm");
    check("turning off asks for confirmation first", badge() === "Միացված" && !!(await customer()));
    sel("confirm-ok").click();
    await waitFor(function () { return badge() === "Անջատված"; }, "switched off");
    const refused = await fetch("/api/customer/me");
    check("turning off closes the guest's session and the customer API", refused.status === 403, refused.status);
    W().dispatchEvent(new (W().PageTransitionEvent)("pageshow", { persisted: true }));
    await waitFor(function () { return el("account-bar").hidden; }, "bar hidden");
    check("an open menu hides the account bar", true);
    await load(frame, "/menu.html");
    await waitFor(function () { return W().TableBookGuest._state().lanTable; }, "table while off");
    frame.contentDocument.querySelector('[data-add="lemonade"]').click(); // with an empty cart the button tracks the last order
    const third = await order();
    check("ordering from the QR code still works while accounts are off", third.number === 3, third.number);
  }

  run().catch(function (e) { check("finished without exceptions", false, e.message); }).then(function () {
    const failed = results.filter(function (r) { return !r.ok; }).length;
    return fetch("/__test/results", { method: "POST", headers: { "Content-Type": "application/json", "X-TableBook": "1" },
      body: JSON.stringify({ results: results, passed: results.length - failed, failed: failed }) });
  });
})();
