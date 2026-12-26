/* =========================================================
   TableBook — ընդհանուր ամրագրումներ (միայն LAN սերվեր)
   ---------------------------------------------------------
   Ամրագրումները, սեղանները և աշխատանքային ժամերը պահվում են սերվերում
   (SQLite) և համաժամեցվում են աշխատակազմի բոլոր սարքերի միջև։
   Այս ֆայլը միացնում է միայն LAN սերվերը․ GitHub Pages դեմոյում այն չկա,
   և script.js-ը շարունակում է աշխատել localStorage-ով։
   ========================================================= */
(function () {
  "use strict";

  const LAN = window.TableBookLAN || null;
  if (!LAN) return;

  const POLL_MS = 3000;
  const STALLED_MS = 12000;     // կախված հարցումը (օր․ Wi‑Fi-ի խափանում) չպետք է կանգնեցնի համաժամեցումը
  const BOOKING_VIEWS = ["dashboard", "tables", "calendar", "history", "settings"];
  const RESULT_LABELS = { new: "Նոր", exists: "Արդեն սերվերում է", duplicate: "Կրկնօրինակ", conflict: "Բախում",
    invalid: "Սխալ տվյալ", skipped: "Բաց թողնված", imported: "Ներմուծված" };

  let user = null;
  let session = 0;              // փոխվում է մուտք/ելքի ժամանակ․ հին պատասխաններն անտեսվում են
  let rev = null;               // վերջին ստացված փոփոխության համարը
  let settingsRevision = null;
  let loaded = false;
  let timer = null;
  let polling = 0;              // ընթացիկ հարցման սկիզբը (0 = չկա)
  let submitting = false;
  let formKey = null;           // { key, body } — նույն հարցումը կրկնելիս երկրորդ ամրագրում չի ստեղծվում
  const busy = {};              // ամրագրումներ, որոնց կարգավիճակը հենց հիմա փոխվում է
  let preview = null;

  function can(permission) {
    return !!(user && user.permissions && user.permissions.indexOf(permission) >= 0);
  }

  function canOpen(view) {
    if (!user || BOOKING_VIEWS.indexOf(view) < 0) return true;
    return can(view === "settings" ? "reservations.manage" : "reservations");
  }

  function messages(res, fallback) {
    if (res.status === 0) return ["Կապ չկա սերվերի հետ։ Փորձեք կրկին։"];
    if (res.status === 401) return ["Սեսիան ավարտվել է։ Մուտք գործեք կրկին։"];
    if (res.status === 403) return ["Այս հաշիվը չունի նման իրավունք։"];
    return (res.data && res.data.errors) || [(res.data && res.data.message) || fallback || "Սխալ սերվերում։"];
  }

  /* ---------- Համաժամեցում ---------- */

  // Հին պատասխանը երբեք չի փոխարինում ավելի նոր տարբերակը
  function merge(list) {
    let changed = false;
    list.forEach(function (r) {
      const i = reservations.findIndex(function (x) { return x.id === r.id; });
      if (i < 0) reservations.push(r);
      else if (r.version > reservations[i].version) reservations[i] = r;
      else return;
      changed = true;
    });
    return changed;
  }

  // Սերվերի կարգավորումները չենք փոխում, քանի դեռ դրանք այստեղ խմբագրվում են
  function editingSettings() {
    return hoursDirty || !!document.querySelector("#table-edit-modal.open, #zone-modal.open");
  }

  function useSettings(doc, revision) {
    settings = doc;
    settingsRevision = revision;
  }

  function refresh() {
    renderAll();
    if ($("reservation-modal").classList.contains("open")) updateTableOptions();
  }

  function poll() {
    if (!can("reservations") || (polling && Date.now() - polling < STALLED_MS)) return Promise.resolve();
    const started = polling = Date.now();
    const mine = session;
    return LAN.request("GET", "/api/reservations?since=" + (rev === null ? "" : rev) + "&settings=" +
      (settingsRevision === null ? "" : settingsRevision)).then(function (res) {
      if (mine !== session || polling !== started) return; // հին սեսիայի կամ կախված հարցման պատասխան
      polling = 0;
      if (!res.ok) {
        if (res.status === 0) rev = null; // սերվերը կարող է վերականգնված լինել պատճենից․ հաջորդը՝ ամբողջական
        return;
      }
      let changed = !loaded;
      if (res.data.full) {
        changed = changed || JSON.stringify(reservations) !== JSON.stringify(res.data.reservations);
        if (changed) reservations = res.data.reservations;
      } else if (merge(res.data.reservations)) changed = true;
      rev = res.data.rev;
      if (res.data.settings && res.data.settingsRevision !== settingsRevision && !editingSettings()) {
        useSettings(res.data.settings, res.data.settingsRevision);
        changed = true;
      }
      loaded = true;
      if (changed) refresh();
    });
  }

  // Պատասխանում եկած թարմ ամրագրումը ցույց ենք տալիս անմիջապես
  function absorb(res) {
    if (res.data && res.data.reservation && merge([res.data.reservation])) refresh();
  }

  /* ---------- Գործողություններ (script.js-ից) ---------- */

  function submitForm(mode, id, version, data, onSaved) {
    if (submitting) return;
    submitting = true;
    const button = $("form-submit");
    button.disabled = true;
    const mine = session;
    let request;
    if (mode === "edit") {
      request = LAN.request("PUT", "/api/reservations/" + encodeURIComponent(id), Object.assign({ version: version }, data));
    } else {
      const body = JSON.stringify([mode, data]);
      if (!formKey || formKey.body !== body) formKey = { key: LAN.newKey(), body: body };
      request = LAN.request("POST", "/api/reservations", Object.assign({ mode: mode }, data), { "Idempotency-Key": formKey.key });
    }
    request.then(function (res) {
      submitting = false;
      button.disabled = false;
      if (mine !== session) return;
      absorb(res);
      if (res.ok) {
        formKey = null;
        onSaved(res.data.reservation);
        return;
      }
      showFormErrors(messages(res, "Ամրագրումը պահպանել չհաջողվեց։"));
      poll();
    });
  }

  function act(r, action, onSaved) {
    if (busy[r.id]) return;
    busy[r.id] = true;
    const mine = session;
    LAN.request("POST", "/api/reservations/" + encodeURIComponent(r.id) + "/status", { action: action, version: r.version })
      .then(function (res) {
        delete busy[r.id];
        if (mine !== session) return;
        absorb(res);
        if (res.ok) onSaved(res.data.reservation);
        else {
          showToast(messages(res).join(" "), res.status === 409 ? "warning" : "error");
          poll();
        }
      });
  }

  function saveSettings(next, onSaved) {
    if (submitting) return;
    submitting = true;
    const mine = session;
    LAN.request("PUT", "/api/booking-settings", { settings: next, revision: settingsRevision }).then(function (res) {
      submitting = false;
      if (mine !== session) return;
      if (res.data && res.data.settings) {
        useSettings(res.data.settings, res.data.settingsRevision);
        if (!res.ok) hoursDirty = false; // ցույց ենք տալիս այլ սարքից եկած ժամերը
        refresh();
      }
      if (res.ok) onSaved();
      else showToast(messages(res).join(" "), res.status === 409 ? "warning" : "error");
    });
  }

  /* ---------- Ներմուծում այս բրաուզերի հին տվյալներից ---------- */

  // Միայն կարդում է․ localStorage-ի բնօրինակները երբեք չեն փոխվում և չեն ջնջվում
  function readLegacy() {
    const raw = localStorage.getItem(Core.RESERVATIONS_KEY);
    let list = null;
    try { list = raw ? JSON.parse(raw) : []; } catch (e) { list = null; }
    if (!Array.isArray(list)) return { corrupt: true, reservations: [], settings: null };
    const readOnly = { getItem: function (k) { return localStorage.getItem(k); }, setItem: function () {} };
    return { corrupt: false, reservations: list, settings: Core.loadState(readOnly).settings };
  }

  function importPanel() {
    let panel = document.getElementById("legacy-import");
    if (!panel) {
      panel = document.createElement("article");
      panel.className = "panel legacy-import";
      panel.id = "legacy-import";
      panel.innerHTML = '<div class="panel-head"><div><h2>Հին ամրագրումներ այս բրաուզերից</h2>' +
        '<p class="muted small" id="legacy-summary"></p></div>' +
        '<button type="button" class="btn btn-ghost" id="legacy-preview">Նախադիտել</button></div>' +
        '<div id="legacy-body"></div>';
      document.querySelector("#view-settings .settings-grid").appendChild(panel);
      $("legacy-preview").addEventListener("click", function () { requestImport(true); });
      $("legacy-body").addEventListener("change", function (event) {
        if (event.target.id === "legacy-use-settings") requestImport(true);
        else updateImportCount();
      });
      $("legacy-body").addEventListener("click", function (event) {
        if (event.target.id === "legacy-run") requestImport(false);
      });
    }
    const legacy = readLegacy();
    panel.hidden = !can("reservations.manage") || (!legacy.corrupt && legacy.reservations.length === 0);
    $("legacy-preview").disabled = legacy.corrupt;
    $("legacy-summary").textContent = legacy.corrupt
      ? "Այս բրաուզերի հին ամրագրումները վնասված են և չեն կարող ներմուծվել։ Դրանք չեն փոխվել։"
      : "Գտնվել է " + legacy.reservations.length + " գրառում։ Նախադիտումը ոչինչ չի փոխում, իսկ բնօրինակները միշտ մնում են բրաուզերում։";
  }

  function chosenKeys() {
    return Array.prototype.map.call(document.querySelectorAll("#legacy-body [data-key]:checked"), function (c) { return c.dataset.key; });
  }

  function updateImportCount() {
    const button = document.getElementById("legacy-run");
    if (!button) return;
    const n = chosenKeys().length;
    button.textContent = "Ներմուծել (" + n + ")";
    button.disabled = n === 0 && !preview.useSettings;
  }

  function requestImport(dryRun) {
    if (submitting) return;
    const legacy = readLegacy();
    if (legacy.corrupt) return;
    const box = document.getElementById("legacy-use-settings");
    const body = { dryRun: dryRun, reservations: legacy.reservations, settings: legacy.settings,
      useSettings: box ? box.checked : true };
    if (!dryRun) body.include = chosenKeys();
    submitting = true;
    const mine = session;
    LAN.request("POST", "/api/reservations/import", body).then(function (res) {
      submitting = false;
      if (mine !== session) return;
      if (!res.ok) { showToast(messages(res, "Ներմուծումը չհաջողվեց։").join(" "), "error"); return; }
      preview = res.data;
      renderImport(dryRun);
      if (!dryRun) {
        showToast("Ներմուծվեց " + (preview.counts.imported || 0) + " ամրագրում ✓");
        poll();
      }
    });
  }

  const SETTINGS_NOTES = {
    kept: "Սերվերն արդեն ունի իր սեղաններն ու ժամերը․ այս բրաուզերի կարգավորումները չեն ներմուծվի։",
    blocked: "Այս բրաուզերի սեղաններն ու ժամերը չեն ներմուծվի․ ",
    invalid: "Այս բրաուզերի կարգավորումները սխալ են և չեն ներմուծվի․ "
  };

  function renderImport(dryRun) {
    const p = preview;
    const summary = Object.keys(RESULT_LABELS).filter(function (k) { return p.counts[k]; }).map(function (k) {
      return RESULT_LABELS[k] + "՝ " + p.counts[k];
    }).join(" · ");
    let html = '<p class="legacy-counts" id="legacy-counts"><strong>' + (dryRun ? "Նախադիտում" : "Արդյունք") + "</strong> · " + summary + "</p>";
    if (dryRun && p.settingsStatus === "import") {
      html += '<label class="legacy-settings"><input type="checkbox" id="legacy-use-settings"' + (p.useSettings ? " checked" : "") +
        "> Տեղափոխել նաև այս բրաուզերի սրահները, սեղանները և աշխատանքային ժամերը (նույն համարներով)</label>";
    } else if (dryRun && SETTINGS_NOTES[p.settingsStatus]) {
      html += '<p class="muted small">' + escapeHtml(SETTINGS_NOTES[p.settingsStatus] + p.settingsReasons.join(" ")) + "</p>";
    }
    html += '<div class="legacy-list"><table class="history-table"><thead><tr><th></th><th>Ամսաթիվ</th><th>Ժամ</th><th>Հաճախորդ</th>' +
      "<th>Հյուրեր</th><th>Սեղան</th><th>Կարգավիճակ</th><th>Արդյունք</th></tr></thead><tbody>" + p.items.map(function (i) {
        const cell = function (v) { return "<td>" + (v === null || v === undefined || v === "" ? "—" : escapeHtml(v)) + "</td>"; };
        const pick = dryRun && i.result === "new";
        const notes = (i.reason ? [i.reason] : []).concat(i.warnings).join(" · ");
        return "<tr><td>" + (pick ? '<input type="checkbox" data-key="' + escapeHtml(i.key) + '"' + (i.suggested ? " checked" : "") +
          ' aria-label="Ներմուծել՝ ' + escapeHtml(i.name) + '">' : "") + "</td>" + cell(i.date) + cell(i.time) + cell(i.name) +
          cell(i.guests) + cell(i.tableId) + cell(STATUS_LABELS[i.status] || i.status) + "<td>" + escapeHtml(RESULT_LABELS[i.result]) +
          (notes ? '<br><small class="muted">' + escapeHtml(notes) + "</small>" : "") + "</td></tr>";
      }).join("") + "</tbody></table></div>";
    if (dryRun) html += '<div class="panel-foot"><button type="button" class="btn btn-primary" id="legacy-run"></button></div>';
    $("legacy-body").innerHTML = html;
    updateImportCount();
  }

  /* ---------- Սեսիա ---------- */

  function clear() {
    clearInterval(timer);
    session++;
    rev = settingsRevision = formKey = preview = null;
    polling = 0;
    loaded = submitting = false;
    hoursDirty = false;
    Object.keys(busy).forEach(function (k) { delete busy[k]; });
    reservations = [];
    settings = Core.defaultSettings();
    ["reservation-modal", "booking-modal", "table-modal", "confirm-modal", "table-edit-modal", "zone-modal"].forEach(function (id) {
      if ($(id).classList.contains("open")) closeModal(id);
    });
    form.reset();
    const body = document.getElementById("legacy-body");
    if (body) body.innerHTML = "";
  }

  document.addEventListener("tablebook:session", function (event) {
    clear();
    user = event.detail.user;
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      if (BOOKING_VIEWS.indexOf(b.dataset.view) >= 0) b.hidden = !canOpen(b.dataset.view);
    });
    document.body.classList.toggle("lan-no-bookings", !!user && !can("reservations"));
    document.body.classList.toggle("lan-no-manage", !!user && !can("reservations.manage"));
    const active = document.querySelector(".view.active");
    if (active && !canOpen(active.id.replace("view-", ""))) switchView(can("reservations") ? "dashboard" : "kitchen");
    renderAll();
    if (!can("reservations")) return;
    importPanel();
    poll();
    timer = setInterval(poll, POLL_MS);
  });

  const note = document.querySelector("#view-settings .page-head .muted");
  if (note) note.textContent = "Սրահներ, սեղաններ և աշխատանքային ժամեր։ Փոփոխությունները պահպանվում են սերվերում և տեսանելի են բոլոր սարքերում։";

  window.LanReservations = {
    submitForm: submitForm, act: act, saveSettings: saveSettings, canOpen: canOpen, poll: poll,
    isReady: function () { return loaded; },
    _state: function () { return { reservations: reservations, settings: settings, rev: rev, settingsRevision: settingsRevision, loaded: loaded }; }
  };
})();
