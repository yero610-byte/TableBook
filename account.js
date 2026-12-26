/* =========================================================
   TableBook — հյուրի հաշիվ (միայն LAN սերվեր)
   • register.html / login.html — գրանցում և մուտք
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

  function me() {
    return LAN.request("GET", "/api/customer/me").then(function (res) { return (res.ok && res.data.customer) || null; });
  }

  /* ---------- Հաշվի տողը մենյուի էջում ---------- */

  function link(text, href) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    return a;
  }

  function renderBar(bar, customer) {
    bar.textContent = "";
    if (!customer) {
      bar.append(link("Մուտք", "login.html"), link("Գրանցվել", "register.html"));
      return;
    }
    const name = document.createElement("span");
    name.className = "g-account-name";
    name.textContent = customer.firstName + " " + customer.lastName; // textContent՝ անունը երբեք HTML չէ
    const out = document.createElement("button");
    out.type = "button";
    out.id = "account-logout";
    out.textContent = "Ելք";
    out.addEventListener("click", function () {
      out.disabled = true;
      LAN.request("POST", "/api/customer/logout", {}).then(function (res) {
        if (res.ok) renderBar(bar, null);
        else out.disabled = false;
      });
    });
    bar.append(name, out);
  }

  if (!form) {
    const header = $("g-header");
    if (!header) return;
    const bar = document.createElement("nav");
    bar.className = "g-account-bar";
    bar.id = "account-bar";
    bar.setAttribute("aria-label", "Հյուրի հաշիվ");
    header.parentNode.insertBefore(bar, header);
    me().then(function (customer) { renderBar(bar, customer); });
    return;
  }

  /* ---------- Գրանցում և մուտք ---------- */

  const register = form.id === "register-form";
  const fields = register ? ["firstName", "lastName", "email", "phone", "password"] : ["email", "password"];
  const toMenu = function () { window.location.replace("menu.html"); };

  $("account-offline").hidden = true;
  form.hidden = false;
  me().then(function (customer) { if (customer) toMenu(); });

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
      if (res.ok) { toMenu(); return; }
      button.disabled = false;
      const byField = res.data.fields || {};
      show(byField, Object.keys(byField).length ? "" : res.status === 0 ? "Կապ չկա սերվերի հետ։ Փորձեք կրկին։"
        : res.data.message || "Սխալ սերվերում։ Փորձեք կրկին։");
    });
  });
})();
