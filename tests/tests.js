/* TableBook — ռեգրեսիոն թեստեր (կոնֆլիկտներ, տարողունակություն, ժամեր, պահպանում)
   Առանց գրադարանների․ փոքր test runner + core.js-ի ֆունկցիաներ + ինտեգրացիա iframe-ում։ */
"use strict";

const C = window.TableBookCore;
const tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

/* ---------- assert օգնականներ ---------- */
function fail(msg) { throw new Error(msg); }
function ok(value, msg) { if (!value) fail(msg || "expected truthy"); }
function eq(actual, expected, msg) {
  if (actual !== expected) fail((msg ? msg + ": " : "") + "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
function deepEq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) fail((msg ? msg + ": " : "") + "expected " + b + ", got " + a);
}
function hasError(errors, fragment, msg) {
  ok(errors.some(function (e) { return e.indexOf(fragment) !== -1; }),
    (msg || "expected error containing") + " «" + fragment + "», got " + JSON.stringify(errors));
}
function noErrors(errors, msg) {
  if (errors.length) fail((msg ? msg + ": " : "") + "expected no errors, got " + JSON.stringify(errors));
}

/* ---------- Ֆիքսված միջավայր ---------- */
// 2027-01-04 երկուշաբթի է, 2027-01-09՝ շաբաթ, 2027-01-10՝ կիրակի
const TODAY = "2027-01-04";
const TOMORROW = "2027-01-05";
const SATURDAY = "2027-01-09";
const SUNDAY = "2027-01-10";
const NOW = 10 * 60; // 10:00

function FakeStorage(initial) {
  this.data = Object.assign({}, initial || {});
}
FakeStorage.prototype.getItem = function (k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; };
FakeStorage.prototype.setItem = function (k, v) { this.data[k] = String(v); };
FakeStorage.prototype.removeItem = function (k) { delete this.data[k]; };
FakeStorage.prototype.keys = function () { return Object.keys(this.data); };

let seq = 0;
function res(over) {
  seq++;
  return Object.assign({ id: "r" + seq, name: "Հյուր " + seq, phone: "+374 91 123456", date: TOMORROW, time: "12:00",
    duration: 90, guests: 2, tableId: 1, notes: "", status: "reserved" }, over || {});
}
function form(over) {
  return Object.assign({ name: "Անի Հակոբյան", phone: "+374 91 123456", date: TOMORROW, time: "12:00",
    duration: 90, guests: 2, tableId: 1, notes: "" }, over || {});
}
function validate(data, opts) {
  opts = opts || {};
  return C.validateReservation(data, {
    settings: opts.settings || C.defaultSettings(),
    reservations: opts.reservations || [],
    mode: opts.mode || (opts.original ? "edit" : "new"),
    original: opts.original || null,
    editingId: opts.original ? opts.original.id : null,
    today: TODAY,
    nowMin: NOW
  });
}
function withHours(settings, dayIndex, day) {
  const s = JSON.parse(JSON.stringify(settings));
  s.hours[dayIndex] = day;
  return s;
}

/* =========================================================
   1. ԿՐԿՆԱԿԻ ԱՄՐԱԳՐՈՒՄ (conflicts)
   ========================================================= */

test("conflict: overlapping booking on the same table is rejected", function () {
  const existing = [res({ tableId: 5, guests: 4, time: "12:00", duration: 120 })];
  const errors = validate(form({ tableId: 5, time: "13:00", guests: 2 }), { reservations: existing });
  hasError(errors, "այդ ժամին արդեն զբաղված է");
});

test("conflict: back-to-back bookings (end == start) are allowed", function () {
  const existing = [res({ tableId: 5, time: "12:00", duration: 90 })];
  noErrors(validate(form({ tableId: 5, time: "13:30" }), { reservations: existing }));
  noErrors(validate(form({ tableId: 5, time: "10:30", duration: 90 }), { reservations: existing }));
});

test("conflict: other tables, other dates, cancelled and completed bookings do not block", function () {
  const existing = [
    res({ tableId: 2, time: "12:00" }),
    res({ tableId: 1, time: "12:00", date: SATURDAY }),
    res({ tableId: 1, time: "12:00", status: "cancelled" }),
    res({ tableId: 1, time: "12:00", status: "completed" })
  ];
  noErrors(validate(form({ tableId: 1, time: "12:00" }), { reservations: existing }));
});

test("conflict: editing a reservation does not conflict with itself", function () {
  const mine = res({ tableId: 1, time: "12:00" });
  const errors = validate(form({ tableId: 1, time: "12:30" }), { reservations: [mine], original: mine });
  noErrors(errors);
});

test("conflict: a seated guest who overstays blocks the table until now + 15 min", function () {
  const seated = res({ tableId: 3, date: TODAY, time: "08:00", duration: 60, status: "seated" }); // ended 09:00, still seated at 10:00
  const hit = C.findConflict([seated], 3, TODAY, "10:00", 60, null, { today: TODAY, nowMin: NOW });
  eq(hit && hit.id, seated.id, "seated overstay should conflict at 10:00");
  const free = C.findConflict([seated], 3, TODAY, "10:15", 60, null, { today: TODAY, nowMin: NOW });
  eq(free, undefined, "10:15 should be free");
});

/* =========================================================
   2. ՏԱՐՈՂՈՒՆԱԿՈՒԹՅՈՒՆ (capacity)
   ========================================================= */

test("capacity: more guests than the table seats is rejected", function () {
  hasError(validate(form({ tableId: 1, guests: 3 })), "առավելագույնը 2 հյուրի");
  noErrors(validate(form({ tableId: 5, guests: 4 })));
});

test("capacity: max guests follows the largest *active* table", function () {
  let s = C.defaultSettings();
  eq(C.maxSeats(s), 6);
  hasError(validate(form({ tableId: 9, guests: 7 }), { settings: s }), "Ամենամեծ ակտիվ սեղանը 6");
  s = C.saveTable(s, [], { name: "Սեղան 9", seats: 6, zoneId: "z5", active: false }, 9).settings;
  s = C.saveTable(s, [], { name: "Սեղան 10", seats: 6, zoneId: "z5", active: false }, 10).settings;
  eq(C.maxSeats(s), 4, "after disabling both 6-seat tables");
  hasError(validate(form({ tableId: 5, guests: 5 }), { settings: s }), "Ամենամեծ ակտիվ սեղանը 4");
  s = C.saveTable(s, [], { name: "Մեծ սեղան", seats: 10, zoneId: "z3", active: true }, null).settings;
  eq(C.maxSeats(s), 10, "new 10-seat table raises the maximum");
});

test("capacity: an inactive table cannot be booked; no active tables gives a clear error", function () {
  let s = C.defaultSettings();
  s = C.saveTable(s, [], { name: "Սեղան 1", seats: 2, zoneId: "z1", active: false }, 1).settings;
  hasError(validate(form({ tableId: 1 }), { settings: s }), "անջատված է");
  s.tables.forEach(function (t) { t.active = false; });
  hasError(validate(form({ tableId: 2 }), { settings: s }), "Ակտիվ սեղաններ չկան");
});

test("capacity: seats cannot drop below the guests of an active reservation", function () {
  const s = C.defaultSettings();
  const booking = res({ tableId: 9, guests: 6 });
  let r = C.saveTable(s, [booking], { name: "Սեղան 9", seats: 4, zoneId: "z5", active: true }, 9);
  eq(r.ok, false);
  hasError(r.errors, "չի կարելի նվազեցնել");
  booking.status = "cancelled";
  r = C.saveTable(s, [booking], { name: "Սեղան 9", seats: 4, zoneId: "z5", active: true }, 9);
  eq(r.ok, true, "allowed once the reservation is cancelled");
  eq(C.getTable(r.settings, 9).seats, 4);
});

/* =========================================================
   3. ԱՇԽԱՏԱՆՔԱՅԻՆ ԺԱՄԵՐ (hours)
   ========================================================= */

test("hours: start before opening or end after closing is rejected; exact fit is allowed", function () {
  hasError(validate(form({ time: "08:30", duration: 60 })), "09:00–23:00");
  hasError(validate(form({ time: "22:00", duration: 90 })), "09:00–23:00");
  noErrors(validate(form({ time: "09:00", duration: 60 })));
  noErrors(validate(form({ time: "21:30", duration: 90 })));
});

test("hours: a closed day rejects bookings", function () {
  const s = withHours(C.defaultSettings(), 0, { closed: true, open: "09:00", close: "23:00" }); // կիրակի
  hasError(validate(form({ date: SUNDAY }), { settings: s }), "փակ է");
  noErrors(validate(form({ date: SATURDAY }), { settings: s }));
});

test("hours: each weekday uses its own opening hours", function () {
  const s = withHours(C.defaultSettings(), 6, { closed: false, open: "11:00", close: "18:00" }); // շաբաթ
  hasError(validate(form({ date: SATURDAY, time: "10:00", duration: 60 }), { settings: s }), "11:00–18:00");
  hasError(validate(form({ date: SATURDAY, time: "17:00", duration: 90 }), { settings: s }), "11:00–18:00");
  noErrors(validate(form({ date: SATURDAY, time: "11:00", duration: 60 }), { settings: s }));
  noErrors(validate(form({ date: TOMORROW, time: "10:00", duration: 60 }), { settings: s }), "Tuesday keeps 09–23");
});

test("hours: an existing reservation outside new hours can still be edited unless its time changes", function () {
  const s = withHours(C.defaultSettings(), 2, { closed: false, open: "14:00", close: "22:00" }); // երեքշաբթի
  const old = res({ date: TOMORROW, time: "12:00", duration: 90 });
  noErrors(validate(form({ date: TOMORROW, time: "12:00", duration: 90, notes: "նոր նշում" }),
    { settings: s, reservations: [old], original: old }), "notes-only edit");
  hasError(validate(form({ date: TOMORROW, time: "12:30", duration: 90 }),
    { settings: s, reservations: [old], original: old }), "14:00–22:00");
  hasError(validate(form({ date: TOMORROW, time: "12:00", duration: 120 }),
    { settings: s, reservations: [old], original: old }), "14:00–22:00", "duration change re-checks hours");
});

test("hours: validation of the weekly schedule", function () {
  const days = C.defaultSettings().hours;
  noErrors(C.validateHours(days));
  const bad = JSON.parse(JSON.stringify(days));
  bad[3] = { closed: false, open: "18:00", close: "10:00" };
  hasError(C.validateHours(bad), "Չորեքշաբթի");
  const closedBad = JSON.parse(JSON.stringify(days));
  closedBad[3] = { closed: true, open: "18:00", close: "10:00" };
  noErrors(C.validateHours(closedBad), "closed days ignore their times");
  hasError(C.validateHours(days.map(function (d) { return Object.assign({}, d, { closed: true }); })), "Առնվազն մեկ օր");
  eq(C.saveHours(C.defaultSettings(), bad).ok, false);
});

test("hours: reservationsOutsideHours lists only active future bookings that no longer fit", function () {
  const s = withHours(C.defaultSettings(), 2, { closed: true, open: "09:00", close: "23:00" });
  const list = [
    res({ date: TOMORROW }),                         // երեքշաբթի — դուրս
    res({ date: TOMORROW, status: "cancelled" }),    // ոչ ակտիվ
    res({ date: "2027-01-03", status: "reserved" }), // անցյալ
    res({ date: SATURDAY })                          // ներսում
  ];
  const outside = C.reservationsOutsideHours(s, list, TODAY);
  deepEq(outside.map(function (r) { return r.id; }), [list[0].id]);
});

/* =========================================================
   4. ՍԵՂԱՆՆԵՐԻ ԵՎ ՍՐԱՀՆԵՐԻ ԿԱՌԱՎԱՐՈՒՄ
   ========================================================= */

test("tables: a table with an active reservation cannot be deleted or disabled", function () {
  const s = C.defaultSettings();
  ["reserved", "seated"].forEach(function (status) {
    const list = [res({ tableId: 4, status: status })];
    const del = C.deleteTable(s, list, 4);
    eq(del.ok, false, status + " delete");
    hasError(del.errors, "չի կարելի ջնջել");
    const dis = C.saveTable(s, list, { name: "Սեղան 4", seats: 2, zoneId: "z2", active: false }, 4);
    eq(dis.ok, false, status + " disable");
    hasError(dis.errors, "չի կարելի անջատել");
    eq(C.getTable(s, 4).active, true, "original settings untouched");
  });
});

test("tables: deleting a table with only history keeps its id; ids are never reused", function () {
  const s = C.defaultSettings();
  const history = [res({ tableId: 10, status: "completed", guests: 5 })];
  const del = C.deleteTable(s, history, 10);
  eq(del.ok, true);
  eq(del.softDeleted, true);
  const t10 = C.getTable(del.settings, 10);
  ok(t10 && t10.deleted && !t10.active, "table 10 kept as deleted for history");
  eq(C.visibleTables(del.settings).length, 9);
  const added = C.saveTable(del.settings, history, { name: "Նոր", seats: 2, zoneId: "z1", active: true }, null);
  eq(added.id, 11, "new table gets a fresh id");
  // ջնջված սեղանի անունը կարելի է կրկին օգտագործել
  eq(C.saveTable(del.settings, history, { name: "Սեղան 10", seats: 2, zoneId: "z1", active: true }, null).ok, true);
});

test("tables: deleting an unused table removes it, and its id is still not reused", function () {
  const s = C.defaultSettings();
  const del = C.deleteTable(s, [], 10);
  eq(del.ok, true);
  eq(del.softDeleted, false);
  eq(C.getTable(del.settings, 10), undefined);
  eq(C.saveTable(del.settings, [], { name: "X", seats: 2, zoneId: "z1", active: true }, null).id, 11);
});

test("tables: input validation (name, duplicates, seats range, zone)", function () {
  const s = C.defaultSettings();
  hasError(C.validateTableInput(s, [], { name: " ", seats: 2, zoneId: "z1" }, null), "անունը");
  hasError(C.validateTableInput(s, [], { name: "սեղան 1", seats: 2, zoneId: "z1" }, null), "արդեն կա");
  noErrors(C.validateTableInput(s, [], { name: "Սեղան 1", seats: 3, zoneId: "z1" }, 1), "same name for itself");
  hasError(C.validateTableInput(s, [], { name: "A", seats: 0, zoneId: "z1" }, null), "Տեղերի քանակը");
  hasError(C.validateTableInput(s, [], { name: "A", seats: 21, zoneId: "z1" }, null), "Տեղերի քանակը");
  hasError(C.validateTableInput(s, [], { name: "A", seats: 2.5, zoneId: "z1" }, null), "Տեղերի քանակը");
  hasError(C.validateTableInput(s, [], { name: "A", seats: 2, zoneId: "nope" }, null), "սրահը");
});

test("zones: add, rename, duplicates, and delete only when empty", function () {
  let s = C.defaultSettings();
  const added = C.saveZone(s, "Այգի", null);
  eq(added.ok, true);
  s = added.settings;
  eq(C.getZone(s, added.id).name, "Այգի");
  hasError(C.saveZone(s, "այգի", null).errors, "արդեն կա");
  s = C.saveZone(s, "Ամառային այգի", added.id).settings;
  eq(C.zoneName(s, added.id), "Ամառային այգի");
  const blocked = C.deleteZone(s, "z1");
  eq(blocked.ok, false);
  hasError(blocked.errors, "2 սեղան");
  eq(C.deleteZone(s, added.id).ok, true);
  eq(C.saveZone(s, "", null).ok, false);
});

/* =========================================================
   5. ՊԱՀՊԱՆՈՒՄ ԵՎ ՄԻԳՐԱՑԻԱ (persistence)
   ========================================================= */

const LEGACY_RESERVATIONS = [
  { id: "a1", name: "Արամ", phone: "+374 91 123456", date: TOMORROW, time: "12:00", duration: 90, guests: 2, tableId: 2, notes: "", status: "reserved", createdAt: "2026-12-01T10:00:00.000Z" },
  { id: "a2", name: "Լիլիթ", phone: "+374 77 654321", date: TOMORROW, time: "19:00", duration: 150, guests: 6, tableId: 9, notes: "Ծնունդ", status: "reserved", createdAt: "2026-12-01T10:00:00.000Z" },
  { id: "a3", name: "Կարեն", phone: "", date: "2026-12-01", time: "20:00", duration: 60, guests: 2, tableId: 3, notes: "", status: "cancelled", createdAt: "2026-12-01T10:00:00.000Z" }
];

test("persistence: legacy storage migrates to the old 10 tables with the same ids, seats and zones", function () {
  const raw = JSON.stringify(LEGACY_RESERVATIONS);
  const storage = new FakeStorage({ tablebook_reservations: raw, tablebook_seeded: "1" });
  const state = C.loadState(storage);
  eq(state.migrated, true);
  deepEq(state.warnings, []);
  deepEq(state.settings.tables.map(function (t) { return [t.id, t.name, t.seats, C.zoneName(state.settings, t.zoneId), t.active]; }),
    C.LEGACY_TABLES.map(function (t) { return [t.id, "Սեղան " + t.id, t.seats, t.zone, true]; }));
  eq(state.settings.zones.length, 5);
  deepEq(state.reservations, LEGACY_RESERVATIONS, "reservations preserved as-is");
  eq(storage.getItem("tablebook_reservations"), raw, "loading never rewrites reservations");
  ok(state.settings.hours.every(function (d) { return !d.closed && d.open === "09:00" && d.close === "23:00"; }), "legacy hours 09–23");
});

test("persistence: settings changes survive save and reload", function () {
  const storage = new FakeStorage({ tablebook_reservations: JSON.stringify(LEGACY_RESERVATIONS) });
  let state = C.loadState(storage);
  let s = state.settings;
  s = C.saveZone(s, "Այգի", null).settings;
  const zoneId = s.zones[s.zones.length - 1].id;
  const added = C.saveTable(s, state.reservations, { name: "Այգու սեղան", seats: 8, zoneId: zoneId, active: true }, null);
  s = added.settings;
  s = C.saveTable(s, state.reservations, { name: "Սեղան 7", seats: 4, zoneId: "z3", active: false }, 7).settings;
  s = C.saveHours(s, withHours(s, 0, { closed: true, open: "09:00", close: "23:00" }).hours).settings;
  C.saveSettings(storage, s);

  state = C.loadState(storage);
  eq(state.migrated, false);
  deepEq(state.settings, s, "reloaded settings equal saved settings");
  eq(C.getTable(state.settings, 11).name, "Այգու սեղան");
  eq(C.getTable(state.settings, 7).active, false);
  eq(state.settings.hours[0].closed, true);
  eq(state.settings.nextTableId, 12);
});

test("persistence: corrupt settings are backed up, defaults restored, reservations kept", function () {
  const storage = new FakeStorage({ tablebook_reservations: JSON.stringify(LEGACY_RESERVATIONS), tablebook_settings: "{not json" });
  const state = C.loadState(storage);
  deepEq(state.warnings, ["settings-corrupt"]);
  const backup = storage.keys().find(function (k) { return k.indexOf("tablebook_settings_backup_") === 0; });
  ok(backup, "backup key created");
  eq(storage.getItem(backup), "{not json");
  eq(state.settings.tables.length, 10);
  eq(state.reservations.length, 3);
});

test("persistence: corrupt reservations are backed up instead of being lost", function () {
  const storage = new FakeStorage({ tablebook_reservations: "[{broken" });
  const state = C.loadState(storage);
  deepEq(state.warnings, ["reservations-corrupt"]);
  deepEq(state.reservations, []);
  const backup = storage.keys().find(function (k) { return k.indexOf("tablebook_reservations_backup_") === 0; });
  ok(backup, "backup key created");
  eq(storage.getItem(backup), "[{broken");
});

test("persistence: a reservation on an unknown table id gets a restored inactive table with that id", function () {
  const list = LEGACY_RESERVATIONS.concat([{ id: "x", name: "Ն", phone: "", date: TOMORROW, time: "12:00", duration: 60,
    guests: 8, tableId: 42, notes: "", status: "completed" }]);
  const state = C.loadState(new FakeStorage({ tablebook_reservations: JSON.stringify(list) }));
  const t = C.getTable(state.settings, 42);
  ok(t, "table 42 exists");
  eq(t.active, false);
  eq(t.seats, 8, "fits its reservations");
  eq(state.settings.nextTableId, 43);
  eq(state.reservations[3].tableId, 42, "reservation keeps table id");
});

test("persistence: normalizeSettings repairs invalid entries without losing valid ones", function () {
  const s = C.normalizeSettings({
    zones: [{ id: "z1", name: "Սրահ" }, { id: "z1", name: "Կրկնօրինակ" }, { name: "Առանց id" }],
    tables: [{ id: 1, name: "Ա", seats: 4, zoneId: "z1" }, { id: 1, name: "Կրկնօրինակ" }, { id: "abc" },
      { id: 2, name: "", seats: 99, zoneId: "missing", active: false }],
    hours: [{ open: "25:00", close: "10:00" }, {}, {}, {}, {}, {}, { closed: true, open: "10:00", close: "12:00" }],
    nextTableId: 1
  }, []);
  deepEq(s.zones, [{ id: "z1", name: "Սրահ" }]);
  eq(s.tables.length, 2);
  deepEq(C.getTable(s, 2), { id: 2, name: "Սեղան 2", seats: 20, zoneId: null, active: false, deleted: false });
  deepEq(s.hours[0], { closed: false, open: "09:00", close: "23:00" });
  deepEq(s.hours[6], { closed: true, open: "10:00", close: "12:00" });
  eq(s.nextTableId, 3);
});

test("persistence: empty storage starts with default settings", function () {
  const state = C.loadState(new FakeStorage());
  eq(state.migrated, true);
  eq(state.settings.tables.length, 10);
  deepEq(state.reservations, []);
});

/* =========================================================
   6. ԻՆՏԵԳՐԱՑԻԱ — իրական հավելվածը iframe-ում
   ========================================================= */

function localToday() {
  const d = new Date();
  return d.getFullYear() + "-" + C.pad(d.getMonth() + 1) + "-" + C.pad(d.getDate());
}
function localDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.getFullYear() + "-" + C.pad(d.getMonth() + 1) + "-" + C.pad(d.getDate());
}

function loadApp() {
  return new Promise(function (resolve, reject) {
    const old = document.getElementById("app-frame");
    if (old) old.remove();
    const frame = document.createElement("iframe");
    frame.id = "app-frame";
    frame.onload = function () { resolve(frame.contentWindow); };
    frame.onerror = reject;
    frame.src = "../index.html?t=" + Date.now();
    document.body.appendChild(frame);
  });
}

const integration = location.protocol.indexOf("http") === 0;

function itest(name, fn) {
  test(name, integration ? fn : function () { const e = new Error("requires http://"); e.skip = true; throw e; });
}

itest("integration: legacy localStorage loads in the real app; settings are migrated and saved", async function () {
  localStorage.clear();
  const legacy = [
    { id: "i1", name: "Արամ", phone: "+374 91 123456", date: localDays(1), time: "12:00", duration: 90, guests: 6, tableId: 9, notes: "", status: "reserved", createdAt: "x" },
    { id: "i2", name: "Մարիամ", phone: "+374 91 123456", date: localDays(-1), time: "18:00", duration: 90, guests: 3, tableId: 6, notes: "", status: "completed", createdAt: "x" }
  ];
  const raw = JSON.stringify(legacy);
  localStorage.setItem("tablebook_reservations", raw);
  localStorage.setItem("tablebook_seeded", "1");

  const w = await loadApp();
  const doc = w.document;
  eq(doc.querySelectorAll("#tables-grid .table-card").length, 10, "table cards");
  eq(doc.getElementById("stat-total").textContent, "10", "dashboard total");
  eq(doc.querySelectorAll("#mini-map .mini-table").length, 10, "mini map");
  eq(doc.querySelectorAll("#tables-grid .zone-group").length, 5, "grouped by 5 zones");
  const saved = JSON.parse(localStorage.getItem("tablebook_settings"));
  eq(saved.tables.length, 10, "settings persisted");
  eq(localStorage.getItem("tablebook_reservations"), raw, "reservations untouched by migration");
  eq(doc.querySelectorAll("#history-body tr").length, 2, "history rows");
});

itest("integration: Settings UI blocks disabling/deleting a booked table and persists a new table", async function () {
  const w = await loadApp(); // the previous test left a reservation on table 9
  const doc = w.document;
  const before = localStorage.getItem("tablebook_settings");

  w.toggleTableActive(9);
  eq(localStorage.getItem("tablebook_settings"), before, "disable blocked");
  ok(doc.querySelector("#toasts .toast.error"), "error toast shown");
  w.requestDeleteTable(9);
  ok(!doc.getElementById("confirm-modal").classList.contains("open"), "delete blocked before confirmation");
  eq(localStorage.getItem("tablebook_settings"), before);

  w.openTableForm(null);
  doc.getElementById("t-name").value = "Տեռասի մեծ սեղան";
  doc.getElementById("t-seats").value = "8";
  doc.getElementById("t-zone").value = "z2";
  doc.getElementById("table-edit-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  const saved = JSON.parse(localStorage.getItem("tablebook_settings"));
  const added = saved.tables.find(function (t) { return t.id === 11; });
  ok(added && added.name === "Տեռասի մեծ սեղան" && added.seats === 8 && added.zoneId === "z2", "table 11 persisted");
  eq(doc.getElementById("stat-total").textContent, "11");

  // Reload: the new table survives and is bookable for 8 guests
  const w2 = await loadApp();
  eq(w2.document.querySelectorAll("#tables-grid .table-card").length, 11, "after reload");
  w2.openReservationForm({ mode: "new" });
  eq(w2.document.getElementById("f-guests").max, "8", "guest limit follows the largest table");
});

itest("integration: closing today in Settings blocks a walk-in and keeps reservations", async function () {
  const w = await loadApp();
  const doc = w.document;
  const reservationsBefore = localStorage.getItem("tablebook_reservations");
  const todayIndex = new Date().getDay();
  const row = doc.querySelector('#hours-list .hours-row[data-day="' + todayIndex + '"]');
  const toggle = row.querySelector(".h-open-toggle");
  toggle.checked = false;
  toggle.dispatchEvent(new w.Event("input", { bubbles: true }));
  ok(row.querySelector(".h-open").disabled, "time inputs disabled when closed");
  doc.getElementById("hours-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  // A confirmation may appear if an active booking falls on this weekday
  if (doc.getElementById("confirm-modal").classList.contains("open")) doc.getElementById("confirm-ok").click();
  eq(JSON.parse(localStorage.getItem("tablebook_settings")).hours[todayIndex].closed, true, "closed day saved");
  eq(localStorage.getItem("tablebook_reservations"), reservationsBefore, "reservations unchanged");

  w.openReservationForm({ mode: "walkin", tableId: 1 });
  doc.getElementById("f-table").value = "1";
  doc.getElementById("reservation-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  const err = doc.getElementById("form-error");
  ok(!err.hidden && err.textContent.indexOf("փակ է") !== -1, "walk-in rejected: " + err.textContent);
  localStorage.clear();
});

/* ---------- Runner ---------- */
(async function run() {
  const list = document.getElementById("results");
  let passed = 0, failed = 0, skipped = 0;
  const lines = [];
  for (const t of tests) {
    const li = document.createElement("li");
    try {
      await t.fn();
      passed++;
      li.className = "pass";
      li.textContent = "✓ " + t.name;
      lines.push("PASS " + t.name);
    } catch (e) {
      if (e && e.skip) {
        skipped++;
        li.className = "skip";
        li.textContent = "– " + t.name + " (" + e.message + ")";
        lines.push("SKIP " + t.name);
      } else {
        failed++;
        li.className = "fail";
        li.textContent = "✗ " + t.name + "\n   " + (e && e.message);
        lines.push("FAIL " + t.name + " :: " + (e && e.message));
      }
    }
    list.appendChild(li);
  }
  const summary = "SUMMARY passed=" + passed + " failed=" + failed + " skipped=" + skipped;
  document.getElementById("summary").textContent = summary;
  lines.push(summary);
  if (integration) {
    try {
      await fetch("/__results", { method: "POST", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: lines.join("\n") });
    } catch (e) { /* ձեռքով բացելիս սերվեր չկա */ }
  }
})();
