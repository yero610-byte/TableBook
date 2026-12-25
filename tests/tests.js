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

function loadApp(width) {
  return new Promise(function (resolve, reject) {
    const old = document.getElementById("app-frame");
    if (old) old.remove();
    const frame = document.createElement("iframe");
    frame.id = "app-frame";
    if (width) frame.style.width = width + "px";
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

/* =========================================================
   10. ՕՐԱՑՈՒՅՑ — տրամաբանություն (calendar.js)
   ========================================================= */

const K = window.TableBookCalendar;
const CTX = { today: TODAY, nowMin: NOW };
const abs = function (date, time) { return C.absMinutes(date, time); };

test("calendar: business window for normal, overnight and closed days", function () {
  const s = overnightFriday();
  deepEq(K.businessWindow(s, TODAY), { start: abs(TODAY, "09:00"), end: abs(TODAY, "23:00") });
  deepEq(K.businessWindow(s, FRIDAY), { start: abs(FRIDAY, "18:00"), end: abs(FRIDAY, "00:00") + 26 * 60 });
  eq(K.businessWindow(withHours(s, 0, { closed: true, open: "09:00", close: "23:00" }), SUNDAY), null);
});

test("calendar: day layout uses 15-minute slots across the opening hours", function () {
  const L = K.dayLayout(C.defaultSettings(), [], TODAY, CTX);
  eq(L.closed, false);
  eq(L.slots, 56, "09:00–23:00 = 14 h × 4");
  eq(L.start, abs(TODAY, "09:00"));
  eq(K.slotAbs(L, 4), abs(TODAY, "10:00"));
  const night = K.dayLayout(overnightFriday(), [], FRIDAY, CTX);
  eq(night.slots, 32, "18:00–02:00 = 8 h × 4");
  eq(C.minutesToTime(K.slotAbs(night, 31) % C.DAY), "01:45", "last slot after midnight");
});

test("calendar: overnight bookings belong to the shift's day, not the calendar date", function () {
  const s = overnightFriday();
  const late = res({ id: "late", tableId: 2, date: FRIDAY, time: "23:30", duration: 120 });
  const after = res({ id: "after", tableId: 3, date: SATURDAY_AFTER, time: "00:30", duration: 60 });
  const morning = res({ id: "morning", tableId: 3, date: SATURDAY_AFTER, time: "10:00", duration: 60 });
  const fri = K.dayLayout(s, [late, after, morning], FRIDAY, CTX);
  const ids = fri.bookings.map(function (b) { return b.reservation.id; });
  deepEq(ids, ["late", "after"], "Friday shows both overnight bookings");
  const b = fri.bookings[0];
  eq(b.startSlot, 22, "23:30 is slot 22 from 18:00");
  eq(b.endSlot, 30, "ends 01:30");
  eq(b.crossesMidnight, true);
  eq(b.clippedEnd, false);
  const sat = K.dayLayout(s, [late, after, morning], SATURDAY_AFTER, CTX);
  deepEq(sat.bookings.map(function (x) { return x.reservation.id; }), ["morning"], "Saturday shows only its own shift");
});

test("calendar: bookings outside opening hours extend the range; closed days are marked", function () {
  const early = res({ id: "early", tableId: 1, date: TODAY, time: "07:00", duration: 60 });
  const L = K.dayLayout(C.defaultSettings(), [early], TODAY, CTX);
  eq(L.start, abs(TODAY, "07:00"));
  eq(L.slots, 64);
  eq(L.bookings[0].startSlot, 0);
  eq(K.slotState(L, C.getTable(C.defaultSettings(), 2), 0, CTX), "closed", "07:00 is outside opening hours");
  const closed = withHours(C.defaultSettings(), 0, { closed: true, open: "09:00", close: "23:00" });
  eq(K.dayLayout(closed, [], SUNDAY, CTX).closed, true);
  const stray = res({ id: "stray", date: SUNDAY, time: "12:00", duration: 60 });
  const withStray = K.dayLayout(closed, [stray], SUNDAY, CTX);
  eq(withStray.closed, false, "a stored booking on a closed day is still shown");
  eq(withStray.window, null);
  eq(K.slotState(withStray, C.getTable(closed, 2), 0, CTX), "closed");
});

test("calendar: colour kinds and lanes; cancelled bookings are hidden", function () {
  const list = [
    res({ id: "a", date: TODAY, time: "12:00" }),
    res({ id: "b", date: TODAY, time: "09:30", tableId: 2, status: "seated" }),
    res({ id: "c", date: TODAY, time: "09:00", duration: 60, tableId: 3 }),               // ended at 10:00 → late
    res({ id: "d", date: TODAY, time: "09:00", duration: 60, tableId: 4, status: "completed" }),
    res({ id: "e", date: TODAY, time: "09:00", duration: 60, tableId: 5, status: "noshow" }),
    res({ id: "f", date: TODAY, time: "13:00", tableId: 6, status: "cancelled" })
  ];
  const L = K.dayLayout(C.defaultSettings(), list, TODAY, CTX);
  const by = {};
  L.bookings.slice().sort(function (x, y) { return x.reservation.id < y.reservation.id ? -1 : 1; })
    .forEach(function (b) { by[b.reservation.id] = b.lane + "/" + b.kind; });
  deepEq(by, { a: "main/reserved", b: "main/seated", c: "main/late", d: "history/completed", e: "history/noshow" });
});

test("calendar: slot states — booked, free after No-show, past, inactive table", function () {
  const s = C.defaultSettings();
  const list = [
    res({ date: TODAY, time: "12:00", duration: 90, tableId: 1 }),
    res({ date: TODAY, time: "10:00", duration: 60, tableId: 2, status: "noshow" })
  ];
  const L = K.dayLayout(s, list, TODAY, CTX);
  const t1 = C.getTable(s, 1), t2 = C.getTable(s, 2);
  eq(K.slotState(L, t1, 12, CTX), "booked", "12:00");
  eq(K.slotState(L, t1, 17, CTX), "booked", "13:15");
  eq(K.slotState(L, t1, 18, CTX), "free", "13:30");
  eq(K.slotState(L, t2, 4, CTX), "free", "No-show releases 10:00");
  eq(K.slotState(L, t2, 3, CTX), "past", "09:45 at 10:00");
  eq(K.slotState(L, t2, 0, CTX), "past");
  const off = C.saveTable(s, [], { name: "Սեղան 7", seats: 4, zoneId: "z3", active: false }, 7).settings;
  eq(K.slotState(K.dayLayout(off, [], TODAY, CTX), C.getTable(off, 7), 20, CTX), "closed", "inactive table");
});

test("calendar: a seated overstay occupies slots until now + 15 like the conflict check", function () {
  const s = C.defaultSettings();
  const seated = res({ date: TODAY, time: "09:00", duration: 30, tableId: 6, status: "seated" }); // ended 09:30
  const L = K.dayLayout(s, [seated], TODAY, CTX);
  const b = L.bookings[0];
  eq(b.overstay, true);
  eq(b.end, abs(TODAY, "10:15"));
  eq(K.slotState(L, C.getTable(s, 6), 4, CTX), "booked", "10:00");
  eq(K.slotState(L, C.getTable(s, 6), 5, CTX), "free", "10:15");
  eq(C.findConflict([seated], 6, TODAY, "10:00", 15, null, CTX) !== undefined, true, "consistent with findConflict");
  eq(C.findConflict([seated], 6, TODAY, "10:15", 15, null, CTX), undefined);
});

test("calendar: free duration and suggested form duration", function () {
  const s = C.defaultSettings();
  const L = K.dayLayout(s, [res({ date: TODAY, time: "12:00", tableId: 1 })], TODAY, CTX);
  eq(K.freeDuration(L, 1, abs(TODAY, "11:00")), 60);
  eq(K.freeDuration(L, 1, abs(TODAY, "10:00")), 120);
  eq(K.freeDuration(L, 2, abs(TODAY, "22:00")), 60, "until closing");
  eq(K.suggestDuration(60), 60);
  eq(K.suggestDuration(75), 60);
  eq(K.suggestDuration(120), 90);
  eq(K.suggestDuration(45), 60, "minimum option; validation reports the conflict");
});

test("calendar: a free slot after midnight pre-fills the next date and passes validation", function () {
  const s = overnightFriday();
  const L = K.dayLayout(s, [], FRIDAY, CTX);
  const at = K.slotDateTime(K.slotAbs(L, 27)); // 18:00 + 27×15 = 00:45
  deepEq(at, { date: SATURDAY_AFTER, time: "00:45" });
  const duration = K.suggestDuration(K.freeDuration(L, 4, K.slotAbs(L, 27)));
  eq(duration, 60, "75 free minutes until 02:00");
  noErrors(validate(form({ date: at.date, time: at.time, duration: duration, tableId: 4 }), { settings: s }));
  deepEq(K.slotDateTime(K.slotAbs(L, 0)), { date: FRIDAY, time: "18:00" });
});

test("calendar: week dates start on Monday, also across the year boundary", function () {
  deepEq(K.weekDates(TODAY), ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"]);
  const w = K.weekDates("2027-01-03"); // Sunday
  eq(w[0], "2026-12-28");
  eq(w[6], "2027-01-03");
});

test("calendar: zone filter, zone options, inactive and deleted tables", function () {
  let s = C.defaultSettings();
  const ids = function (list) { return list.map(function (t) { return t.id; }); };
  deepEq(ids(K.tablesForView(s, [], "z5")), [9, 10]);
  eq(K.tablesForView(s, [], "all").length, 10);
  deepEq(ids(K.tablesForView(s, [], "none")), []);
  deepEq(K.zoneOptions(s).map(function (z) { return z.id; }), ["z1", "z2", "z3", "z4", "z5"]);
  s = C.saveTable(s, [], { name: "Սեղան 1", seats: 2, zoneId: "z1", active: false }, 1).settings;
  deepEq(ids(K.tablesForView(s, [], "z1")), [2], "inactive table hidden");
  deepEq(ids(K.tablesForView(s, [1], "z1")), [1, 2], "…unless it has bookings in view");
  s = C.deleteTable(s, [res({ tableId: 2, status: "completed" })], 2).settings;
  deepEq(ids(K.tablesForView(s, [2], "z1")), [2], "deleted table with history is shown (inactive 1 hidden)");
  deepEq(ids(K.tablesForView(s, [], "z1")), [], "deleted table without bookings in view is hidden");
  s.zones = s.zones.filter(function (z) { return z.id !== "z4"; }); // table 8 → no zone
  ok(K.zoneOptions(s).some(function (z) { return z.id === "none"; }), "'no zone' option");
  deepEq(ids(K.tablesForView(s, [], "none")), [8]);
});

/* =========================================================
   11. ՕՐԱՑՈՒՅՑ — E2E իրական էջում
   ========================================================= */

function seedApp(reservationsList, settingsObj) {
  localStorage.clear();
  localStorage.setItem("tablebook_reservations", JSON.stringify(reservationsList));
  localStorage.setItem("tablebook_seeded", "1");
  if (settingsObj) localStorage.setItem("tablebook_settings", JSON.stringify(settingsObj));
}
function calRow(doc, tableId) {
  return doc.querySelector('#cal-body .cal-track[data-table="' + tableId + '"]');
}
function submit(w, id) {
  w.document.getElementById(id).dispatchEvent(new w.Event("submit", { cancelable: true }));
}

itest("e2e calendar: day grid, prefilled booking from a free slot, conflict-aware duration", async function () {
  const tomorrow = localDays(1);
  seedApp([{ id: "c1", name: "Լուսինե", phone: "+374 91 123456", date: tomorrow, time: "14:00", duration: 120,
    guests: 4, tableId: 5, notes: "", status: "reserved", createdAt: "x" }]);
  const w = await loadApp();
  const doc = w.document;
  doc.querySelector('.nav-btn[data-view="calendar"]').click();
  ok(doc.getElementById("view-calendar").classList.contains("active"), "calendar view open");
  doc.querySelector('[data-action="cal-nav"][data-dir="1"]').click();
  eq(doc.getElementById("cal-date").value, tomorrow, "next-day navigation");

  eq(doc.querySelectorAll("#cal-body .cal-row:not(.cal-head)").length, 10, "one row per active table");
  eq(doc.querySelectorAll("#cal-body .cal-hour").length, 14, "hour labels 09–22");
  const block = doc.querySelector('#cal-body .cal-booking[data-id="c1"]');
  ok(block && block.classList.contains("k-reserved"), "reserved booking colour");
  ok(block.getAttribute("style").indexOf("grid-column:21 / 29") !== -1, "14:00–16:00 → columns 21–29: " + block.getAttribute("style"));
  ok(!calRow(doc, 5).querySelector('[data-abs="' + C.absMinutes(tomorrow, "14:00") + '"]'), "no free slot under the booking");

  calRow(doc, 5).querySelector('[data-abs="' + C.absMinutes(tomorrow, "13:00") + '"]').click();
  ok(doc.getElementById("reservation-modal").classList.contains("open"), "form opened");
  eq(doc.getElementById("f-date").value, tomorrow);
  eq(doc.getElementById("f-time").value, "13:00");
  eq(doc.getElementById("f-duration").value, "60", "shortened to fit before 14:00");
  eq(doc.getElementById("f-table").value, "5");
  doc.getElementById("f-name").value = "Արմեն";
  doc.getElementById("f-phone").value = "091 123456";
  submit(w, "reservation-form");
  ok(!doc.getElementById("reservation-modal").classList.contains("open"), "saved: " + doc.getElementById("form-error").textContent);
  const saved = JSON.parse(localStorage.getItem("tablebook_reservations"));
  const created = saved.find(function (r) { return r.name === "Արմեն"; });
  ok(created && created.date === tomorrow && created.time === "13:00" && created.duration === 60 && created.tableId === 5, "persisted");
  ok(doc.querySelector('#cal-body .cal-booking[data-id="' + created.id + '"]'), "new booking drawn");
  ok(!calRow(doc, 5).querySelector('[data-abs="' + C.absMinutes(tomorrow, "13:30") + '"]'), "slot now taken");

  // Validation is unchanged: a too-long booking from a slot is still rejected
  calRow(doc, 5).querySelector('[data-abs="' + C.absMinutes(tomorrow, "12:00") + '"]').click();
  doc.getElementById("f-duration").value = "120";
  doc.getElementById("f-duration").dispatchEvent(new w.Event("input"));
  doc.getElementById("f-name").value = "Կրկնակի";
  doc.getElementById("f-phone").value = "091 123456";
  doc.getElementById("f-table").innerHTML += '<option value="5">force</option>';
  doc.getElementById("f-table").value = "5";
  submit(w, "reservation-form");
  ok(doc.getElementById("form-error").textContent.indexOf("զբաղված է") !== -1, "conflict rejected");
  w.closeModal("reservation-modal");
  localStorage.clear();
});

itest("e2e calendar: clicking a booking opens details with working actions", async function () {
  const tomorrow = localDays(1);
  seedApp([
    { id: "d1", name: "Սոնա", phone: "+374 91 123456", date: tomorrow, time: "14:00", duration: 120, guests: 4, tableId: 5, notes: "Տորթ", status: "reserved", createdAt: "x" },
    { id: "d2", name: "Էդգար", phone: "+374 91 123456", date: tomorrow, time: "18:00", duration: 90, guests: 2, tableId: 1, notes: "", status: "reserved", createdAt: "x" }
  ]);
  const w = await loadApp();
  const doc = w.document;
  w.switchView("calendar");
  w.calSetDate(tomorrow);
  doc.querySelector('#cal-body .cal-booking[data-id="d1"]').click();
  const modal = doc.getElementById("booking-modal");
  ok(modal.classList.contains("open"), "details open");
  eq(doc.getElementById("booking-modal-title").textContent, "Սոնա");
  const text = doc.getElementById("booking-modal-body").textContent;
  ok(text.indexOf("14:00–16:00") !== -1 && text.indexOf("Տորթ") !== -1 && text.indexOf("Սեղան 5") !== -1, text);
  ok(!modal.querySelector('[data-action="arrive"]'), "no arrival for tomorrow");

  modal.querySelector('[data-action="cancel"]').click();
  doc.getElementById("confirm-ok").click();
  eq(JSON.parse(localStorage.getItem("tablebook_reservations"))[0].status, "cancelled");
  ok(modal.classList.contains("open") && modal.querySelector(".badge-cancelled"), "details refreshed after the action");
  ok(!doc.querySelector('#cal-body .cal-booking[data-id="d1"]'), "cancelled booking removed from the grid");
  ok(calRow(doc, 5).querySelector('[data-abs="' + C.absMinutes(tomorrow, "14:00") + '"]'), "slot free again");
  w.closeModal("booking-modal");

  doc.querySelector('#cal-body .cal-booking[data-id="d2"]').click();
  modal.querySelector('[data-action="edit"]').click();
  ok(!modal.classList.contains("open") && doc.getElementById("reservation-modal").classList.contains("open"), "edit opens the form");
  eq(doc.getElementById("f-name").value, "Էդգար");
  w.closeModal("reservation-modal");
  localStorage.clear();
});

itest("e2e calendar: overnight shift shows bookings across midnight and pre-fills after-midnight slots", async function () {
  const d = localDays(2), next = localDays(3);
  const wd = new Date(d + "T00:00:00").getDay();
  const s = C.defaultSettings();
  s.hours[wd] = { closed: false, open: "18:00", close: "02:00" };
  seedApp([
    { id: "n1", name: "Գիշեր", phone: "+374 91 123456", date: d, time: "23:30", duration: 120, guests: 2, tableId: 2, notes: "", status: "reserved", createdAt: "x" },
    { id: "n2", name: "Ուշ", phone: "+374 91 123456", date: next, time: "00:15", duration: 60, guests: 2, tableId: 3, notes: "", status: "reserved", createdAt: "x" }
  ], s);
  const w = await loadApp();
  const doc = w.document;
  w.switchView("calendar");
  const input = doc.getElementById("cal-date");
  input.value = d;
  input.dispatchEvent(new w.Event("change"));
  ok(doc.getElementById("cal-subtitle").textContent.indexOf("18:00–02:00 (հաջորդ օրը)") !== -1, "overnight hours in subtitle");
  ok(doc.querySelector("#cal-body .cal-grid").getAttribute("style").indexOf("--slots:32") !== -1, "18:00–02:00 = 32 slots");
  ok(doc.querySelectorAll("#cal-body .cal-hour small").length >= 2, "+1 marks after midnight");
  const n1 = doc.querySelector('#cal-body .cal-booking[data-id="n1"]');
  ok(n1 && n1.getAttribute("style").indexOf("grid-column:23 / 31") !== -1, "23:30–01:30 placed across midnight");
  ok(n1.textContent.indexOf("01:30 (+1)") !== -1, "end label with +1");
  ok(doc.querySelector('#cal-body .cal-booking[data-id="n2"]'), "after-midnight booking shown in the shift's day");
  ok(doc.querySelector("#cal-body .cal-slot.midnight"), "midnight divider");

  calRow(doc, 4).querySelector('[data-abs="' + C.absMinutes(next, "00:45") + '"]').click();
  eq(doc.getElementById("f-date").value, next, "date rolls over to the next day");
  eq(doc.getElementById("f-time").value, "00:45");
  eq(doc.getElementById("f-duration").value, "60");
  doc.getElementById("f-name").value = "Կեսգիշեր";
  doc.getElementById("f-phone").value = "091 123456";
  submit(w, "reservation-form");
  ok(!doc.getElementById("reservation-modal").classList.contains("open"), "saved: " + doc.getElementById("form-error").textContent);

  doc.querySelector('[data-action="cal-nav"][data-dir="1"]').click();
  eq(doc.getElementById("cal-date").value, next);
  ok(!doc.querySelector('#cal-body .cal-booking[data-id="n1"]') && !doc.querySelector('#cal-body .cal-booking[data-id="n2"]'),
    "next day does not repeat the previous shift's bookings");
  localStorage.clear();
});

itest("e2e calendar: week view, navigation, zone filter and jump to day", async function () {
  const tomorrow = localDays(1);
  seedApp([{ id: "w1", name: "Արփի", phone: "+374 91 123456", date: tomorrow, time: "19:00", duration: 90, guests: 6,
    tableId: 9, notes: "", status: "reserved", createdAt: "x" }]);
  const w = await loadApp();
  const doc = w.document;
  w.switchView("calendar");
  w.calSetDate(tomorrow);
  doc.querySelector('[data-action="cal-view"][data-calview="week"]').click();
  const days = doc.querySelectorAll("#cal-body .cal-week-day");
  eq(days.length, 7, "7 day columns");
  const week = K.weekDates(tomorrow);
  eq(days[0].dataset.date, week[0], "starts on Monday");
  eq(doc.querySelectorAll("#cal-body .cal-week-row:not(.cal-week-head)").length, 10);
  ok(doc.querySelector('#cal-body .cal-bar[data-id="w1"]'), "booking bar in week view");

  doc.querySelector('#cal-zones [data-zone="z5"]').click();
  eq(doc.querySelectorAll("#cal-body .cal-week-row:not(.cal-week-head)").length, 2, "VIP zone only");
  doc.querySelector('[data-action="cal-nav"][data-dir="1"]').click();
  eq(doc.querySelector("#cal-body .cal-week-day").dataset.date, C.addDays(week[0], 7), "next week");
  doc.querySelector('[data-action="cal-nav"][data-dir="-1"]').click();
  doc.querySelector('#cal-body .cal-bar[data-id="w1"]').click();
  ok(doc.getElementById("booking-modal").classList.contains("open"), "bar opens details");
  w.closeModal("booking-modal");

  doc.querySelector('#cal-body .cal-week-day[data-date="' + tomorrow + '"]').click();
  ok(doc.querySelector("#cal-body .cal-grid"), "switched to day view");
  eq(doc.getElementById("cal-date").value, tomorrow);
  eq(doc.querySelectorAll("#cal-body .cal-row:not(.cal-head)").length, 2, "zone filter kept");
  doc.querySelector('[data-action="cal-today"]').click();
  eq(doc.getElementById("cal-date").value, localToday(), "today button");
  localStorage.clear();
});

itest("e2e calendar: mobile layout scrolls inside the grid without page overflow", async function () {
  seedApp([]);
  const w = await loadApp(390);
  const doc = w.document;
  w.switchView("calendar");
  w.calSetDate(localDays(1));
  const scroller = doc.getElementById("cal-scroll");
  ok(scroller.scrollWidth > scroller.clientWidth, "grid scrolls horizontally");
  ok(doc.documentElement.scrollWidth <= 391, "no page-level horizontal overflow: " + doc.documentElement.scrollWidth);
  eq(w.getComputedStyle(doc.querySelector("#cal-body .cal-row:not(.cal-head) .cal-name")).position, "sticky", "sticky table names");
  eq(w.getComputedStyle(doc.querySelector(".main-nav")).position, "fixed", "bottom navigation");
  doc.querySelector('[data-action="cal-view"][data-calview="week"]').click();
  ok(doc.documentElement.scrollWidth <= 391, "week view: no page overflow");
  localStorage.clear();
});

/* =========================================================
   12. ՇԱԲԱԹՎԱ ԳԾԵՐ — մեծ և չհատվող
   ========================================================= */

function barsOverlap(a, b) {
  return a.row === b.row && a.left < b.left + b.width - 1e-9 && b.left < a.left + a.width - 1e-9;
}
function assertNoOverlap(bars) {
  for (let i = 0; i < bars.length; i++) {
    for (let j = i + 1; j < bars.length; j++) {
      ok(!barsOverlap(bars[i], bars[j]), "bars " + i + " and " + j + " overlap: " + JSON.stringify([bars[i], bars[j]].map(function (b) {
        return { left: b.left, width: b.width, row: b.row };
      })));
    }
  }
}
function rectsIntersect(a, b) {
  return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
}

test("week bars: short bookings get a minimum width and never overlap", function () {
  const list = [
    res({ id: "a", tableId: 1, date: TOMORROW, time: "12:00", duration: 30 }),
    res({ id: "b", tableId: 1, date: TOMORROW, time: "12:30", duration: 30, status: "completed" }),
    res({ id: "c", tableId: 1, date: TOMORROW, time: "13:00", duration: 60 }),
    res({ id: "d", tableId: 1, date: TOMORROW, time: "20:00", duration: 60 })
  ];
  const L = K.dayLayout(C.defaultSettings(), list, TOMORROW, CTX);
  const packed = K.weekBars(L, 1, 30);
  eq(packed.bars.length, 4);
  packed.bars.forEach(function (b) { ok(b.width >= 30, "min width " + b.width); });
  assertNoOverlap(packed.bars);
  eq(packed.rows, 3, "three close bookings need three rows");
  const d = packed.bars.find(function (b) { return b.booking.reservation.id === "d"; });
  eq(d.row, 0, "a distant booking reuses the first row");
});

test("week bars: stay inside the cell, keep time order, and handle long or clipped bookings", function () {
  const s = overnightFriday();
  const list = [
    res({ id: "late", tableId: 2, date: FRIDAY, time: "23:30", duration: 150 }),   // ends 02:00 — the edge
    res({ id: "edge", tableId: 2, date: SATURDAY_AFTER, time: "01:30", duration: 30 }),
    res({ id: "long", tableId: 3, date: FRIDAY, time: "18:00", duration: 180 })
  ];
  const L = K.dayLayout(s, list, FRIDAY, CTX);
  const t2 = K.weekBars(L, 2, 30);
  t2.bars.forEach(function (b) { ok(b.left >= 0 && b.left + b.width <= 100 + 1e-9, "inside: " + b.left + "+" + b.width); });
  assertNoOverlap(t2.bars);
  const t3 = K.weekBars(L, 3, 30);
  eq(t3.bars[0].left, 0);
  ok(Math.abs(t3.bars[0].width - 37.5) < 1e-6, "3 h of an 8 h shift = 37.5%");
  eq(t3.rows, 1);
  deepEq(K.weekBars(K.dayLayout(s, [], FRIDAY, CTX), 2, 30), { bars: [], rows: 0 });
});

test("week bars: random bookings are always packed without overlap", function () {
  let seed = 7;
  const rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 25; round++) {
    const list = [];
    for (let i = 0; i < 8; i++) {
      const start = 9 * 60 + Math.floor(rnd() * 52) * 15;
      list.push(res({ id: "x" + round + "_" + i, tableId: 4, date: TOMORROW, time: C.minutesToTime(start),
        duration: [15, 30, 60, 90][Math.floor(rnd() * 4)], status: rnd() < 0.3 ? "completed" : "reserved" }));
    }
    const packed = K.weekBars(K.dayLayout(C.defaultSettings(), list, TOMORROW, CTX), 4, 30);
    eq(packed.bars.length, 8);
    assertNoOverlap(packed.bars);
  }
});

function seedCloseBookings() {
  const tomorrow = localDays(1);
  const mk = function (id, time, status) {
    return { id: id, name: "Հյուր " + id, phone: "+374 91 123456", date: tomorrow, time: time, duration: 30,
      guests: 2, tableId: 1, notes: "", status: status || "reserved", createdAt: "x" };
  };
  seedApp([mk("b1", "12:00"), mk("b2", "12:30"), mk("b3", "13:00", "completed"), mk("b4", "20:00")]);
  return tomorrow;
}

itest("e2e week bars: larger, non-overlapping and clickable on desktop", async function () {
  const tomorrow = seedCloseBookings();
  const w = await loadApp(1280);
  const doc = w.document;
  w.switchView("calendar");
  w.calSetDate(tomorrow);
  doc.querySelector('[data-action="cal-view"][data-calview="week"]').click();
  const bars = Array.prototype.slice.call(doc.querySelectorAll('#cal-body .cal-bar'));
  eq(bars.length, 4);
  const rects = bars.map(function (b) { return b.getBoundingClientRect(); });
  rects.forEach(function (r, i) { ok(r.height >= 24 && r.width >= 28, "bar " + i + " size " + r.width + "×" + r.height); });
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    ok(!rectsIntersect(rects[i], rects[j]), "bars " + i + "/" + j + " overlap on screen");
  }
  const cell = bars[0].closest(".cal-week-cell").getBoundingClientRect();
  rects.forEach(function (r) { ok(r.bottom <= cell.bottom + 0.5 && r.right <= cell.right + 0.5, "bar inside its cell"); });
  ok(bars[0].textContent.indexOf("12:00") !== -1, "time label");
  bars[1].click();
  eq(doc.getElementById("booking-modal-title").textContent, "Հյուր b2", "click opens the right booking");
  localStorage.clear();
});

itest("e2e week bars: big full-width tap targets on mobile without overlap", async function () {
  const tomorrow = seedCloseBookings();
  const w = await loadApp(390);
  const doc = w.document;
  w.switchView("calendar");
  w.calSetDate(tomorrow);
  doc.querySelector('[data-action="cal-view"][data-calview="week"]').click();
  const bars = Array.prototype.slice.call(doc.querySelectorAll('#cal-body .cal-bar'));
  eq(bars.length, 4);
  const cell = bars[0].closest(".cal-week-cell").getBoundingClientRect();
  const rects = bars.map(function (b) { return b.getBoundingClientRect(); });
  rects.forEach(function (r, i) {
    ok(r.height >= 40, "bar " + i + " tap height " + r.height);
    ok(r.width >= cell.width - 12, "bar " + i + " uses the cell width: " + r.width + " of " + cell.width);
  });
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    ok(!rectsIntersect(rects[i], rects[j]), "bars " + i + "/" + j + " overlap on mobile");
  }
  ok(bars[0].textContent.indexOf("Հյուր b1") !== -1, "name visible on mobile");
  ok(doc.documentElement.scrollWidth <= 391, "no page overflow");
  bars[3].click();
  ok(doc.getElementById("booking-modal").classList.contains("open"), "tap opens details");
  eq(doc.getElementById("booking-modal-title").textContent, "Հյուր b4");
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
