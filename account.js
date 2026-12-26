/* =========================================================
   TableBook — հյուրի հաշիվ (միայն LAN սերվեր)
   • register.html / login.html — գրանցում և մուտք
   • profile.html — «Իմ պրոֆիլը» և ելք
   • menu.html — հաշվի տողը վերևում (սերվերն է ավելացնում այս ֆայլը)
   Հաշիվը պարտադիր չէ․ QR կոդով պատվերն աշխատում է նաև առանց դրա։
   Ստատիկ դեմոյում սերվեր չկա, և ձևաթղթերը մնում են թաքնված։
   ========================================================= */
(function () {
  "use strict";

  const LAN = window.TableBookLAN || null;
  if (!LAN) return;

  const $ = function (id) { return document.getElementById(id); };
  const form = $("register-form") || $("login-form");

  const toMenu = function () { window.location.replace("menu.html"); };

  // Ադմինն անջատել է հաշիվները կամ կապը HTTPS չէ
  function off(res) {
    return res.status === 403 && (res.data.error === "guest-accounts-off" || res.data.error === "https-required");
  }

  function me() { return LAN.request("GET", "/api/customer/me"); }

  /* ---------- Հաշվի տողը մենյուի էջում ---------- */

  function link(text, href) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    return a;
  }

  // Անվան և ազգանվան առաջին տառերը
  function initials(customer) {
    return [customer.firstName, customer.lastName].map(function (name) {
      const letter = name.match(/\p{L}/u);
      return letter ? Array.from(letter[0].toUpperCase())[0] : "";
    }).join("");
  }

  function renderBar(bar, customer) {
    bar.textContent = "";
    if (!customer) {
      bar.append(link("Մուտք", "login.html"), link("Գրանցվել", "register.html"));
      return;
    }
    const avatar = link(initials(customer), "profile.html"); // textContent՝ անունը երբեք HTML չէ
    avatar.className = "g-avatar";
    avatar.id = "account-avatar";
    avatar.setAttribute("aria-label", "Իմ պրոֆիլը՝ " + customer.firstName + " " + customer.lastName);
    bar.append(avatar);
  }

  // «Հետ» կոճակը կարող է վերականգնել էջը հիշողությունից․ այդ դեպքում հաշիվը ստուգում ենք նորից
  function onRestore(fn) {
    window.addEventListener("pageshow", function (event) { if (event.persisted) fn(); });
  }

  /* ---------- Իմ պրոֆիլը ---------- */

  function profilePage(view) {
    const out = $("account-logout");
    const retry = $("account-retry");
    const toLogin = function () { window.location.replace("login.html"); };
    const error = function (message) {
      $("account-error").textContent = message || "";
      $("account-error").hidden = !message;
    };
    function load() {
      view.hidden = true;
      retry.hidden = true;
      error("");
      me().then(function (res) {
        if (off(res)) { toMenu(); return; }
        if (!res.ok) { // կապի խափանումը դեռ չի նշանակում, որ հյուրը դուրս է եկել
          error("Չհաջողվեց բեռնել պրոֆիլը։ Ստուգեք կապը և փորձեք կրկին։");
          retry.hidden = false;
          return;
        }
        const customer = res.data.customer;
        if (!customer) { toLogin(); return; }
        ["firstName", "lastName", "email", "phone"].forEach(function (id) { $("profile-" + id).textContent = customer[id]; });
        view.hidden = false;
      });
    }
    out.addEventListener("click", function () {
      out.disabled = true;
      error("");
      LAN.request("POST", "/api/customer/logout", {}).then(function (res) {
        out.disabled = false;
        if (off(res)) { toMenu(); return; }
        if (!res.ok) { error("Չհաջողվեց դուրս գալ։ Ստուգեք կապը և փորձեք կրկին։"); return; }
        view.hidden = true;
        toLogin();
      });
    });
    retry.addEventListener("click", load);
    onRestore(load);
    $("account-offline").hidden = true;
    load();
  }

  if ($("profile-view")) {
    profilePage($("profile-view"));
    return;
  }

  if (!form) {
    const header = $("g-header");
    if (!header) return;
    const bar = document.createElement("nav");
    bar.className = "g-account-bar";
    bar.id = "account-bar";
    bar.setAttribute("aria-label", "Հյուրի հաշիվ");
    header.parentNode.insertBefore(bar, header);
    const refresh = function () {
      me().then(function (res) {
        bar.hidden = off(res);
        renderBar(bar, (res.ok && res.data.customer) || null);
      });
    };
    onRestore(refresh);
    refresh();
    return;
  }

  /* ---------- Գրանցում և մուտք ---------- */

  const register = form.id === "register-form";
  const fields = register ? ["firstName", "lastName", "email", "phone", "password"] : ["email", "password"];

  $("account-offline").hidden = true;
  $("account-http-note").hidden = window.location.protocol === "https:"; // HTTP՝ միայն տեղական փորձարկում
  form.hidden = false;
  me().then(function (res) { if (off(res) || (res.ok && res.data.customer)) toMenu(); });

  function fieldError(id, message) {
    $(id + "-error").textContent = message || "";
    $(id + "-error").hidden = !message;
    $(id).setAttribute("aria-invalid", message ? "true" : "false");
  }

  // Արագ հուշում․ վերջնական ստուգումը միշտ սերվերում է
  function check(values) {
    const errors = {};
    fields.forEach(function (id) { if (!values[id].trim()) errors[id] = "Այս դաշտը պարտադիր է։"; });
    if (!register) return errors;
    const digits = values.phone.replace(/[^0-9]/g, "").length;
    if (!errors.phone && (digits < 8 || digits > 15)) errors.phone = "Հեռախոսահամարը պետք է ունենա 8–15 թվանշան։";
    if (!errors.password && Array.from(values.password).length < 8) errors.password = "Գաղտնաբառը պետք է լինի առնվազն 8 նիշ։";
    return errors;
  }

  function show(errors, message) {
    fields.forEach(function (id) { fieldError(id, errors[id]); });
    $("account-error").textContent = message || "";
    $("account-error").hidden = !message;
    const first = fields.find(function (id) { return errors[id]; });
    if (first) $(first).focus();
  }

  form.addEventListener("input", function (event) {
    if (fields.indexOf(event.target.id) >= 0) fieldError(event.target.id, "");
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    const button = $("account-submit");
    if (button.disabled) return;
    const values = {};
    fields.forEach(function (id) { values[id] = $(id).value; });
    const errors = check(values);
    show(errors);
    if (Object.keys(errors).length) return;
    button.disabled = true;
    LAN.request("POST", "/api/customer/" + (register ? "register" : "login"), values).then(function (res) {
      if (res.ok || off(res)) { toMenu(); return; }
      button.disabled = false;
      const byField = res.data.fields || {};
      show(byField, Object.keys(byField).length ? "" : res.status === 0 ? "Կապ չկա սերվերի հետ։ Փորձեք կրկին։"
        : res.data.message || "Սխալ սերվերում։ Փորձեք կրկին։");
    });
  });
})();
