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

/* =========================================================
   7. ԿԵՍԳԻՇԵՐՆ ԱՆՑՆՈՂ ԺԱՄԵՐ ԵՎ ԱՄՐԱԳՐՈՒՄՆԵՐ
   ========================================================= */

const FRIDAY = "2027-01-08";
const SATURDAY_AFTER = "2027-01-09";
function overnightFriday(saturday) {
  let s = withHours(C.defaultSettings(), 5, { closed: false, open: "18:00", close: "02:00" });
  if (saturday) s = withHours(s, 6, saturday);
  return s;
}

test("overnight: an 18:00–02:00 shift accepts bookings before and across midnight", function () {
  const s = overnightFriday();
  noErrors(validate(form({ date: FRIDAY, time: "23:30", duration: 90 }), { settings: s }), "23:30–01:00");
  noErrors(validate(form({ date: FRIDAY, time: "23:00", duration: 180 }), { settings: s }), "ends exactly at 02:00");
  hasError(validate(form({ date: FRIDAY, time: "23:30", duration: 180 }), { settings: s }), "18:00–02:00 (հաջորդ օրը)");
  hasError(validate(form({ date: FRIDAY, time: "17:30", duration: 60 }), { settings: s }), "18:00–02:00");
  hasError(validate(form({ date: FRIDAY, time: "01:00", duration: 60 }), { settings: s }),
    "18:00–02:00", "Friday 01:00 belongs to Thursday, which closes at 23:00");
});

test("overnight: after-midnight bookings on the next date use the previous day's shift", function () {
  const s = overnightFriday();
  noErrors(validate(form({ date: SATURDAY_AFTER, time: "00:30", duration: 60 }), { settings: s }), "Sat 00:30 in Fri shift");
  hasError(validate(form({ date: SATURDAY_AFTER, time: "01:30", duration: 60 }), { settings: s }), "00:00–02:00");
  noErrors(validate(form({ date: SATURDAY_AFTER, time: "09:00", duration: 60 }), { settings: s }), "Saturday's own hours");
  const closedSat = overnightFriday({ closed: true, open: "09:00", close: "23:00" });
  noErrors(validate(form({ date: SATURDAY_AFTER, time: "00:30", duration: 60 }), { settings: closedSat }),
    "spillover works even if Saturday is closed");
  const err = validate(form({ date: SATURDAY_AFTER, time: "12:00", duration: 60 }), { settings: closedSat });
  hasError(err, "00:00–02:00");
});

test("overnight: schedule validation accepts overnight, rejects equal times and overlaps", function () {
  noErrors(C.validateHours(overnightFriday().hours));
  const equal = withHours(C.defaultSettings(), 5, { closed: false, open: "18:00", close: "18:00" }).hours;
  hasError(C.validateHours(equal), "չեն կարող նույնը լինել");
  const overlap = withHours(C.defaultSettings(), 5, { closed: false, open: "18:00", close: "10:00" }).hours; // Sat opens 09:00
  hasError(C.validateHours(overlap), "Շաբաթ օրվա բացումը (09:00)");
  const fine = overnightFriday({ closed: true, open: "09:00", close: "23:00" }).hours;
  fine[5].close = "10:00";
  noErrors(C.validateHours(fine), "no overlap when the next day is closed");
  const n = C.normalizeSettings({ zones: [], tables: [], hours: overnightFriday().hours }, []);
  deepEq(n.hours[5], { closed: false, open: "18:00", close: "02:00" }, "normalize keeps overnight hours");
});

test("overnight: conflicts are detected across midnight in both directions", function () {
  const s = overnightFriday();
  const late = res({ tableId: 1, date: FRIDAY, time: "23:30", duration: 120 }); // until Sat 01:30
  const errors = validate(form({ tableId: 1, date: SATURDAY_AFTER, time: "00:30", duration: 60 }), { settings: s, reservations: [late] });
  hasError(errors, "այդ ժամին արդեն զբաղված է (" + FRIDAY + " 23:30–01:30 (+1)");
  noErrors(validate(form({ tableId: 1, date: SATURDAY_AFTER, time: "01:30", duration: 30 }), { settings: s, reservations: [late] }));
  noErrors(validate(form({ tableId: 2, date: SATURDAY_AFTER, time: "00:30", duration: 60 }), { settings: s, reservations: [late] }));
  const early = res({ tableId: 3, date: SATURDAY_AFTER, time: "00:30", duration: 60 });
  hasError(validate(form({ tableId: 3, date: FRIDAY, time: "23:30", duration: 90 }), { settings: s, reservations: [early] }),
    "այդ ժամին արդեն զբաղված է");
});

test("overnight: end-time labels, late status, arrival and seated overstay after midnight", function () {
  eq(C.minutesToTime(25 * 60), "01:00");
  eq(C.endTimeLabel({ time: "23:30", duration: 90 }), "01:00 (+1)");
  eq(C.endTimeLabel({ time: "20:00", duration: 90 }), "21:30");
  eq(C.addDays("2026-12-31", 1), "2027-01-01");
  const yesterday = "2027-01-03";
  const r = res({ date: yesterday, time: "23:30", duration: 90 }); // until 01:00 today
  eq(C.isLate(r, { today: TODAY, nowMin: 30 }), false, "not late at 00:30");
  eq(C.canArrive(r, { today: TODAY, nowMin: 30 }), true, "can still arrive at 00:30");
  eq(C.isLate(r, { today: TODAY, nowMin: 60 }), true, "late at 01:00");
  eq(C.canArrive(r, { today: TODAY, nowMin: 60 }), false);
  const seated = res({ tableId: 6, date: yesterday, time: "23:00", duration: 60, status: "seated" });
  const ctx = { today: TODAY, nowMin: 30 };
  ok(C.findConflict([seated], 6, TODAY, "00:30", 60, null, ctx), "yesterday's seated guest still blocks at 00:30");
  eq(C.findConflict([seated], 6, TODAY, "00:45", 60, null, ctx), undefined, "free from now + 15");
});

/* =========================================================
   8. «ՉԵԿԱՎ» (no-show)
   ========================================================= */

test("no-show: only a started reservation can be marked; history fields are preserved", function () {
  const ctx = { today: TODAY, nowMin: NOW };
  const started = res({ date: TODAY, time: "09:30", tableId: 9, guests: 5, notes: "VIP" });
  const future = res({ date: TODAY, time: "10:30" });
  const seated = res({ date: TODAY, time: "09:00", status: "seated" });
  eq(C.canMarkNoShow(future, ctx), false, "not before start");
  eq(C.markNoShow(future, ctx), false);
  eq(future.status, "reserved");
  eq(C.canMarkNoShow(seated, ctx), false, "not for seated guests");
  const before = JSON.parse(JSON.stringify(started));
  eq(C.markNoShow(started, ctx, "2027-01-04T10:00:00.000Z"), true);
  eq(started.status, "noshow");
  eq(started.noShowAt, "2027-01-04T10:00:00.000Z");
  delete before.status;
  const after = JSON.parse(JSON.stringify(started));
  delete after.status; delete after.noShowAt;
  deepEq(after, before, "all other fields unchanged");
  eq(C.isActive(started), false);
  eq(C.isLate(started, ctx), false, "no longer shown as late");
});

test("no-show: the table is released for new bookings, disabling and deletion", function () {
  const ctx = { today: TODAY, nowMin: NOW };
  const s = C.defaultSettings();
  const r = res({ date: TODAY, time: "09:30", duration: 120, tableId: 4 });
  const list = [r];
  hasError(validate(form({ tableId: 4, date: TODAY, time: "10:30", duration: 60 }), { reservations: list }), "զբաղված է");
  hasError(C.deleteTable(s, list, 4).errors, "նշեք «Չեկավ»", "error suggests no-show");
  C.markNoShow(r, ctx);
  eq(C.findConflict(list, 4, TODAY, "10:30", 60, null, ctx), undefined, "no conflict after no-show");
  noErrors(validate(form({ tableId: 4, date: TODAY, time: "10:30", duration: 60 }), { reservations: list }));
  eq(C.saveTable(s, list, { name: "Սեղան 4", seats: 2, zoneId: "z2", active: false }, 4).ok, true, "can disable");
  const del = C.deleteTable(s, list, 4);
  eq(del.ok, true, "can delete");
  eq(del.softDeleted, true, "kept for history");
  eq(C.getTable(del.settings, 4).name, "Սեղան 4");
});

test("no-show: status survives save and reload with the original table id", function () {
  const r = res({ date: TODAY, time: "09:30", tableId: 7 });
  C.markNoShow(r, { today: TODAY, nowMin: NOW }, "stamp");
  const storage = new FakeStorage();
  C.saveReservations(storage, [r]);
  const state = C.loadState(storage);
  eq(state.reservations[0].status, "noshow");
  eq(state.reservations[0].noShowAt, "stamp");
  eq(state.reservations[0].tableId, 7);
  ok(C.getTable(state.settings, 7), "table still exists");
});

itest("integration: marking a late booking as No-show releases the table and keeps history", async function () {
  localStorage.clear();
  const late = { id: "n1", name: "Գոռ", phone: "+374 91 123456", date: localDays(-1), time: "10:00", duration: 90,
    guests: 2, tableId: 4, notes: "պատուհանի մոտ", status: "reserved", createdAt: "x" };
  localStorage.setItem("tablebook_reservations", JSON.stringify([late]));
  localStorage.setItem("tablebook_seeded", "1");
  const w = await loadApp();
  const doc = w.document;
  ok(doc.querySelector('#history-body .badge-late'), "shown as late first");
  w.requestDeleteTable(4);
  ok(!doc.getElementById("confirm-modal").classList.contains("open"), "late booking still blocks deletion");

  doc.querySelector('#history-body [data-action="noshow"][data-id="n1"]').click();
  ok(doc.getElementById("confirm-modal").classList.contains("open"), "confirmation shown");
  doc.getElementById("confirm-ok").click();

  const saved = JSON.parse(localStorage.getItem("tablebook_reservations"));
  eq(saved.length, 1, "history kept");
  eq(saved[0].status, "noshow");
  ok(saved[0].noShowAt, "timestamp saved");
  eq(saved[0].notes, "պատուհանի մոտ");
  eq(saved[0].tableId, 4);
  const badge = doc.querySelector("#history-body .badge-noshow");
  ok(badge && badge.textContent === "Չեկավ", "history badge");
  doc.getElementById("history-status").value = "noshow";
  doc.getElementById("history-status").dispatchEvent(new w.Event("change"));
  eq(doc.querySelectorAll("#history-body tr").length, 1, "filter by No-show");

  w.requestDeleteTable(4);
  ok(doc.getElementById("confirm-modal").classList.contains("open"), "table can now be deleted");
  w.closeModal("confirm-modal");

  // Hours form shows the next-day hint for an overnight shift
  w.switchView("settings");
  const row = doc.querySelector('#hours-list .hours-row[data-day="5"]');
  row.querySelector(".h-open").value = "18:00";
  row.querySelector(".h-close").value = "02:00";
  row.querySelector(".h-close").dispatchEvent(new w.Event("input", { bubbles: true }));
  eq(row.querySelector(".h-next").hidden, false, "next-day hint visible");
  doc.getElementById("hours-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  if (doc.getElementById("confirm-modal").classList.contains("open")) doc.getElementById("confirm-ok").click();
  deepEq(JSON.parse(localStorage.getItem("tablebook_settings")).hours[5], { closed: false, open: "18:00", close: "02:00" },
    "overnight hours saved from the UI");
  localStorage.clear();
});

/* =========================================================
   9. «ՉԵԿԱՎ»-Ի ՉԵՂԱՐԿՈՒՄ (undo no-show)
   ========================================================= */

function undoCtx(settings, reservations) {
  return { settings: settings || C.defaultSettings(), reservations: reservations, today: TODAY, nowMin: NOW };
}
function noShow(over) {
  const r = res(Object.assign({ date: TODAY, time: "09:30", duration: 120, tableId: 5, guests: 4, notes: "նշում" }, over || {}));
  C.markNoShow(r, { today: TODAY, nowMin: NOW }, "stamp");
  return r;
}

test("undo no-show: restores the reservation and blocks the table again", function () {
  const r = noShow();
  const list = [r];
  const before = JSON.parse(JSON.stringify(r));
  const result = C.undoNoShow(r, undoCtx(null, list), "undone");
  eq(result.ok, true);
  eq(r.status, "reserved");
  eq(r.noShowAt, undefined, "noShowAt removed");
  eq(r.noShowUndoneAt, "undone");
  ["id", "name", "phone", "date", "time", "duration", "guests", "tableId", "notes"].forEach(function (k) {
    eq(r[k], before[k], k + " preserved");
  });
  ok(C.findConflict(list, 5, TODAY, "10:30", 60, null, { today: TODAY, nowMin: NOW }), "slot is blocked again");
  eq(C.deleteTable(C.defaultSettings(), list, 5).ok, false, "table cannot be deleted again");
});

test("undo no-show: rejected when the released slot was booked by someone else", function () {
  const r = noShow();
  const other = res({ date: TODAY, time: "10:30", duration: 60, tableId: 5, name: "Նոր հյուր" });
  const errors = C.validateUndoNoShow(r, undoCtx(null, [r, other]));
  hasError(errors, "այդ ժամին արդեն զբաղված է");
  hasError(errors, "Նոր հյուր");
  const result = C.undoNoShow(r, undoCtx(null, [r, other]));
  eq(result.ok, false);
  eq(r.status, "noshow", "status unchanged");
  eq(r.noShowAt, "stamp");
  other.status = "cancelled";
  eq(C.undoNoShow(r, undoCtx(null, [r, other])).ok, true, "allowed once the slot is free again");
});

test("undo no-show: rejected when the table is seated across the slot or crosses midnight", function () {
  const r = noShow({ tableId: 3, guests: 2 });
  const seated = res({ date: TODAY, time: "09:45", duration: 60, tableId: 3, status: "seated" });
  hasError(C.validateUndoNoShow(r, undoCtx(null, [r, seated])), "զբաղված է");
  const late = noShow({ date: "2027-01-03", time: "23:30", duration: 120, tableId: 2, guests: 2 }); // until 01:30 today
  const early = res({ date: TODAY, time: "00:30", duration: 60, tableId: 2 });
  hasError(C.validateUndoNoShow(late, undoCtx(null, [late, early])), "զբաղված է", "overnight overlap");
});

test("undo no-show: rejected when the table is too small, disabled or deleted", function () {
  const r = noShow({ tableId: 9, guests: 6 });
  let s = C.saveTable(C.defaultSettings(), [r], { name: "Սեղան 9", seats: 4, zoneId: "z5", active: true }, 9).settings;
  hasError(C.validateUndoNoShow(r, undoCtx(s, [r])), "4 տեղանոց");
  s = C.saveTable(C.defaultSettings(), [r], { name: "Սեղան 9", seats: 6, zoneId: "z5", active: false }, 9).settings;
  hasError(C.validateUndoNoShow(r, undoCtx(s, [r])), "անջատված է");
  s = C.deleteTable(C.defaultSettings(), [r], 9).settings;
  hasError(C.validateUndoNoShow(r, undoCtx(s, [r])), "ջնջված է");
  eq(r.status, "noshow");
  noErrors(C.validateUndoNoShow(r, undoCtx(null, [r])), "fine with the original table");
});

test("undo no-show: only reservations marked No-show can be undone", function () {
  ["reserved", "seated", "completed", "cancelled"].forEach(function (status) {
    const r = res({ status: status });
    hasError(C.validateUndoNoShow(r, undoCtx(null, [r])), "նշված չէ «Չեկավ»", status);
    eq(C.undoNoShow(r, undoCtx(null, [r])).ok, false);
    eq(r.status, status);
  });
});

itest("integration: Undo No-show asks for confirmation, restores the booking, and refuses on conflict", async function () {
  localStorage.clear();
  const base = { phone: "+374 91 123456", date: localDays(1), time: "12:00", duration: 90, guests: 2, notes: "", createdAt: "x" };
  const list = [
    Object.assign({ id: "u1", name: "Անի", tableId: 1, status: "noshow", noShowAt: "x" }, base),
    Object.assign({ id: "u2", name: "Վահե", tableId: 2, status: "noshow", noShowAt: "x" }, base),
    Object.assign({ id: "u3", name: "Նարե", tableId: 2, status: "reserved" }, base)  // took table 2's slot
  ];
  localStorage.setItem("tablebook_reservations", JSON.stringify(list));
  localStorage.setItem("tablebook_seeded", "1");
  const w = await loadApp();
  const doc = w.document;

  // u1: confirmation → cancel → nothing changes
  doc.querySelector('#history-body [data-action="undo-noshow"][data-id="u1"]').click();
  ok(doc.getElementById("confirm-modal").classList.contains("open"), "confirmation shown");
  doc.querySelector("#confirm-modal [data-close-modal]").click();
  eq(JSON.parse(localStorage.getItem("tablebook_reservations"))[0].status, "noshow", "declining keeps No-show");

  // u1: confirm → restored
  doc.querySelector('#history-body [data-action="undo-noshow"][data-id="u1"]').click();
  doc.getElementById("confirm-ok").click();
  let saved = JSON.parse(localStorage.getItem("tablebook_reservations"));
  eq(saved[0].status, "reserved");
  ok(!("noShowAt" in saved[0]) && saved[0].noShowUndoneAt, "timestamps updated");
  ok(doc.querySelector('#history-body [data-action="cancel"][data-id="u1"]'), "normal actions are back");

  // u2: conflict with u3 → error toast, no confirmation, unchanged
  doc.querySelector('#history-body [data-action="undo-noshow"][data-id="u2"]').click();
  ok(!doc.getElementById("confirm-modal").classList.contains("open"), "no confirmation on conflict");
  const toasts = Array.prototype.map.call(doc.querySelectorAll("#toasts .toast.error"), function (t) { return t.textContent; });
  ok(toasts.some(function (t) { return t.indexOf("Նարե") !== -1; }), "error names the conflicting booking: " + JSON.stringify(toasts));
  saved = JSON.parse(localStorage.getItem("tablebook_reservations"));
  eq(saved[1].status, "noshow", "u2 unchanged");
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
