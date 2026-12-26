/* TableBook LAN — shared reservations in two separate browsers (run by tests/lan/run_lan_tests.py).
   Browser A (manager) imports its legacy data and creates bookings; browser B (waiter) sees and changes them.
   The two browsers communicate only through the app itself. */
(function () {
  "use strict";
  const cfg = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const results = [];
  const frame = document.getElementById("staff");
  const W = function () { return frame.contentWindow; };
  const D = function () { return frame.contentDocument; };
  const el = function (id) { return D().getElementById(id); };
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function check(name, ok, detail) {
    results.push({ name: cfg.role + ": " + name, ok: !!ok, detail: ok ? "" : String(detail) });
  }
  async function waitFor(fn, label, timeout) {
    const end = Date.now() + (timeout || 12000);
    let last = "";
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (e) { last = " (" + e.message + ")"; }
      await sleep(50);
    }
    throw new Error("timeout: " + label + last);
  }
  function load() {
    return new Promise(function (resolve) { frame.onload = function () { frame.onload = null; resolve(); }; frame.src = "/index.html"; });
  }
  const list = function () { return W().LanReservations._state().reservations; };
  const find = function (name) { return list().find(function (r) { return r.name === name; }); };
  const click = function (action, id) { D().querySelector('[data-action="' + action + '"][data-id="' + id + '"]').click(); };
  function confirmYes() { el("confirm-ok").click(); }
  function pad(n) { return String(n).padStart(2, "0"); }
  function dateStr(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function day(offset) { const d = new Date(); d.setDate(d.getDate() + offset); return dateStr(d); }

  function fill(values) {
    Object.keys(values).forEach(function (k) {
      el("f-" + k).value = values[k];
      el("f-" + k).dispatchEvent(new (W().Event)("input", { bubbles: true }));
    });
  }
  const submit = function () { el("form-submit").click(); };
  const formOpen = function () { return el("reservation-modal").classList.contains("open"); };
  function openNew(name, date, time, table, notes) {
    W().handleAction("new");
    fill({ name: name, phone: "+374 91 000000", date: date, time: time, guests: 2, notes: notes || "" });
    el("f-table").value = String(table);
  }
  async function login() {
    await load();
    await waitFor(function () { return !el("lan-login").hidden; }, "login");
    check("no bookings before login", list().length === 0);
    el("lan-user").value = cfg.user;
    el("lan-pass").value = cfg.pass;
    el("lan-login-submit").click();
    await waitFor(function () { return W().LanReservations.isReady(); }, "first load");
  }

  function report(name, body) {
    return fetch("/__test/results?name=" + name, { method: "POST", headers: { "Content-Type": "application/json", "X-TableBook": "1" },
      body: JSON.stringify(body) });
  }
  // The browsers may start many seconds apart: wait until both are signed in and ready
  async function meet() {
    await report("ready-" + cfg.role, { ready: true });
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      const res = await fetch("/__test/results?name=ready-" + (cfg.role === "A" ? "B" : "A"));
      if ((await res.json()).results) return;
      await sleep(200);
    }
    throw new Error("the other browser did not start");
  }

  // Both browsers have the form open; the start moment travels in the booking's notes
  async function race() {
    const go = await waitFor(function () { return /^go:\d+$/.test((find("Մեկնարկ") || {}).notes) && find("Մեկնարկ"); }, "start signal", 20000);
    openNew("Մրցավազք " + cfg.role, day(4), "15:00", 6);
    await sleep(Math.max(0, Number(go.notes.slice(3)) - Date.now()));
    submit();
    await waitFor(function () { return !formOpen() || !el("form-error").hidden; }, "race answer");
    const won = !formOpen();
    if (!won) {
      check("the losing browser is told the table is taken", el("form-error").textContent.indexOf("զբաղված") >= 0, el("form-error").textContent);
      W().closeModal("reservation-modal");
    }
    results.push({ name: cfg.role + ": race " + (won ? "won" : "lost"), ok: true, detail: "", won: won });
    await waitFor(function () { return list().filter(function (r) { return r.name.indexOf("Մրցավազք") === 0; }).length === 1; }, "one race booking");
    check("both browsers show the single winner", true);
  }

  async function runA() {
    const started = new Date(Date.now() - 20 * 60000);
    const row = function (id, over) {
      return Object.assign({ id: id, name: id, phone: "+374 91 000000", date: day(3), time: "13:00", duration: 90, guests: 2,
        tableId: 5, notes: "", status: "reserved", createdAt: "2026-01-02T10:00:00.000Z" }, over);
    };
    const settings = W0Settings();
    const originals = {
      tablebook_reservations: JSON.stringify([row("Հին հյուր"), row("night1", { name: "Գիշերային", date: day(3), time: "23:30", duration: 120, tableId: 11 }),
        row("late1", { name: "Չեկած", date: dateStr(started), time: pad(started.getHours()) + ":" + pad(started.getMinutes()), tableId: 7 }),
        row("demo1", { name: "Գոհար Մարտիրոսյան", phone: "+374 93 112233", tableId: 9 })]),
      tablebook_settings: JSON.stringify(settings)
    };
    Object.keys(originals).forEach(function (k) { localStorage.setItem(k, originals[k]); });
    const untouched = function () { return Object.keys(originals).every(function (k) { return localStorage.getItem(k) === originals[k]; }); };

    await login();
    check("legacy bookings are not shown before the import", list().length === 0);
    W().switchView("settings");
    el("legacy-preview").click();
    await waitFor(function () { return el("legacy-run"); }, "preview");
    check("preview preselects 3 real bookings, not the sample one", D().querySelectorAll("#legacy-body [data-key]").length === 4 &&
      D().querySelectorAll("#legacy-body [data-key]:checked").length === 3, el("legacy-body").textContent);
    await W().LanReservations.poll();
    check("preview changes nothing on the server", list().length === 0);
    el("legacy-run").click();
    await waitFor(function () { return list().length === 3; }, "imported");
    await waitFor(function () { return W().LanReservations._state().settings.tables.some(function (t) { return t.id === 11 && t.name === "Բար"; }); }, "settings");
    check("tables, ids and overnight hours came along", W().LanReservations._state().settings.hours[1].close === settings.hours[1].close);
    el("legacy-preview").click();
    await waitFor(function () { return el("legacy-run") && el("legacy-counts").textContent.indexOf("Արդեն սերվերում է՝ 3") >= 0; }, "second preview");
    check("a repeated import offers nothing already imported", D().querySelectorAll("#legacy-body [data-key]:checked").length === 0);
    check("browser originals are byte-identical", untouched());
    W().switchView("calendar");
    W().handleAction("cal-goto-day", null, null, null, { date: day(3) });
    check("the overnight booking is one block in the calendar", D().querySelectorAll("#cal-body .cal-booking[title*='Գիշերային']").length === 1);

    await meet();
    openNew("Համաժամեցում", day(4), "13:00", 5);
    submit();
    submit(); // double tap
    await waitFor(function () { return find("Համաժամեցում"); }, "created");
    check("a double tap creates one booking", list().filter(function (r) { return r.name === "Համաժամեցում"; }).length === 1);
    await waitFor(function () { return find("Համաժամեցում").notes === "B տեսավ"; }, "edit from B", 25000);
    check("sees the edit made in browser B", find("Համաժամեցում").tableId === 8, find("Համաժամեցում").tableId);
    await waitFor(function () { return find("Չեկած").status === "noshow"; }, "no-show from B");
    check("sees the no-show made in browser B", true);

    openNew("Մեկնարկ", day(4), "18:00", 10, "go:" + (Date.now() + 6000));
    submit();
    await race();
    await waitFor(function () { return find("Համաժամեցում").status === "cancelled"; }, "cancel from B");
    check("sees the cancellation made in browser B", true);
    check("LAN mode never wrote bookings to localStorage", untouched());
  }

  function W0Settings() {
    const open = new Date(Date.now() - 3 * 3600e3).getHours();
    const zones = ["Սրահ"].map(function (n) { return { id: "z1", name: n }; });
    const tables = [];
    for (let i = 1; i <= 11; i++) tables.push({ id: i, name: i === 11 ? "Բար" : "Սեղան " + i, seats: 4, zoneId: "z1", active: true, deleted: false });
    const hours = [];
    for (let i = 0; i < 7; i++) hours.push({ closed: false, open: pad(open) + ":00", close: pad((open + 23) % 24) + ":59" });
    return { version: 1, zones: zones, tables: tables, hours: hours, nextTableId: 12, nextZoneId: 2 };
  }

  async function runB() {
    await login();
    check("the waiter sees bookings but not the settings page", !D().querySelector('.nav-btn[data-view="calendar"]').hidden &&
      D().querySelector('.nav-btn[data-view="settings"]').hidden);
    await meet();
    const r = await waitFor(function () { return find("Համաժամեցում"); }, "booking from A", 30000);
    check("sees the booking made in browser A without a reload", r.tableId === 5);
    W().handleAction("edit", r.id);
    fill({ notes: "B տեսավ" });
    el("f-table").value = "8";
    submit();
    await waitFor(function () { return !formOpen(); }, "edited");
    const late = find("Չեկած");
    W().switchView("history");
    click("noshow", late.id);
    confirmYes();
    await waitFor(function () { return find("Չեկած").status === "noshow"; }, "no-show");
    await race();
    click("cancel", r.id);
    confirmYes();
    await waitFor(function () { return find("Համաժամեցում").status === "cancelled"; }, "cancelled");
    check("nothing is stored in this browser", localStorage.getItem("tablebook_reservations") === null);
  }

  (cfg.role === "A" ? runA() : runB()).catch(function (e) { check("finished without exceptions", false, e.message); }).then(function () {
    const failed = results.filter(function (r) { return !r.ok; }).length;
    return report(cfg.role, { results: results, passed: results.length - failed, failed: failed });
  });
})();
