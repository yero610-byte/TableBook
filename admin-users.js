/* =========================================================
   TableBook — «Օգտատերեր» (LAN պիլոտ, միայն Ադմին)

   Հաշիվների ստեղծում, խմբագրում, անջատում, գաղտնաբառի
   վերականգնում և դերեր՝ Ադմին, Մենեջեր, Մատուցող, Խոհանոց։
   Այս ֆայլը միացնում է միայն LAN սերվերը (GitHub Pages դեմոյում չկա)։
   Բոլոր իրավունքները ստուգվում են սերվերում․ այստեղ միայն ինտերֆեյսն է։
   ========================================================= */
(function () {
  "use strict";

  const LAN = window.TableBookLAN || null;
  if (!LAN || !window.AdminMenu) return;

  const ROLES = [
    { id: "admin", label: "Ադմին", desc: "Ամեն ինչ, ներառյալ «Օգտատերեր» էջը" },
    { id: "manager", label: "Մենեջեր", desc: "Ամրագրումներ, սեղաններ և ժամեր, մենյու, QR կոդեր, պատվերներ, խոհանոց" },
    { id: "waiter", label: "Մատուցող", desc: "Ամրագրումներ, պատվերներ և դրանց կարգավիճակը" },
    { id: "kitchen", label: "Խոհանոց", desc: "Խոհանոցի տախտակ և պատվերների կարգավիճակը" }
  ];
  const ROLE_LABEL = {};
  ROLES.forEach(function (r) { ROLE_LABEL[r.id] = r.label; });
  const PW_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

  let me = null;
  let mode = "real";          // real (LAN) | internet | test | demo (սերվերից)
  let policy = null;
  let users = [];
  let guestAccounts = null;   // { enabled, connection } սերվերից
  let editingId = null;   // null = նոր օգտատեր
  let resetId = null;
  let busy = false;

  const $ = function (id) { return document.getElementById(id); };
  const esc = function (t) { return window.escapeHtml ? window.escapeHtml(t) : String(t); };

  /* ---------- Կառուցվածք (կողային մենյու, էջ, պատուհաններ) ---------- */

  function build() {
    const nav = document.querySelector(".sidebar nav") || document.querySelector("nav");
    const group = document.createElement("p");
    group.className = "nav-group";
    group.id = "nav-admin-group";
    group.textContent = "Ադմինիստրացիա";
    group.hidden = true;
    const btn = document.createElement("button");
    btn.className = "nav-btn";
    btn.dataset.view = "users";
    btn.id = "nav-users";
    btn.hidden = true;
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/>' +
      '<path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/></svg><span>Օգտատերեր</span>';
    nav.appendChild(group);
    nav.appendChild(btn);

    const view = document.createElement("section");
    view.className = "view";
    view.id = "view-users";
    view.setAttribute("aria-labelledby", "users-title");
    view.innerHTML =
      '<div class="page-head"><div><span class="eyebrow">Ադմինիստրացիա</span><h1 id="users-title">Օգտատերեր</h1>' +
      '<p class="muted" id="users-summary"></p></div>' +
      '<button class="btn btn-primary" data-action="users-add">+ Նոր օգտատեր</button></div>' +
      '<div class="demo-banner lan-banner" id="users-policy" role="note"></div>' +
      '<div class="users-list" id="users-list" aria-live="polite"></div>' +
      '<article class="panel guest-accounts" aria-labelledby="guest-accounts-title"><div class="panel-head">' +
      '<h2 id="guest-accounts-title">Հյուրերի հաշիվներ <span class="badge" id="guest-accounts-badge" hidden></span></h2>' +
      '<button class="btn-sm" id="guest-accounts-toggle" data-action="guest-accounts-toggle" disabled>Միացնել</button></div>' +
      '<p class="muted small" id="guest-accounts-text" aria-live="polite"></p></article>' +
      '<article class="panel users-roles"><h2>Դերեր և իրավունքներ</h2><dl class="users-roles-list">' +
      ROLES.map(function (r) {
        return '<div><dt><span class="role-badge role-' + r.id + '">' + r.label + "</span></dt><dd>" + r.desc + "</dd></div>";
      }).join("") +
      '</dl><p class="muted small">Իրավունքները ստուգվում են սերվերում։ Դերը փոխելիս, հաշիվն անջատելիս կամ գաղտնաբառը ' +
      "վերականգնելիս օգտատիրոջ բաց սեսիաները փակվում են։ Հաշիվները չեն ջնջվում՝ պատվերների պատմությունը պահպանելու համար․ " +
      "օգտագործեք «Անջատել»։</p></article>";
    document.querySelector("main").appendChild(view);

    const roleOptions = ROLES.map(function (r) { return '<option value="' + r.id + '">' + r.label + " — " + r.desc + "</option>"; }).join("");
    const modals = document.createElement("div");
    modals.innerHTML =
      '<div class="modal-overlay" id="user-modal"><div class="modal modal-xs" role="dialog" aria-modal="true" aria-labelledby="user-modal-title">' +
      '<div class="modal-header"><h2 id="user-modal-title">Նոր օգտատեր</h2><button class="icon-btn" data-close-modal aria-label="Փակել">✕</button></div>' +
      '<form id="user-form" novalidate autocomplete="off">' +
      '<label class="field"><span>Օգտանուն *</span><input type="text" id="u-username" maxlength="32" autocapitalize="none" ' +
      'spellcheck="false" autocomplete="off" placeholder="օր.՝ anna"><small class="muted">3–32 նիշ․ լատինատառեր, թվեր, «.», «_», «-»</small></label>' +
      '<label class="field"><span>Անուն (ցուցադրվող)</span><input type="text" id="u-display" maxlength="60" placeholder="օր.՝ Աննա Հակոբյան"></label>' +
      '<label class="field"><span>Դեր *</span><select id="u-role">' + roleOptions + "</select>" +
      '<small class="muted" id="u-role-hint" hidden>Դուք չեք կարող փոխել ձեր սեփական դերը։</small></label>' +
      '<div id="u-password-block">' + passwordFields("u") + "</div>" +
      '<div class="form-error" id="user-error" role="alert" hidden></div>' +
      '<div class="modal-footer"><button type="button" class="btn btn-ghost" data-close-modal>Փակել</button>' +
      '<button type="submit" class="btn btn-primary" id="user-submit">Պահպանել</button></div></form></div></div>' +

      '<div class="modal-overlay" id="password-modal"><div class="modal modal-xs" role="dialog" aria-modal="true" aria-labelledby="password-modal-title">' +
      '<div class="modal-header"><h2 id="password-modal-title">Նոր գաղտնաբառ</h2><button class="icon-btn" data-close-modal aria-label="Փակել">✕</button></div>' +
      '<form id="password-form" novalidate autocomplete="off"><p class="muted small" id="p-for"></p>' + passwordFields("p") +
      '<p class="muted small">Պահպանելուց հետո օգտատիրոջ բոլոր բաց սեսիաները կփակվեն, և նա պետք է մուտք գործի նոր գաղտնաբառով։</p>' +
      '<div class="form-error" id="password-error" role="alert" hidden></div>' +
      '<div class="modal-footer"><button type="button" class="btn btn-ghost" data-close-modal>Փակել</button>' +
      '<button type="submit" class="btn btn-primary" id="password-submit">Փոխել գաղտնաբառը</button></div></form></div></div>';
    while (modals.firstChild) document.body.appendChild(modals.firstChild);

    $("user-form").addEventListener("submit", submitUser);
    $("password-form").addEventListener("submit", submitPassword);
    btn.addEventListener("click", load);
  }

  function passwordFields(prefix) {
    return '<label class="field"><span>Գաղտնաբառ *</span><div class="pw-row">' +
      '<input type="password" id="' + prefix + '-password" maxlength="128" autocomplete="new-password">' +
      '<button type="button" class="btn-sm" data-action="users-generate" data-target="' + prefix + '">Գեներացնել</button></div>' +
      '<small class="muted pw-hint"></small></label>' +
      '<label class="field"><span>Կրկնեք գաղտնաբառը *</span><input type="password" id="' + prefix + '-password2" maxlength="128" ' +
      'autocomplete="new-password"></label>';
  }

  /* ---------- Սեսիա ---------- */

  document.addEventListener("tablebook:session", function (event) {
    me = event.detail.user;
    mode = event.detail.mode || "real";
    const admin = !!(me && me.permissions && me.permissions.indexOf("users") >= 0);
    $("nav-admin-group").hidden = !admin;
    $("nav-users").hidden = !admin;
    if (!admin) {
      users = [];
      $("users-list").innerHTML = "";
      ["user-modal", "password-modal"].forEach(function (id) { if ($(id).classList.contains("open")) window.closeModal(id); });
      if ($("view-users").classList.contains("active")) window.switchView("dashboard");
      return;
    }
    renderPolicy();
    load();
  });

  /* ---------- Հյուրերի հաշիվներ (միացված / անջատված) ---------- */

  function loadGuestAccounts() {
    const who = me;
    return LAN.request("GET", "/api/settings/guest-accounts").then(function (res) {
      if (me !== who) return;
      if (!res.ok) { apiError(res); return; }
      guestAccounts = res.data;
      renderGuestAccounts();
    });
  }

  function renderGuestAccounts() {
    const on = guestAccounts.enabled;
    const link = guestAccounts.connection; // "https" | "http-test" | null
    $("guest-accounts-badge").hidden = false;
    $("guest-accounts-badge").className = "badge " + (on ? "badge-free" : "badge-cancelled");
    $("guest-accounts-badge").textContent = on ? "Միացված" : "Անջատված";
    $("guest-accounts-toggle").textContent = on ? "Անջատել" : "Միացնել";
    $("guest-accounts-toggle").className = "btn-sm " + (on ? "warn" : "success");
    $("guest-accounts-toggle").disabled = !on && !link;
    $("guest-accounts-text").textContent =
      (!link ? "Անհրաժեշտ է HTTPS կապ։ Առանց դրա հյուրերը չեն կարող գրանցվել կամ մուտք գործել։ "
        : link === "http-test" ? "Տեղական փորձարկում առանց HTTPS․ օգտագործեք միայն հորինված տվյալներ։ "
        : on ? "Հյուրերը կարող են գրանցվել և մուտք գործել մենյուի էջից։ " : "Հյուրերը չեն տեսնում գրանցման և մուտքի հղումները։ ") +
      "QR կոդով պատվերն աշխատում է միշտ՝ առանց հաշվի։";
  }

  function toggleGuestAccounts() {
    if (!guestAccounts) return;
    const on = !guestAccounts.enabled;
    const send = function () {
      $("guest-accounts-toggle").disabled = true;
      LAN.request("PUT", "/api/settings/guest-accounts", { enabled: on }).then(function (res) {
        if (!res.ok) { renderGuestAccounts(); apiError(res); return; }
        guestAccounts = res.data;
        renderGuestAccounts();
        window.showToast(on ? "Հյուրերի հաշիվները միացվեցին" : "Հյուրերի հաշիվներն անջատվեցին" +
          (res.data.closedSessions ? "․ փակվեց " + res.data.closedSessions + " սեսիա" : ""));
      });
    };
    if (on) { send(); return; }
    window.askConfirm("Անջատե՞լ հյուրերի հաշիվները", "Մուտք գործած բոլոր հյուրերը դուրս կգան, իսկ գրանցումն ու մուտքը կթաքցվեն։ " +
      "Հաշիվները չեն ջնջվում, և QR կոդով պատվերները կշարունակեն աշխատել։", "Այո, անջատել", send);
  }

  /* ---------- Տվյալներ ---------- */

  function load() {
    if (!me) return Promise.resolve();
    const who = me;
    loadGuestAccounts();
    return LAN.request("GET", "/api/users").then(function (res) {
      if (me !== who) return; // ելքից հետո եկած ուշացած պատասխանը չպետք է վերաբեռնի էջը և ընդհատի նոր մուտքը
      if (!res.ok) { apiError(res); return; }
      users = res.data.users;
      policy = res.data.policy;
      mode = policy.mode || (policy.testMode ? "test" : "real");
      renderPolicy();
      render();
    });
  }

  function apiError(res, box) {
    const msg = res.status === 0 ? "Կապ չկա սերվերի հետ։"
      : res.status === 401 ? "Սեսիան ավարտվել է։ Մուտք գործեք կրկին։"
      : res.status === 403 ? "Այս հաշիվը չունի նման իրավունք։"
      : (res.data && res.data.message) || "Սխալ սերվերում։";
    if (box) { box.textContent = msg; box.hidden = false; } else window.showToast(msg, "error");
    if (res.status === 401) window.location.reload();
  }

  /* ---------- Ցուցադրում ---------- */

  // Սահմանները գալիս են սերվերից (policy)․ սերվերը միշտ նորից է ստուգում
  function limits() {
    if (policy) return { min: policy.minLength, max: policy.maxLength };
    return mode === "demo" ? { min: 1, max: 12 } : mode === "test" ? { min: 1, max: 20 } :
      mode === "internet" ? { min: 12, max: 128 } : { min: 4, max: 12 };
  }

  function policyText() {
    const l = limits();
    if (mode === "demo") return "Դեմո ռեժիմ․ ցանկացած 1–" + l.max + " նիշ, առանց բարդության պահանջների։";
    if (mode === "test") return "Թեստային ռեժիմ․ ցանկացած 1–" + l.max + " նիշ։";
    if (mode !== "internet") return "Ցանկացած " + l.min + "–" + l.max + " նիշ՝ առանց բարդության պահանջների (բոլոր դերերի համար)։";
    return "Առնվազն " + l.min + " նիշ, առնվազն 3 տեսակ՝ փոքրատառ, մեծատառ, թիվ, նշան։ Չպետք է պարունակի օգտանունը։";
  }

  function renderPolicy() {
    const relaxed = mode === "test" || mode === "demo";
    $("users-policy").classList.toggle("users-test-mode", relaxed);
    $("users-policy").innerHTML = mode === "demo"
      ? "<strong>Դեմո ռեժիմ</strong><span>Տեղական ցուցադրական սերվեր՝ առանձին դեմո տվյալներով, հասանելի միայն այս համակարգչից։ " +
        "Գաղտնաբառը՝ ցանկացած 1–" + limits().max + " նիշ բոլոր դերերի համար (ներառյալ Ադմին)։ Գաղտնաբառերը, միևնույն է, " +
        "պահվում են հեշով, իսկ մուտքի փորձերը սահմանափակված են։ Իրական աշխատանքի համար մի օգտագործեք։</span>"
      : mode === "test"
      ? "<strong>Թեստային ռեժիմ</strong><span>Մեկուսացված փորձարկման սերվեր (առանձին տվյալներ, միայն այս համակարգչից)։ " +
        "Գաղտնաբառը՝ 1–" + limits().max + " նիշ։ Հիմնական LAN ռեժիմում՝ 4–12 նիշ, ինտերնետում՝ ուժեղ գաղտնաբառեր։</span>"
      : mode === "internet"
      ? "<strong>Գաղտնաբառի կանոններ (ինտերնետ)</strong><span>" + policyText() +
        " Գաղտնաբառերը պահվում են միայն հեշով (PBKDF2) և ոչ ոքի չեն ցուցադրվում։</span>"
      : "<strong>Գաղտնաբառի կանոններ (LAN)</strong><span>" + policyText() +
        " Ներառյալ Ադմինը։ Սերվերը հասանելի է միայն ռեստորանի տեղական ցանցից։ Գաղտնաբառերը պահվում են միայն հեշով (PBKDF2)," +
        " իսկ սխալ փորձերը սահմանափակված են։ Ինտերնետի համար գործում են ուժեղ գաղտնաբառի կանոններ։</span>";
    document.querySelectorAll(".pw-hint").forEach(function (el) { el.textContent = policyText(); });
  }

  function formatTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    const p = function (n) { return String(n).padStart(2, "0"); };
    return p(d.getDate()) + "." + p(d.getMonth() + 1) + "." + d.getFullYear() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function render() {
    const active = users.filter(function (u) { return u.active; }).length;
    $("users-summary").textContent = users.length + " հաշիվ · " + active + " ակտիվ";
    $("users-list").innerHTML = '<table class="users-table"><thead><tr><th>Օգտատեր</th><th>Դեր</th><th>Կարգավիճակ</th>' +
      "<th>Վերջին մուտք</th><th><span class=\"sr-only\">Գործողություններ</span></th></tr></thead><tbody>" +
      users.map(function (u) {
        return '<tr class="' + (u.active ? "" : "is-inactive") + '" data-user="' + u.id + '">' +
          '<td data-label="Օգտատեր"><strong>' + esc(u.displayName) + (u.self ? ' <em class="muted">(դուք)</em>' : "") +
          '</strong><span class="muted users-handle">@' + esc(u.username) + "</span></td>" +
          '<td data-label="Դեր"><span class="role-badge role-' + u.role + '">' + (ROLE_LABEL[u.role] || u.role) + "</span></td>" +
          '<td data-label="Կարգավիճակ"><span class="badge ' + (u.active ? "badge-free" : "badge-cancelled") + '">' +
          (u.active ? "Ակտիվ" : "Անջատված") + "</span></td>" +
          '<td data-label="Վերջին մուտք">' + formatTime(u.lastLoginAt) + "</td>" +
          '<td class="users-actions"><div class="users-actions-inner">' +
          '<button class="btn-sm" data-action="users-edit" data-id="' + u.id + '">Խմբագրել</button>' +
          '<button class="btn-sm" data-action="users-password" data-id="' + u.id + '">Գաղտնաբառ</button>' +
          (u.self ? "" : '<button class="btn-sm ' + (u.active ? "warn" : "success") + '" data-action="users-toggle" data-id="' + u.id + '">' +
            (u.active ? "Անջատել" : "Միացնել") + "</button>") +
          "</div></td></tr>";
      }).join("") + "</tbody></table>";
  }

  /* ---------- Գործողություններ ---------- */

  function find(id) { return users.find(function (u) { return String(u.id) === String(id); }); }

  function showError(boxId, msg) {
    const box = $(boxId);
    box.textContent = msg;
    box.hidden = !msg;
  }

  function clearPasswords(prefix) {
    [prefix + "-password", prefix + "-password2"].forEach(function (id) { $(id).value = ""; $(id).type = "password"; });
  }

  function openUserForm(id) {
    const u = id ? find(id) : null;
    editingId = u ? u.id : null;
    $("user-modal-title").textContent = u ? "Խմբագրել օգտատիրոջը" : "Նոր օգտատեր";
    $("u-username").value = u ? u.username : "";
    $("u-display").value = u && u.displayName !== u.username ? u.displayName : "";
    $("u-role").value = u ? u.role : "waiter";
    $("u-role").disabled = !!(u && u.self);
    $("u-role-hint").hidden = !(u && u.self);
    $("u-password-block").hidden = !!u;
    clearPasswords("u");
    showError("user-error", "");
    renderPolicy();
    window.openModal("user-modal");
    setTimeout(function () { $("u-username").focus(); }, 30);
  }

  function checkPasswords(prefix) {
    const a = $(prefix + "-password").value;
    const b = $(prefix + "-password2").value;
    if (!a) return "Մուտքագրեք գաղտնաբառը։";
    if (a !== b) return "Գաղտնաբառերը չեն համընկնում։";
    const l = limits();
    const length = Array.from(a).length; // Unicode նիշերով, ինչպես սերվերում
    if (length > l.max) return "Գաղտնաբառը պետք է լինի առավելագույնը " + l.max + " նիշ։";
    if (length < l.min) return "Գաղտնաբառը պետք է լինի առնվազն " + l.min + " նիշ։";
    return ""; // մնացած կանոնները ստուգում է սերվերը
  }

  function submitUser(event) {
    event.preventDefault();
    if (busy) return;
    const body = { username: $("u-username").value.trim().toLowerCase(), displayName: $("u-display").value.trim(), role: $("u-role").value };
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(body.username)) {
      showError("user-error", "Օգտանունը՝ 3–32 նիշ․ լատինատառեր, թվեր, «.», «_» կամ «-»։");
      return;
    }
    if (!editingId) {
      const problem = checkPasswords("u");
      if (problem) { showError("user-error", problem); return; }
      body.password = $("u-password").value;
    } else if (find(editingId) && find(editingId).self) {
      delete body.role;
    }
    busy = true;
    $("user-submit").disabled = true;
    const req = editingId ? LAN.request("PUT", "/api/users/" + editingId, body) : LAN.request("POST", "/api/users", body);
    req.then(function (res) {
      busy = false;
      $("user-submit").disabled = false;
      if (!res.ok) { apiError(res, $("user-error")); return; }
      clearPasswords("u");
      window.closeModal("user-modal");
      window.showToast(editingId ? "«" + res.data.user.username + "»․ փոփոխությունները պահպանվեցին" +
        (res.data.revokedSessions ? " (սեսիաները փակվեցին)" : "") : "«" + res.data.user.username + "» հաշիվը ստեղծվեց");
      load();
    });
  }

  function openPasswordForm(id) {
    const u = find(id);
    if (!u) return;
    resetId = u.id;
    $("password-modal-title").textContent = u.self ? "Փոխել իմ գաղտնաբառը" : "Նոր գաղտնաբառ";
    $("p-for").textContent = u.displayName + " · @" + u.username;
    clearPasswords("p");
    showError("password-error", "");
    renderPolicy();
    window.openModal("password-modal");
    setTimeout(function () { $("p-password").focus(); }, 30);
  }

  function submitPassword(event) {
    event.preventDefault();
    if (busy) return;
    const problem = checkPasswords("p");
    if (problem) { showError("password-error", problem); return; }
    busy = true;
    $("password-submit").disabled = true;
    LAN.request("POST", "/api/users/" + resetId + "/password", { password: $("p-password").value }).then(function (res) {
      busy = false;
      $("password-submit").disabled = false;
      if (!res.ok) { apiError(res, $("password-error")); return; }
      clearPasswords("p");
      window.closeModal("password-modal");
      window.showToast("Գաղտնաբառը փոխվեց" + (res.data.revokedSessions ? "․ փակվեց " + res.data.revokedSessions + " սեսիա" : ""));
      load();
    });
  }

  function toggleUser(id) {
    const u = find(id);
    if (!u || u.self) return;
    const send = function () {
      LAN.request("PUT", "/api/users/" + u.id, { active: !u.active }).then(function (res) {
        if (!res.ok) { apiError(res); return; }
        window.showToast("«" + u.username + "»․ " + (u.active ? "հաշիվն անջատվեց, սեսիաները փակվեցին" : "հաշիվը միացվեց"));
        load();
      });
    };
    if (!u.active) { send(); return; }
    window.askConfirm("Անջատե՞լ հաշիվը", "«" + u.username + "»-ը այլևս չի կարողանա մուտք գործել, և նրա բաց սեսիաները կփակվեն։ " +
      "Հաշիվը կարող եք կրկին միացնել։", "Այո, անջատել", send);
  }

  function generate(prefix) {
    const bytes = new Uint32Array(Math.min(16, limits().max));
    let pw = "";
    do {
      crypto.getRandomValues(bytes);
      pw = Array.from(bytes, function (b) { return PW_ALPHABET[b % PW_ALPHABET.length]; }).join("");
    } while (!(/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw)));
    [prefix + "-password", prefix + "-password2"].forEach(function (id) { $(id).value = pw; $(id).type = "text"; });
    $(prefix + "-password").select();
    window.showToast("Գաղտնաբառը գեներացվեց․ պատճենեք և փոխանցեք օգտատիրոջը անվտանգ եղանակով։");
  }

  /* ---------- AdminMenu.handle-ի ընդլայնում ---------- */

  const baseHandle = window.AdminMenu.handle;
  window.AdminMenu.handle = function (action, id, data) {
    switch (action) {
      case "users-add": openUserForm(null); return;
      case "users-edit": openUserForm(id); return;
      case "users-password": openPasswordForm(id); return;
      case "users-toggle": toggleUser(id); return;
      case "guest-accounts-toggle": toggleGuestAccounts(); return;
      case "users-generate": generate(data.target); return;
      default: return baseHandle(action, id, data);
    }
  };

  build();
  window.AdminUsers = { _state: function () { return { me: me, users: users, mode: mode, testMode: mode === "test", policy: policy }; }, reload: load };
})();
