/* =========================================================
   TableBook — սրճարանի սեղանների ամրագրման ծրագիր
   ---------------------------------------------------------
   Այս ֆայլում գրված է ծրագրի ամբողջ տրամաբանությունը․
   տվյալների պահպանում, ամրագրումների ստուգում,
   էջի թարմացում (render) և կոճակների մշակում։
   ========================================================= */

"use strict"; // խիստ ռեժիմ՝ օգնում է շուտ գտնել սխալները

/* =========================================================
   1. ՀԱՍՏԱՏՈՒՆՆԵՐ (const) — արժեքներ, որոնք չեն փոխվում
   ========================================================= */

// Հիմնական տրամաբանությունը (կարգավորումներ, ստուգումներ) core.js-ում է
const Core = window.TableBookCore;
const Cal = window.TableBookCalendar;
// LAN սերվերի դեպքում ամրագրումները սերվերում են (lan-reservations.js), հակառակ դեպքում՝ localStorage-ում
const LAN_MODE = !!window.TableBookLAN;

// localStorage-ի բանալիներ (key), որոնցով պահում ենք տվյալները
const STORAGE_KEY = Core.RESERVATIONS_KEY;
const SETTINGS_KEY = Core.SETTINGS_KEY;
const THEME_KEY = "tablebook_theme";
const SEEDED_KEY = "tablebook_seeded";

// Սրահները, սեղանները և աշխատանքային ժամերը այլևս կոդում չեն․
// դրանք պահվում են localStorage-ում և փոխվում են «Կարգավորումներ» բաժնից։
// Կարգավորումներում շաբաթվա օրերի հերթականությունը (երկուշաբթիից սկսած)
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// Ամրագրման կարգավիճակների հայերեն անվանումները
const STATUS_LABELS = {
  reserved: "Ամրագրված",
  seated: "Զբաղված",
  completed: "Ավարտված",
  cancelled: "Չեղարկված",
  noshow: "Չեկավ"
};

// Սեղանի կարգավիճակների հայերեն անվանումները
const TABLE_STATUS_LABELS = {
  free: "Ազատ",
  reserved: "Ամրագրված",
  occupied: "Զբաղված"
};

// Ամիսների և շաբաթվա օրերի անունները՝ ամսաթիվը հայերեն ցույց տալու համար
const MONTHS = ["հունվարի", "փետրվարի", "մարտի", "ապրիլի", "մայիսի", "հունիսի",
  "հուլիսի", "օգոստոսի", "սեպտեմբերի", "հոկտեմբերի", "նոյեմբերի", "դեկտեմբերի"];
const WEEKDAYS = Core.WEEKDAYS;

/* =========================================================
   2. ՓՈՓՈԽԱԿԱՆՆԵՐ (let) — ծրագրի ընթացիկ վիճակը
   ========================================================= */

let reservations = [];        // բոլոր ամրագրումների զանգվածը
let settings = null;          // սրահներ, սեղաններ, աշխատանքային ժամեր
let editingTableId = null;    // կարգավորումներում խմբագրվող սեղանը (null = նոր)
let editingZoneId = null;     // կարգավորումներում խմբագրվող սրահը (null = նոր)
let calView = "day";          // օրացույցի ռեժիմ՝ "day" կամ "week"
let calDate = null;           // օրացույցի ընտրված ամսաթիվը
let calZone = "all";          // սրահի ֆիլտր՝ "all", "none" կամ սրահի id
let calScrollToNow = true;    // հաջորդ նկարման ժամանակ ոլորել ներկա ժամին
let openBookingId = null;     // որ ամրագրման մանրամասների պատուհանն է բաց
let tableFilter = "all";      // սեղանների ֆիլտրը (all / free / reserved / occupied)
let formMode = "new";         // ձևաթղթի ռեժիմը՝ "new", "edit" կամ "walkin"
let editingId = null;         // խմբագրվող ամրագրման id-ն
let editingVersion = null;    // LAN․ ամրագրման տարբերակը ձևաթուղթը բացելու պահին
let openTableId = null;       // որ սեղանի պատուհանն է բաց
let confirmCallback = null;   // ֆունկցիա, որը կկատարվի «Այո» սեղմելիս

/* =========================================================
   3. HTML ՏԱՐՐԵՐԻ ՀՂՈՒՄՆԵՐ
   ========================================================= */

// Փոքր օգնական ֆունկցիա՝ տարրը id-ով գտնելու համար
function $(id) {
  return document.getElementById(id);
}

const form = $("reservation-form");
const fName = $("f-name");
const fPhone = $("f-phone");
const fDate = $("f-date");
const fTime = $("f-time");
const fDuration = $("f-duration");
const fGuests = $("f-guests");
const fTable = $("f-table");
const fNotes = $("f-notes");
const historySearch = $("history-search");
const historyDate = $("history-date");
const historyStatus = $("history-status");

/* =========================================================
   4. ՕԳՆԱԿԱՆ ՖՈՒՆԿՑԻԱՆԵՐ (ամսաթիվ, ժամ, տեքստ)
   ========================================================= */

// Թիվը դարձնում է երկնիշ տեքստ․ 5 → "05"
function pad(number) {
  return String(number).padStart(2, "0");
}

// Date օբյեկտը դարձնում է "YYYY-MM-DD" տեքստ (տեղական ժամով)
function toDateStr(date) {
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

// Այսօրվա ամսաթիվը "YYYY-MM-DD" ձևաչափով
function todayStr() {
  return toDateStr(new Date());
}

// Ամսաթվին գումարում է օրեր (կարող է լինել նաև բացասական)
function addDays(dateStr, days) {
  const date = new Date(dateStr + "T00:00:00");
  date.setDate(date.getDate() + days);
  return toDateStr(date);
}

// Ներկա պահը րոպեներով՝ օրվա սկզբից (օր․ 14:30 → 870)
function nowMinutes() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

// "14:30" → 870 րոպե
function timeToMinutes(time) {
  return Core.timeToMinutes(time);
}

// 870 րոպե → "14:30"
function minutesToTime(minutes) {
  return Core.minutesToTime(minutes);
}

// "2026-12-12" → "12 դեկտեմբերի, 2026"
function formatDate(dateStr) {
  const date = new Date(dateStr + "T00:00:00");
  return date.getDate() + " " + MONTHS[date.getMonth()] + ", " + date.getFullYear();
}

// Կարճ ձևաչափ․ «Այսօր», «Վաղը», «Երեկ» կամ ամսաթիվը
function formatDateShort(dateStr) {
  const today = todayStr();
  if (dateStr === today) return "Այսօր";
  if (dateStr === addDays(today, 1)) return "Վաղը";
  if (dateStr === addDays(today, -1)) return "Երեկ";
  return formatDate(dateStr);
}

// 90 → "1 ժ 30 ր"
function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  let text = "";
  if (hours > 0) text += hours + " ժ";
  if (mins > 0) text += (text ? " " : "") + mins + " ր";
  return text;
}

// Պաշտպանություն․ օգտատիրոջ գրած տեքստից հեռացնում ենք HTML-ի հատուկ նշանները
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Ստեղծում է եզակի id յուրաքանչյուր նոր ամրագրման համար
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Գտնում է սեղանը ըստ id-ի
function getTable(tableId) {
  return Core.getTable(settings, tableId);
}

// Սեղանի անունը ցուցակների համար (ջնջված սեղանի դեպքում՝ նշումով)
function tableLabel(tableId) {
  const table = getTable(tableId);
  if (!table) return "Սեղան " + tableId;
  return table.deleted ? table.name + " (ջնջված)" : table.name;
}

// Սեղաններ, որոնք կարելի է ամրագրել (ակտիվ և չջնջված)
function bookableTables() {
  return Core.bookableTables(settings);
}

// Ընթացիկ ամսաթիվ/ժամ՝ core.js-ի ստուգումների համար
function nowContext() {
  return { today: todayStr(), nowMin: nowMinutes() };
}

// Գտնում է ամրագրումը ըստ id-ի
function getReservation(id) {
  return reservations.find(function (r) {
    return r.id === id;
  });
}

// Ամրագրման ավարտի ժամը րոպեներով
function getEndMinutes(reservation) {
  return Core.getEndMinutes(reservation);
}

// Ամրագրումը «ակտիվ» է, եթե դեռ սպասվում է կամ հյուրը նստած է
function isActive(reservation) {
  return Core.isActive(reservation);
}

// Ստուգում է՝ արդյոք ամրագրման ժամն արդեն անցել է, իսկ հյուրը չի եկել
function isLate(reservation) {
  return Core.isLate(reservation, nowContext());
}

// Ավարտի ժամը տեքստով (կեսգիշերն անցնելու դեպքում՝ «(+1)»)
function endLabel(reservation) {
  return Core.endTimeLabel(reservation);
}

// Ամրագրումները դասավորում է ըստ ամսաթվի և ժամի (աճման կարգով)
function sortByDateTime(a, b) {
  return (a.date + a.time).localeCompare(b.date + b.time);
}

/* =========================================================
   5. ՏՎՅԱԼՆԵՐԻ ՊԱՀՊԱՆՈՒՄ (localStorage)
   ========================================================= */

// Պահպանում է ամրագրումները localStorage-ում (JSON տեքստի տեսքով)
function saveReservations() {
  if (LAN_MODE) return;
  Core.saveReservations(localStorage, reservations);
}

// Պահպանում է կարգավորումները
function saveSettings() {
  if (LAN_MODE) return;
  Core.saveSettings(localStorage, settings);
}

// Կարդում է ամրագրումները և կարգավորումները։ Առաջին անգամ
// հին (կոդում գրված) սեղանները դառնում են պահպանված կարգավորումներ՝ նույն id-ներով։
// Վնասված տվյալները չեն ջնջվում․ core.js-ը պահում է դրանց պատճենը։
function loadState() {
  const state = Core.loadState(localStorage);
  reservations = state.reservations;
  settings = state.settings;
  if (state.migrated) saveSettings();
  return state;
}

// Առաջին բացման ժամանակ ավելացնում ենք օրինակային տվյալներ,
// որպեսզի ծրագիրը դատարկ չերևա
function createDemoData() {
  const today = todayStr();
  const tomorrow = addDays(today, 1);
  const yesterday = addDays(today, -1);
  const now = nowMinutes();
  const todayHours = Core.getDayHours(settings, today);
  const open = todayHours.closed ? 24 * 60 : timeToMinutes(todayHours.open);
  const close = todayHours.closed ? 0 : Core.closeMinutes(todayHours);
  const rounded = Math.floor(now / 15) * 15; // ժամը կլորացնում ենք 15 րոպեի
  const demo = [];

  // Եթե հիմա սրճարանը բաց է, մի սեղան ցույց ենք տալիս զբաղված
  if (now >= open + 30 && now < close - 60) {
    demo.push({ name: "Արամ Պետրոսյան", phone: "+374 91 123456", date: today,
      time: minutesToTime(rounded - 30), duration: 90, guests: 2, tableId: 2,
      notes: "Սիրում է կապուչինո", status: "seated" });
  }

  // Մոտակա ամրագրում այսօր (կամ վաղը, եթե այսօր արդեն ուշ է)
  const soon = rounded + 60;
  if (soon >= open && soon + 120 <= close) {
    demo.push({ name: "Լիլիթ Սարգսյան", phone: "+374 77 654321", date: today,
      time: minutesToTime(soon), duration: 120, guests: 4, tableId: 5,
      notes: "Ծննդյան տոն, տորթ կբերեն", status: "reserved" });
  } else {
    demo.push({ name: "Լիլիթ Սարգսյան", phone: "+374 77 654321", date: tomorrow,
      time: "13:00", duration: 120, guests: 4, tableId: 5,
      notes: "Ծննդյան տոն, տորթ կբերեն", status: "reserved" });
  }

  demo.push({ name: "Գոհար Մարտիրոսյան", phone: "+374 93 112233", date: tomorrow,
    time: "19:00", duration: 150, guests: 6, tableId: 9,
    notes: "Ընտանեկան ընթրիք", status: "reserved" });
  demo.push({ name: "Դավիթ Հովհաննիսյան", phone: "+374 98 445566", date: tomorrow,
    time: "10:30", duration: 60, guests: 2, tableId: 1, notes: "", status: "reserved" });
  demo.push({ name: "Մարիամ Ավետիսյան", phone: "+374 55 778899", date: yesterday,
    time: "18:00", duration: 90, guests: 3, tableId: 6, notes: "", status: "completed" });
  demo.push({ name: "Կարեն Գրիգորյան", phone: "+374 94 001122", date: yesterday,
    time: "20:00", duration: 60, guests: 2, tableId: 3, notes: "Զանգեց և չեղարկեց", status: "cancelled" });

  // Յուրաքանչյուր օբյեկտին ավելացնում ենք id և ստեղծման ժամանակ
  return demo.map(function (item) {
    return Object.assign({ id: generateId(), createdAt: new Date().toISOString() }, item);
  });
}

/* =========================================================
   6. ՍԵՂԱՆԻ ԿԱՐԳԱՎԻՃԱԿ ԵՎ ԿՐԿՆԱԿԻ ԱՄՐԱԳՐՄԱՆ ՍՏՈՒԳՈՒՄ
   ========================================================= */

// Վերադարձնում է սեղանի ընթացիկ կարգավիճակը․
//  - "occupied" (կարմիր)    — հյուրերը նստած են
//  - "reserved" (նարնջագույն) — այսօր ունի դեռ չավարտված ամրագրում
//  - "free" (կանաչ)         — ազատ է
function getTableStatus(tableId) {
  const today = todayStr();
  const now = nowMinutes();

  // 1) Եթե կա նստած հյուր՝ սեղանը զբաղված է
  const seated = reservations.find(function (r) {
    return r.tableId === tableId && r.status === "seated";
  });
  if (seated) {
    return { status: "occupied", reservation: seated };
  }

  // 2) Եթե այսօր կա դեռ չավարտված ամրագրում՝ սեղանը ամրագրված է
  //    (ներառյալ երեկվա գիշերային ամրագրումը, որը շարունակվում է կեսգիշերից հետո)
  const nowAbs = Core.absMinutes(today, now);
  const tomorrowStart = Core.absMinutes(addDays(today, 1), 0);
  const upcoming = reservations
    .filter(function (r) {
      return r.tableId === tableId && r.status === "reserved" &&
        Core.endAbs(r) > nowAbs && Core.startAbs(r) < tomorrowStart;
    })
    .sort(sortByDateTime);

  if (upcoming.length > 0) {
    return { status: "reserved", reservation: upcoming[0] };
  }

  // 3) Հակառակ դեպքում ազատ է
  return { status: "free", reservation: null };
}

// Ստուգում է՝ արդյոք նույն սեղանը նույն ժամին արդեն ամրագրված է։
// Եթե այո՝ վերադարձնում է խանգարող ամրագրումը, հակառակ դեպքում՝ undefined
function findConflict(tableId, date, time, duration, excludeId) {
  return Core.findConflict(reservations, tableId, date, time, duration, excludeId, nowContext());
}

/* =========================================================
   7. ՁԵՎԱԹՂԹԻ ՍՏՈՒԳՈՒՄ (validation)
   ========================================================= */

// Կարդում է ձևաթղթի դաշտերը և վերադարձնում օբյեկտ
function readForm() {
  return {
    name: fName.value.trim(),
    phone: fPhone.value.trim(),
    date: fDate.value,
    time: fTime.value,
    duration: Number(fDuration.value),
    guests: Number(fGuests.value),
    tableId: Number(fTable.value),
    notes: fNotes.value.trim()
  };
}

// Ստուգում է տվյալները և վերադարձնում սխալների զանգված
// (դատարկ զանգված = սխալ չկա)։ Կանոնները core.js-ում են․
// աշխատանքային ժամեր, տարողունակություն, ակտիվ սեղան, կրկնակի ամրագրում։
function validateReservation(data, original) {
  const ctx = nowContext();
  return Core.validateReservation(data, {
    settings: settings,
    reservations: reservations,
    mode: formMode,
    original: original,
    editingId: editingId,
    today: ctx.today,
    nowMin: ctx.nowMin
  });
}

/* =========================================================
   8. ԷՋԻ ԹԱՐՄԱՑՈՒՄ (render ֆունկցիաներ)
   ========================================================= */

// Թարմացնում է բոլոր բաժինները միանգամից
function renderAll() {
  renderClock();
  renderDashboard();
  renderTables();
  renderHistory();
  renderSettings();
  renderCalendar();
  // Մենյու, պատվերներ, խոհանոց (admin-menu.js)
  if (window.AdminMenu) window.AdminMenu.render();
  if (openBookingId !== null) renderBookingModal(openBookingId);
  // Եթե սեղանի պատուհանը բաց է, թարմացնում ենք նաև այն
  if (openTableId !== null) {
    renderTableModal(openTableId);
  }
}

// Վերնագրի ժամացույցը և այսօրվա ամսաթիվը
function renderClock() {
  const now = new Date();
  const dateText = WEEKDAYS[now.getDay()] + ", " + formatDate(todayStr());
  $("clock").innerHTML = "<strong>" + pad(now.getHours()) + ":" + pad(now.getMinutes()) +
    "</strong><br>" + dateText;
  $("today-label").textContent = dateText;

  // Ողջույնը կախված է օրվա ժամից
  const hour = now.getHours();
  let greeting = "Բարի երեկո";
  if (hour >= 5 && hour < 12) greeting = "Բարի լույս";
  else if (hour >= 12 && hour < 18) greeting = "Բարի օր";
  $("dashboard-title").textContent = greeting;
}

// Ստեղծում է կոճակները կոնկրետ ամրագրման համար՝ ըստ կարգավիճակի
function reservationActionsHtml(r) {
  let html = "";
  if (r.status === "reserved") {
    const ctx = nowContext();
    if (Core.canArrive(r, ctx)) {
      html += '<button class="btn-sm success" data-action="arrive" data-id="' + r.id + '">Ժամանեց</button>';
    }
    // Ամրագրման ժամը սկսվել է, իսկ հյուրը չկա → կարելի է նշել «Չեկավ»
    if (Core.canMarkNoShow(r, ctx)) {
      html += '<button class="btn-sm warn" data-action="noshow" data-id="' + r.id + '">Չեկավ</button>';
    }
    html += '<button class="btn-sm" data-action="edit" data-id="' + r.id + '">Խմբագրել</button>';
    html += '<button class="btn-sm danger" data-action="cancel" data-id="' + r.id + '">Չեղարկել</button>';
  } else if (r.status === "noshow") {
    html += '<button class="btn-sm" data-action="undo-noshow" data-id="' + r.id + '">Վերականգնել</button>';
  } else if (r.status === "seated") {
    html += '<button class="btn-sm warn" data-action="release" data-id="' + r.id + '">Ազատել սեղանը</button>';
    html += '<button class="btn-sm" data-action="edit" data-id="' + r.id + '">Խմբագրել</button>';
  }
  return html;
}

// Կարգավիճակի պիտակ (badge)
function statusBadgeHtml(r) {
  if (isLate(r)) {
    return '<span class="badge badge-late">Ուշացած</span>';
  }
  return '<span class="badge badge-' + r.status + '">' + STATUS_LABELS[r.status] + "</span>";
}

// ---------- Գլխավոր վահանակ ----------
function renderDashboard() {
  const today = todayStr();

  // Հաշվում ենք քանի սեղան կա ամեն կարգավիճակում
  const tables = bookableTables();
  const total = tables.length;
  const counts = { free: 0, reserved: 0, occupied: 0 };
  tables.forEach(function (table) {
    const info = getTableStatus(table.id);
    counts[info.status]++;
  });

  // Այսօրվա (չչեղարկված) ամրագրումները
  const todays = reservations
    .filter(function (r) { return r.date === today && r.status !== "cancelled" && r.status !== "noshow"; })
    .sort(sortByDateTime);

  $("stat-total").textContent = total;
  $("stat-free").textContent = counts.free;
  $("stat-reserved").textContent = counts.reserved;
  $("stat-occupied").textContent = counts.occupied;
  $("stat-today").textContent = todays.length;

  // Այսօրվա հյուրերի ընդհանուր քանակը
  const totalGuests = todays.reduce(function (sum, r) { return sum + r.guests; }, 0);
  $("today-guests").textContent = todays.length ? "Ընդամենը " + totalGuests + " հյուր" : "";

  // Այսօրվա ամրագրումների ցուցակը
  const list = $("today-list");
  if (todays.length === 0) {
    list.innerHTML = '<li class="empty empty-li"><span class="empty-icon empty-mark">✦</span>' +
      "<p>Այսօր ամրագրումներ դեռ չկան</p>" +
      '<button class="btn btn-primary" data-action="new">+ Ավելացնել ամրագրում</button></li>';
  } else {
    list.innerHTML = todays.map(function (r) {
      return '<li class="res-item">' +
        '<div class="res-time">' + r.time + "<small>մինչև " + endLabel(r) + "</small></div>" +
        '<div class="res-main"><strong>' + escapeHtml(r.name) + "</strong>" +
        "<span>" + escapeHtml(tableLabel(r.tableId)) + " · " + r.guests + " հյուր" + (r.phone ? " · " + escapeHtml(r.phone) : "") + "</span>" +
        (r.notes ? '<span class="note">«' + escapeHtml(r.notes) + "»</span>" : "") + "</div>" +
        '<div class="res-side">' + statusBadgeHtml(r) +
        '<div class="actions">' + reservationActionsHtml(r) + "</div></div>" +
        "</li>";
    }).join("");
  }

  // Զբաղվածության գիծը (տոկոսներով)
  const percent = function (n) { return total ? (n / total * 100) : 0; };
  const bar = $("occupancy-bar");
  bar.querySelector(".seg-occupied").style.width = percent(counts.occupied) + "%";
  bar.querySelector(".seg-reserved").style.width = percent(counts.reserved) + "%";
  bar.querySelector(".seg-free").style.width = percent(counts.free) + "%";
  $("occupancy-text").textContent = total
    ? "Սրահի զբաղվածությունը՝ " + Math.round(percent(counts.occupied)) + "% · " + counts.free + " ազատ սեղան"
    : "Ակտիվ սեղաններ չկան";

  // Սրահի քարտեզ՝ սեղանները խմբավորված ըստ սրահների, յուրաքանչյուրը գունավոր քառակուսի է
  $("mini-map").innerHTML = total ? tablesByZone(tables).map(function (group) {
    return '<div class="map-zone"><p class="map-zone-name">' + escapeHtml(group.name) + "</p>" +
      '<div class="map-zone-tables">' + group.tables.map(function (table) {
        const info = getTableStatus(table.id);
        return '<button class="mini-table ' + info.status + '" data-action="open-table" data-table="' + table.id +
          '" title="' + escapeHtml(table.name + " · " + group.name + " — " +
          TABLE_STATUS_LABELS[info.status]) + '">' + table.id + "<small>" + table.seats + " տեղ</small></button>";
      }).join("") + "</div></div>";
  }).join("") : '<p class="muted small mini-empty">Ավելացրեք սեղաններ ' +
    '<button class="link-btn" data-view="settings">Կարգավորումներում →</button></p>';

  renderUpcoming(today);
}

// Առաջիկա ամրագրումներ՝ վաղվանից 7 օր (առավելագույնը 6 հատ)
function renderUpcoming(today) {
  const last = addDays(today, 7);
  const upcoming = reservations
    .filter(function (r) { return r.status === "reserved" && r.date > today && r.date <= last; })
    .sort(sortByDateTime)
    .slice(0, 6);
  $("upcoming-list").innerHTML = upcoming.length ? upcoming.map(function (r) {
    const parts = r.date.split("-");
    return '<li><button class="upcoming-item" data-action="cal-booking" data-id="' + r.id + '">' +
      '<span class="upcoming-date"><strong>' + Number(parts[2]) + "</strong>" +
      WEEKDAYS_SHORT[new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getDay()] + "</span>" +
      '<span class="upcoming-main"><strong>' + escapeHtml(r.name) + "</strong>" +
      "<span>" + r.time + " · " + escapeHtml(tableLabel(r.tableId)) + " · " + r.guests + " հյուր</span></span>" +
      "</button></li>";
  }).join("") : '<li class="muted small upcoming-empty">Առաջիկա 7 օրում ամրագրումներ չկան։</li>';
}

// Սեղանի պատկերը աթոռներով (HTML)
function tableVisualHtml(table) {
  const topCount = Math.ceil(table.seats / 2);     // վերևի աթոռներ
  const bottomCount = Math.floor(table.seats / 2); // ներքևի աթոռներ
  const chair = '<span class="chair"></span>';
  // 1–2 տեղանոց սեղանը կլոր է, մյուսների լայնությունը կախված է աթոռների քանակից
  const round = table.seats <= 2;
  const width = Math.min(topCount * 40 + 16, 260);
  return '<div class="table-visual' + (round ? " round" : "") + '" aria-hidden="true"' +
    (round ? "" : ' style="--top-w:' + width + 'px"') + ">" +
    '<div class="chairs top">' + chair.repeat(topCount) + "</div>" +
    '<div class="table-top">' + table.id + "</div>" +
    '<div class="chairs bottom">' + chair.repeat(bottomCount) + "</div>" +
    "</div>";
}

// ---------- Սեղանների ցանց ----------
function tableCardHtml(table, info) {
  // Լրացուցիչ տեղեկություն քարտի ներքևում
  let note = "Պատրաստ է հյուրերի համար";
  if (info.status === "occupied") {
    note = escapeHtml(info.reservation.name) + " · մինչև " + endLabel(info.reservation);
  } else if (info.status === "reserved") {
    note = "Ամրագրում՝ " + info.reservation.time + " · " + escapeHtml(info.reservation.name);
  }
  return '<button class="table-card ' + info.status + '" data-action="open-table" data-table="' + table.id + '">' +
    tableVisualHtml(table) +
    '<div class="table-info">' +
    '<div class="row"><strong>' + escapeHtml(table.name) + "</strong>" +
    '<span class="badge badge-' + info.status + '">' + TABLE_STATUS_LABELS[info.status] + "</span></div>" +
    "<small>" + table.seats + " տեղ · " + escapeHtml(Core.zoneName(settings, table.zoneId)) + "</small>" +
    '<small class="table-note">' + note + "</small>" +
    "</div></button>";
}

// Սեղանները խմբավորված են ըստ սրահների (կարգավորումների հերթականությամբ)
function tablesByZone(tables) {
  const groups = settings.zones.map(function (zone) {
    return { id: zone.id, name: zone.name, tables: [] };
  });
  const noZone = { id: null, name: "Առանց սրահի", tables: [] };
  tables.forEach(function (table) {
    const group = groups.find(function (g) { return g.id === table.zoneId; }) || noZone;
    group.tables.push(table);
  });
  return groups.concat([noZone]).filter(function (g) { return g.tables.length > 0; });
}

function renderTables() {
  const container = $("tables-grid");
  const tables = bookableTables();
  const inactiveCount = Core.visibleTables(settings).length - tables.length;

  $("tables-inactive-note").innerHTML = inactiveCount > 0
    ? inactiveCount + " անջատված սեղան չի ցուցադրվում · " +
      '<button class="link-btn" data-view="settings">Կարգավորումներ →</button>'
    : "";

  if (tables.length === 0) {
    container.innerHTML = '<div class="empty panel"><span class="empty-icon">🪑</span><p>Ակտիվ սեղաններ չկան</p>' +
      '<button class="btn btn-primary" data-view="settings">Անցնել կարգավորումներին</button></div>';
    return;
  }

  let html = "";
  tablesByZone(tables).forEach(function (group) {
    let cards = "";
    group.tables.forEach(function (table) {
      const info = getTableStatus(table.id);
      // Ֆիլտրում․ եթե ընտրված է կոնկրետ կարգավիճակ, մնացածը բաց ենք թողնում
      if (tableFilter !== "all" && info.status !== tableFilter) return;
      cards += tableCardHtml(table, info);
    });
    if (!cards) return;
    html += '<section class="zone-group"><h2 class="zone-title">' + escapeHtml(group.name) +
      ' <span class="muted small">' + group.tables.length + " սեղան</span></h2>" +
      '<div class="tables-grid">' + cards + "</div></section>";
  });

  container.innerHTML = html || '<div class="empty panel"><span class="empty-icon">🪑</span><p>Այս կարգավիճակով սեղաններ չկան</p></div>';
}

// ---------- Ամրագրումների պատմություն ----------
function renderHistory() {
  const search = historySearch.value.trim().toLowerCase();
  const searchDigits = search.replace(/[\s\-()]/g, "");
  const date = historyDate.value;
  const status = historyStatus.value;

  // Ֆիլտրում ենք ըստ որոնման, ամսաթվի և կարգավիճակի
  const list = reservations.filter(function (r) {
    if (date && r.date !== date) return false;
    if (status !== "all" && r.status !== status) return false;
    if (search) {
      const text = [r.name, r.phone, r.phone.replace(/\s/g, ""), r.notes, tableLabel(r.tableId)]
        .join(" ").toLowerCase();
      if (!text.includes(search) && !(searchDigits && text.includes(searchDigits))) return false;
    }
    return true;
  }).sort(function (a, b) {
    return sortByDateTime(b, a); // նորերը վերևում
  });

  $("history-count").textContent = "Ցուցադրված է " + list.length + " ամրագրում " +
    reservations.length + "-ից";

  $("history-body").innerHTML = list.map(function (r) {
    const actions = reservationActionsHtml(r) || '<span class="muted">—</span>';
    return "<tr>" +
      '<td data-label="Ամսաթիվ">' + formatDateShort(r.date) + "</td>" +
      '<td data-label="Ժամ">' + r.time + "–" + endLabel(r) + "</td>" +
      '<td data-label="Հաճախորդ"><div><strong>' + escapeHtml(r.name) + "</strong>" +
      (r.notes ? '<span class="sub">' + escapeHtml(r.notes) + "</span>" : "") + "</div></td>" +
      '<td data-label="Հեռախոս">' + (r.phone ? escapeHtml(r.phone) : "—") + "</td>" +
      '<td data-label="Հյուրեր">' + r.guests + "</td>" +
      '<td data-label="Սեղան">' + escapeHtml(tableLabel(r.tableId)) + "</td>" +
      '<td data-label="Կարգավիճակ">' + statusBadgeHtml(r) + "</td>" +
      '<td data-label="Գործողություններ"><div class="actions">' + actions + "</div></td>" +
      "</tr>";
  }).join("");

  $("history-empty").hidden = list.length > 0;
}

// ---------- Սեղանի մանրամասների պատուհան ----------
function renderTableModal(tableId) {
  const table = getTable(tableId);
  if (!table || table.deleted) {     // սեղանը ջնջվել է այլ ներդիրում
    closeModal("table-modal");
    return;
  }
  const info = getTableStatus(table.id);
  const today = todayStr();

  $("table-modal-title").textContent = table.name;

  // Այս սեղանի այսօրվա և ապագա ակտիվ ամրագրումները
  const upcoming = reservations
    .filter(function (r) {
      return r.tableId === table.id && r.status === "reserved" && r.date >= today && !isLate(r);
    })
    .sort(sortByDateTime)
    .slice(0, 5);

  let html = '<div class="detail-top ' + info.status + '" style="--status-color: var(--' +
    { free: "green", reserved: "orange", occupied: "red" }[info.status] + ')">' +
    tableVisualHtml(table) +
    "<div><p><strong>" + table.seats + " տեղանոց</strong> · " + escapeHtml(Core.zoneName(settings, table.zoneId)) + "</p>" +
    '<p style="margin-top:.4rem"><span class="badge badge-' + info.status + '">' +
    TABLE_STATUS_LABELS[info.status] + "</span></p></div></div>";

  // Եթե սեղանը զբաղված է՝ ցույց ենք տալիս ընթացիկ հյուրին
  if (info.status === "occupied") {
    const r = info.reservation;
    html += '<div class="current-box" style="--status-soft: var(--red-soft)">' +
      "<p><strong>" + escapeHtml(r.name) + "</strong> · " + r.guests + " հյուր</p>" +
      "<p>" + r.time + "–" + endLabel(r) + (r.phone ? " · " + escapeHtml(r.phone) : "") + "</p>" +
      (r.notes ? "<p><em>«" + escapeHtml(r.notes) + "»</em></p>" : "") + "</div>";
  }

  // Մոտակա ամրագրումների ցուցակ
  html += '<p class="section-title">Մոտակա ամրագրումներ</p>';
  if (upcoming.length === 0) {
    html += '<p class="muted small">Մոտակա ամրագրումներ չկան</p>';
  } else {
    html += '<ul class="detail-list">' + upcoming.map(function (r) {
      return "<li><strong>" + formatDateShort(r.date) + ", " + r.time + "–" + endLabel(r) +
        "</strong>" + escapeHtml(r.name) + " · " + r.guests + " հյուր" +
        '<div class="actions" style="justify-content:flex-start;margin-top:.4rem">' + reservationActionsHtml(r) + "</div></li>";
    }).join("") + "</ul>";
  }

  // Գործողությունների կոճակներ՝ ըստ սեղանի կարգավիճակի
  html += '<div class="detail-actions">';
  if (info.status === "occupied") {
    html += '<button class="btn btn-danger" data-action="release" data-id="' + info.reservation.id + '">Ազատել սեղանը</button>';
  } else if (table.active) {
    html += '<button class="btn btn-brown" data-action="walkin" data-table="' + table.id + '">Նստեցնել հիմա</button>';
  }
  if (table.active) {
    html += '<button class="btn btn-primary" data-action="new" data-table="' + table.id + '">Ամրագրել</button>';
  } else {
    html += '<p class="muted small">Սեղանը անջատված է կարգավորումներում։</p>';
  }
  html += "</div>";

  $("table-modal-body").innerHTML = html;
}

/* =========================================================
   9. ՄՈԴԱԼ ՊԱՏՈՒՀԱՆՆԵՐ
   ========================================================= */

function openModal(id) {
  $(id).classList.add("open");
  document.body.style.overflow = "hidden"; // արգելում ենք էջի ոլորումը
}

function closeModal(id) {
  $(id).classList.remove("open");
  if (id === "table-modal") openTableId = null;
  if (id === "booking-modal") openBookingId = null;
  if (id === "confirm-modal") confirmCallback = null;
  // Եթե ոչ մի պատուհան բաց չէ, վերադարձնում ենք ոլորումը
  if (!document.querySelector(".modal-overlay.open")) {
    document.body.style.overflow = "";
  }
}

// Բացում է սեղանի մանրամասների պատուհանը
function openTableModal(tableId) {
  openTableId = Number(tableId);
  renderTableModal(openTableId);
  openModal("table-modal");
}

// Հաստատման պատուհան (օր․ «Վստա՞հ եք, որ ուզում եք չեղարկել»)
function askConfirm(title, message, okText, callback) {
  $("confirm-title").textContent = title;
  $("confirm-message").textContent = message;
  $("confirm-ok").textContent = okText;
  confirmCallback = callback;
  openModal("confirm-modal");
}

// Հաջորդ հարմար ժամը նոր ամրագրման համար (կլորացված 15 րոպեով)
// Հաշվի է առնում յուրաքանչյուր օրվա աշխատանքային ժամերը և փակ օրերը
function suggestDateTime() {
  let date = todayStr();
  for (let i = 0; i < 14; i++) {
    const day = Core.getDayHours(settings, date);
    if (!day.closed) {
      const open = timeToMinutes(day.open);
      const close = Core.closeMinutes(day); // գիշերային ժամերի դեպքում՝ > 24:00
      let minutes = i === 0
        ? Math.ceil((nowMinutes() + 15) / 15) * 15
        : Math.max(open, Math.min(open + 3 * 60, close - 90)); // մոտ 12:00
      if (minutes < open) minutes = open;
      if (minutes + 90 <= close) {
        // Կեսգիշերից հետո ժամը պատկանում է հաջորդ ամսաթվին
        return minutes >= Core.DAY
          ? { date: addDays(date, 1), time: minutesToTime(minutes) }
          : { date: date, time: minutesToTime(minutes) };
      }
    }
    date = addDays(date, 1);
  }
  return { date: todayStr(), time: "12:00" };
}

// Բացում է ամրագրման ձևաթուղթը
// options.mode — "new", "edit" կամ "walkin"
// options.id — խմբագրվող ամրագրման id
// options.tableId — նախապես ընտրված սեղան
function openReservationForm(options) {
  formMode = options.mode;
  editingId = options.mode === "edit" ? options.id : null;

  form.reset();
  hideFormErrors();
  fDate.readOnly = false;
  fTime.readOnly = false;
  fDate.min = todayStr();
  $("phone-required").hidden = false;

  let selectedTable = options.tableId ? Number(options.tableId) : null;

  if (formMode === "edit") {
    // Խմբագրում․ լրացնում ենք դաշտերը եղած տվյալներով
    const r = getReservation(options.id);
    if (!r) return;
    editingVersion = r.version;
    $("reservation-title").textContent = "Խմբագրել ամրագրումը";
    $("form-submit").textContent = "Պահպանել փոփոխությունները";
    fName.value = r.name;
    fPhone.value = r.phone;
    fDate.min = "";
    fDate.value = r.date;
    fTime.value = r.time;
    fDuration.value = String(r.duration);
    fGuests.value = r.guests;
    fNotes.value = r.notes;
    selectedTable = r.tableId;
  } else if (formMode === "walkin") {
    // Հյուր առանց ամրագրման․ նստեցնում ենք հենց հիմա
    const table = getTable(selectedTable);
    $("reservation-title").textContent = "Նստեցնել հյուրերին հիմա";
    $("form-submit").textContent = "Նստեցնել";
    $("phone-required").hidden = true; // հեռախոսը պարտադիր չէ
    fName.value = "Հյուր";
    fDate.value = todayStr();
    fTime.value = minutesToTime(nowMinutes());
    fDate.readOnly = true;
    fTime.readOnly = true;
    fGuests.value = Math.min(2, table ? table.seats : 2);
  } else {
    // Նոր ամրագրում
    // Օրացույցի ազատ սլոթից՝ ամսաթիվը, ժամը և տևողությունը արդեն հայտնի են
    const suggestion = options.date && options.time ? { date: options.date, time: options.time } : suggestDateTime();
    $("reservation-title").textContent = "Նոր ամրագրում";
    $("form-submit").textContent = "Ամրագրել";
    fDate.value = suggestion.date;
    fTime.value = suggestion.time;
    if (options.duration) fDuration.value = String(options.duration);
    fGuests.value = 2;
    if (selectedTable) {
      const preselected = getTable(selectedTable);
      if (preselected) fGuests.value = Math.min(2, preselected.seats);
    }
  }

  updateTableOptions(selectedTable);
  closeModal("table-modal");
  closeModal("booking-modal");
  openModal("reservation-modal");
  setTimeout(function () { fName.focus(); fName.select(); }, 50);
}

// Վերակառուցում է սեղանների ցանկը ձևաթղթում․
// փոքր կամ այդ ժամին զբաղված սեղաններն անհասանելի են դառնում
function updateTableOptions(preferredId) {
  const guests = Number(fGuests.value) || 1;
  const date = fDate.value;
  const time = fTime.value;
  const duration = Number(fDuration.value);
  const wanted = preferredId !== undefined ? preferredId : Number(fTable.value);
  let selectedIsValid = false;
  let wantedReason = "";

  // Առավելագույն հյուրերը՝ ըստ ամենամեծ ակտիվ սեղանի
  fGuests.max = String(Core.maxSeats(settings) || 1);

  // Ակտիվ սեղաններ (+ խմբագրվող ամրագրման ընթացիկ սեղանը, եթե այն անջատված է)
  const original = editingId ? getReservation(editingId) : null;
  const options = settings.tables.filter(function (table) {
    return !table.deleted && (table.active || (original && original.tableId === table.id));
  });

  let html = '<option value="">— Ընտրեք սեղանը —</option>';
  options.forEach(function (table) {
    let reason = "";
    if (table.seats < guests) {
      reason = "փոքր է " + guests + " հյուրի համար";
    } else if (date && time && findConflict(table.id, date, time, duration, editingId)) {
      reason = "զբաղված է այդ ժամին";
    }
    const disabled = reason !== "";
    const selected = table.id === wanted && !disabled;
    if (selected) selectedIsValid = true;
    if (table.id === wanted && disabled) wantedReason = reason;

    html += '<option value="' + table.id + '"' + (disabled ? " disabled" : "") + (selected ? " selected" : "") + ">" +
      escapeHtml(table.name + " · " + table.seats + " տեղ · " + Core.zoneName(settings, table.zoneId) +
        (disabled ? " — " + reason : "")) + "</option>";
  });
  fTable.innerHTML = html;

  // Հուշում սեղանի դաշտի տակ
  const hint = $("table-hint");
  hint.classList.remove("warn");
  if (options.length === 0) {
    hint.textContent = "⚠ Ակտիվ սեղաններ չկան։ Ավելացրեք սեղան «Կարգավորումներ» բաժնում։";
    hint.classList.add("warn");
  } else if (wanted && !selectedIsValid && wantedReason) {
    hint.textContent = "⚠ " + getTable(wanted).name + "-ը " + wantedReason + "։ Ընտրեք այլ սեղան։";
    hint.classList.add("warn");
  } else if (selectedIsValid) {
    hint.textContent = "Տարողունակությունը՝ " + getTable(wanted).seats + " տեղ";
  } else {
    hint.textContent = "Ցուցադրված են միայն այս հյուրերի և ժամի համար հարմար սեղանները";
  }
}

function showFormErrors(errors) {
  const box = $("form-error");
  box.innerHTML = "<ul>" + errors.map(function (e) { return "<li>" + escapeHtml(e) + "</li>"; }).join("") + "</ul>";
  box.hidden = false;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function hideFormErrors() {
  $("form-error").hidden = true;
}

/* =========================================================
   10. ԱՄՐԱԳՐՈՒՄՆԵՐԻ ԿԱՌԱՎԱՐՈՒՄ (ավելացնել, խմբագրել, ...)
   ========================================================= */

// Ձևաթղթի ուղարկում (Ավելացնել / Խմբագրել / Նստեցնել)
function handleFormSubmit(event) {
  event.preventDefault(); // արգելում ենք էջի վերաբեռնումը

  const data = readForm();
  const original = editingId ? getReservation(editingId) : null;
  const errors = validateReservation(data, original);

  if (errors.length > 0) {
    showFormErrors(errors);
    return;
  }

  if (LAN_MODE) {
    const mode = formMode;
    window.LanReservations.submitForm(mode, editingId, editingVersion, data, function (saved) {
      closeModal("reservation-modal");
      showToast(mode === "edit" ? "Ամրագրումը թարմացվեց ✓"
        : mode === "walkin" ? tableLabel(saved.tableId) + "-ը զբաղեցվեց ✓"
        : "Ամրագրումը ավելացվեց․ " + tableLabel(saved.tableId) + ", " + formatDateShort(saved.date) + " " + saved.time);
    });
    return;
  }

  if (original) {
    // Խմբագրում․ թարմացնում ենք եղած օբյեկտը
    Object.assign(original, data, { updatedAt: new Date().toISOString() });
    showToast("Ամրագրումը թարմացվեց ✓");
  } else {
    // Նոր ամրագրում կամ հյուր առանց ամրագրման
    const reservation = Object.assign({
      id: generateId(),
      status: formMode === "walkin" ? "seated" : "reserved",
      createdAt: new Date().toISOString()
    }, data);
    if (formMode === "walkin") reservation.arrivedAt = new Date().toISOString();
    reservations.push(reservation);

    const table = getTable(data.tableId);
    showToast(formMode === "walkin"
      ? table.name + "-ը զբաղեցվեց ✓"
      : "Ամրագրումը ավելացվեց․ " + table.name + ", " + formatDateShort(data.date) + " " + data.time);
  }

  saveReservations();
  closeModal("reservation-modal");
  renderAll();
}

// Հաճախորդը ժամանեց → սեղանը դառնում է զբաղված
function markArrived(id) {
  const r = getReservation(id);
  if (!r || r.status !== "reserved") return;

  if (!Core.canArrive(r, nowContext())) {
    showToast("Ժամանումը կարելի է նշել միայն այսօրվա ամրագրումների համար։", "error");
    return;
  }

  // Եթե սեղանին դեռ նստած են ուրիշ հյուրեր, նախ պետք է ազատել այն
  const seatedOther = reservations.find(function (other) {
    return other.tableId === r.tableId && other.status === "seated" && other.id !== r.id;
  });
  if (seatedOther) {
    showToast(getTable(r.tableId).name + "-ը դեռ զբաղված է (" + seatedOther.name + ")։ Նախ ազատեք սեղանը։", "error");
    return;
  }

  if (LAN_MODE) {
    window.LanReservations.act(r, "arrive", function () {
      showToast(r.name + "-ը ժամանեց։ " + tableLabel(r.tableId) + "-ը զբաղված է։");
    });
    return;
  }

  r.status = "seated";
  r.arrivedAt = new Date().toISOString();
  saveReservations();
  renderAll();
  showToast(r.name + "-ը ժամանեց։ " + getTable(r.tableId).name + "-ը զբաղված է։");
}

// Սեղանի ազատում → ամրագրումը դառնում է «Ավարտված»
function releaseReservation(id) {
  const r = getReservation(id);
  if (!r || r.status !== "seated") return;
  if (LAN_MODE) {
    window.LanReservations.act(r, "release", function () { showToast(tableLabel(r.tableId) + "-ը ազատվեց ✓"); });
    return;
  }
  r.status = "completed";
  r.completedAt = new Date().toISOString();
  saveReservations();
  renderAll();
  showToast(getTable(r.tableId).name + "-ը ազատվեց ✓");
}

// Ամրագրման չեղարկում
function cancelReservation(id) {
  const r = getReservation(id);
  if (!r || r.status !== "reserved") return;
  if (LAN_MODE) {
    window.LanReservations.act(r, "cancel", function () { showToast("Ամրագրումը չեղարկվեց", "warning"); });
    return;
  }
  r.status = "cancelled";
  r.cancelledAt = new Date().toISOString();
  saveReservations();
  renderAll();
  showToast("Ամրագրումը չեղարկվեց", "warning");
}

// Հյուրը չեկավ → ամրագրումը դառնում է «Չեկավ», սեղանը ազատվում է,
// իսկ ամրագրումը մնում է պատմության մեջ
function noShowReservation(id) {
  const r = getReservation(id);
  if (LAN_MODE && r && Core.canMarkNoShow(r, nowContext())) {
    window.LanReservations.act(r, "noshow", function () {
      showToast(r.name + "-ը չեկավ։ " + tableLabel(r.tableId) + "-ը ազատվեց։", "warning");
    });
    return;
  }
  if (!r || !Core.markNoShow(r, nowContext())) {
    showToast("«Չեկավ» կարելի է նշել միայն սկսված ամրագրման համար։", "error");
    return;
  }
  saveReservations();
  renderAll();
  showToast(r.name + "-ը չեկավ։ " + tableLabel(r.tableId) + "-ը ազատվեց։", "warning");
}

// «Չեկավ»-ի չեղարկում․ ստուգում ենք սեղանը, տարողունակությունը և կրկնակի ամրագրումը,
// ապա հաստատումից հետո ամրագրումը նորից դառնում է «Ամրագրված»
function undoNoShowContext() {
  const ctx = nowContext();
  return { settings: settings, reservations: reservations, today: ctx.today, nowMin: ctx.nowMin };
}

function requestUndoNoShow(id) {
  const r = getReservation(id);
  if (!r) return;
  const errors = Core.validateUndoNoShow(r, undoNoShowContext());
  if (errors.length) {
    showToast("Հնարավոր չէ վերականգնել․ " + errors.join(" "), "error");
    return;
  }
  askConfirm("Չեղարկե՞լ «Չեկավ»-ը", r.name + "-ի ամրագրումը (" + formatDateShort(r.date) + ", " + r.time + "–" +
    endLabel(r) + ") կվերադառնա «Ամրագրված» կարգավիճակի, և " + tableLabel(r.tableId) + "-ը կրկին կզբաղեցվի այդ ժամին։",
    "Այո, վերականգնել", function () {
    if (LAN_MODE) {
      window.LanReservations.act(r, "undo-noshow", function () { showToast(r.name + "-ի ամրագրումը վերականգնվեց ✓"); });
      return;
    }
    const result = Core.undoNoShow(r, undoNoShowContext()); // կրկին ստուգում ենք հաստատման պահին
    if (!result.ok) {
      showToast("Հնարավոր չէ վերականգնել․ " + result.errors.join(" "), "error");
      return;
    }
    saveReservations();
    renderAll();
    showToast(r.name + "-ի ամրագրումը վերականգնվեց ✓");
  });
}

// Բոլոր data-action կոճակների մշակումը մեկ տեղում
function handleAction(action, id, tableId, zoneId, data) {
  data = data || {};
  const r = id ? getReservation(id) : null;

  switch (action) {
    case "new":
      openReservationForm({ mode: "new", tableId: tableId });
      break;
    case "walkin":
      openReservationForm({ mode: "walkin", tableId: tableId });
      break;
    case "edit":
      openReservationForm({ mode: "edit", id: id });
      break;
    case "arrive":
      markArrived(id);
      break;
    case "release":
      askConfirm("Ազատե՞լ սեղանը", r.name + "-ի հյուրերը հեռացել են, և " +
        getTable(r.tableId).name + "-ը կդառնա ազատ։", "Այո, ազատել", function () {
        releaseReservation(id);
      });
      break;
    case "cancel":
      askConfirm("Չեղարկե՞լ ամրագրումը", r.name + "-ի ամրագրումը (" + formatDateShort(r.date) + ", " +
        r.time + ") կչեղարկվի։", "Այո, չեղարկել", function () {
        cancelReservation(id);
      });
      break;
    case "noshow":
      askConfirm("Նշե՞լ «Չեկավ»", r.name + "-ի ամրագրումը (" + formatDateShort(r.date) + ", " + r.time +
        ") կնշվի «Չեկավ», և " + tableLabel(r.tableId) + "-ը կազատվի։ Ամրագրումը կմնա պատմության մեջ։",
        "Այո, չեկավ", function () {
        noShowReservation(id);
      });
      break;
    case "undo-noshow":
      requestUndoNoShow(id);
      break;
    case "open-table":
      closeModal("booking-modal");
      openTableModal(tableId);
      break;
    case "cal-slot":
      openCalendarSlot(tableId, data.abs);
      break;
    case "cal-booking":
      openBookingModal(id);
      break;
    case "cal-goto-day":
      calView = "day";
      calSetDate(data.date);
      break;
    case "cal-nav":
      calNavigate(Number(data.dir));
      break;
    case "cal-today":
      calSetDate(todayStr());
      break;
    case "cal-view":
      calView = data.calview === "week" ? "week" : "day";
      calScrollToNow = true;
      renderCalendar();
      break;
    case "cal-zone":
      calZone = zoneId || "all";
      renderCalendar();
      break;
    case "zone-add":
      openZoneForm(null);
      break;
    case "zone-edit":
      openZoneForm(zoneId);
      break;
    case "zone-delete":
      requestDeleteZone(zoneId);
      break;
    case "table-add":
      openTableForm(null);
      break;
    case "table-edit":
      openTableForm(tableId);
      break;
    case "table-toggle":
      toggleTableActive(tableId);
      break;
    case "table-delete":
      requestDeleteTable(tableId);
      break;
    case "hours-copy":
      copyMondayHours();
      break;
    default:
      // Մենյուի, պատվերների և խոհանոցի գործողությունները (admin-menu.js)
      if (window.AdminMenu) window.AdminMenu.handle(action, id, data);
  }
}

/* =========================================================
   10ա. ԿԱՐԳԱՎՈՐՈՒՄՆԵՐ (սրահներ, սեղաններ, աշխատանքային ժամեր)
   ========================================================= */

// Ընդհանուր օգնական․ փոփոխությունը պահպանում և թարմացնում է էջը
// result-ը core.js-ի saveTable/deleteTable/... ֆունկցիաների պատասխանն է,
// onSaved-ը կանչվում է հաջող պահպանումից հետո (LAN-ում՝ սերվերի պատասխանից հետո)
function applySettingsResult(result, onSaved) {
  if (!result.ok) return false;
  if (LAN_MODE) {
    window.LanReservations.saveSettings(result.settings, onSaved);
    return true;
  }
  settings = result.settings;
  saveSettings();
  renderAll();
  onSaved();
  return true;
}

function renderSettings() {
  renderHoursForm();
  renderZonesList();
  renderSettingsTables();
}

// ---------- Աշխատանքային ժամեր ----------
// Ձևաթուղթը վերակառուցում ենք միայն, եթե օգտատերը այն չի խմբագրում
let hoursDirty = false;

function renderHoursForm() {
  if (hoursDirty) return;
  $("hours-list").innerHTML = WEEK_ORDER.map(function (dayIndex) {
    const day = settings.hours[dayIndex];
    return '<div class="hours-row' + (day.closed ? " closed" : "") + '" data-day="' + dayIndex + '">' +
      '<span class="day-name">' + WEEKDAYS[dayIndex] + "</span>" +
      '<label class="switch"><input type="checkbox" class="h-open-toggle"' + (day.closed ? "" : " checked") +
      ' aria-label="' + WEEKDAYS[dayIndex] + ' — բաց է"><span class="switch-label">' + (day.closed ? "Փակ է" : "Բաց է") + "</span></label>" +
      '<span class="hours-times">' +
      '<input type="time" class="h-open" step="900" value="' + day.open + '"' + (day.closed ? " disabled" : "") +
      ' aria-label="' + WEEKDAYS[dayIndex] + ' — բացում">' +
      '<span aria-hidden="true">–</span>' +
      '<input type="time" class="h-close" step="900" value="' + day.close + '"' + (day.closed ? " disabled" : "") +
      ' aria-label="' + WEEKDAYS[dayIndex] + ' — փակում">' +
      '<small class="h-next"' + (!day.closed && Core.isOvernight(day) ? "" : " hidden") + ">հաջորդ օրը</small>" +
      "</span></div>";
  }).join("");
  $("hours-error").hidden = true;
}

// Կարդում է ժամերը ձևաթղթից (7 օր, 0 = կիրակի)
function readHoursForm() {
  const days = settings.hours.map(function (d) { return Object.assign({}, d); });
  document.querySelectorAll("#hours-list .hours-row").forEach(function (row) {
    const index = Number(row.dataset.day);
    days[index] = {
      closed: !row.querySelector(".h-open-toggle").checked,
      open: row.querySelector(".h-open").value,
      close: row.querySelector(".h-close").value
    };
  });
  return days;
}

function showBoxErrors(boxId, errors) {
  const box = $(boxId);
  box.innerHTML = "<ul>" + errors.map(function (e) { return "<li>" + escapeHtml(e) + "</li>"; }).join("") + "</ul>";
  box.hidden = false;
}

function handleHoursSubmit(event) {
  event.preventDefault();
  const days = readHoursForm();
  const result = Core.saveHours(settings, days);
  if (!result.ok) {
    showBoxErrors("hours-error", result.errors);
    return;
  }

  const commit = function () {
    applySettingsResult(result, function () {
      hoursDirty = false;
      renderHoursForm();
      showToast("Աշխատանքային ժամերը պահպանվեցին ✓");
    });
  };

  // Եղած ամրագրումները չենք փոխում, բայց զգուշացնում ենք, եթե դրանք դուրս են մնում նոր ժամերից
  const outside = Core.reservationsOutsideHours(result.settings, reservations, todayStr());
  if (outside.length > 0) {
    askConfirm("Պահպանե՞լ նոր ժամերը", outside.length + " ակտիվ ամրագրում դուրս կմնա նոր աշխատանքային ժամերից (" +
      outside.slice(0, 3).map(function (r) { return formatDateShort(r.date) + " " + r.time + ", " + r.name; }).join("; ") +
      (outside.length > 3 ? "; …" : "") + ")։ Ամրագրումները կպահպանվեն, բայց ստուգեք դրանք։", "Այո, պահպանել", commit);
  } else {
    commit();
  }
}

// Երկուշաբթիի ժամերը կիրառում է բոլոր օրերի համար
function copyMondayHours() {
  const rows = document.querySelectorAll("#hours-list .hours-row");
  const monday = document.querySelector('#hours-list .hours-row[data-day="1"]');
  rows.forEach(function (row) {
    if (row === monday) return;
    row.querySelector(".h-open-toggle").checked = monday.querySelector(".h-open-toggle").checked;
    row.querySelector(".h-open").value = monday.querySelector(".h-open").value;
    row.querySelector(".h-close").value = monday.querySelector(".h-close").value;
    syncHoursRow(row);
  });
  hoursDirty = true;
}

function syncHoursRow(row) {
  const open = row.querySelector(".h-open-toggle").checked;
  row.classList.toggle("closed", !open);
  row.querySelector(".switch-label").textContent = open ? "Բաց է" : "Փակ է";
  row.querySelector(".h-open").disabled = !open;
  row.querySelector(".h-close").disabled = !open;
  // Եթե փակման ժամը բացումից շուտ է, սրճարանը փակվում է հաջորդ օրը (կեսգիշերից հետո)
  const openTime = row.querySelector(".h-open").value;
  const closeTime = row.querySelector(".h-close").value;
  row.querySelector(".h-next").hidden = !(open && openTime && closeTime && closeTime < openTime);
}

// ---------- Սրահներ ----------
function renderZonesList() {
  const tables = Core.visibleTables(settings);
  const list = $("zones-list");
  if (settings.zones.length === 0) {
    list.innerHTML = '<li class="muted small">Սրահներ դեռ չկան։ Ավելացրեք առաջինը։</li>';
    return;
  }
  list.innerHTML = settings.zones.map(function (zone) {
    const count = tables.filter(function (t) { return t.zoneId === zone.id; }).length;
    return '<li class="settings-item">' +
      '<div class="settings-item-main"><strong>' + escapeHtml(zone.name) + "</strong>" +
      '<span class="muted small">' + count + " սեղան</span></div>" +
      '<div class="actions">' +
      '<button class="btn-sm" data-action="zone-edit" data-zone="' + zone.id + '">Խմբագրել</button>' +
      '<button class="btn-sm danger" data-action="zone-delete" data-zone="' + zone.id + '"' +
      (count > 0 ? ' title="Սրահում կան սեղաններ"' : "") + ">Ջնջել</button>" +
      "</div></li>";
  }).join("");
}

function openZoneForm(zoneId) {
  editingZoneId = zoneId || null;
  const zone = zoneId ? Core.getZone(settings, zoneId) : null;
  $("zone-modal-title").textContent = zone ? "Խմբագրել սրահը" : "Նոր սրահ";
  $("z-name").value = zone ? zone.name : "";
  $("zone-error").hidden = true;
  openModal("zone-modal");
  setTimeout(function () { $("z-name").focus(); }, 50);
}

function handleZoneSubmit(event) {
  event.preventDefault();
  const result = Core.saveZone(settings, $("z-name").value, editingZoneId);
  if (!result.ok) {
    showBoxErrors("zone-error", result.errors);
    return;
  }
  const isNew = editingZoneId === null;
  applySettingsResult(result, function () {
    closeModal("zone-modal");
    showToast(isNew ? "Սրահը ավելացվեց ✓" : "Սրահը թարմացվեց ✓");
  });
}

function requestDeleteZone(zoneId) {
  const zone = Core.getZone(settings, zoneId);
  if (!zone) return;
  // Նախնական ստուգում՝ առանց հաստատման պատուհանի
  const check = Core.deleteZone(settings, zoneId);
  if (!check.ok) {
    showToast(check.errors[0], "error");
    return;
  }
  askConfirm("Ջնջե՞լ սրահը", "«" + zone.name + "» սրահը կջնջվի։", "Այո, ջնջել", function () {
    applySettingsResult(Core.deleteZone(settings, zoneId), function () { showToast("Սրահը ջնջվեց", "warning"); });
  });
}

// ---------- Սեղաններ ----------
function renderSettingsTables() {
  const tables = Core.visibleTables(settings);
  const activeCount = tables.filter(function (t) { return t.active; }).length;
  $("settings-tables-summary").textContent = tables.length + " սեղան · " + activeCount + " ակտիվ · առավելագույնը " +
    Core.maxSeats(settings) + " հյուր";

  const container = $("settings-tables");
  if (tables.length === 0) {
    container.innerHTML = '<p class="muted small">Սեղաններ չկան։ Ավելացրեք առաջինը։</p>';
    return;
  }

  container.innerHTML = tablesByZone(tables).map(function (group) {
    return '<div class="settings-zone"><p class="section-title">' + escapeHtml(group.name) + "</p>" +
      '<ul class="settings-list">' + group.tables.map(function (table) {
        const actives = Core.activeReservationsForTable(reservations, table.id);
        const locked = actives.length > 0;
        return '<li class="settings-item' + (table.active ? "" : " inactive") + '">' +
          '<div class="settings-item-main">' +
          '<strong>' + escapeHtml(table.name) + ' <span class="muted small">#' + table.id + "</span></strong>" +
          '<span class="muted small">' + table.seats + " տեղ" +
          (locked ? " · " + actives.length + " ակտիվ ամրագրում" : "") + "</span></div>" +
          '<span class="badge ' + (table.active ? "badge-free" : "badge-cancelled") + '">' +
          (table.active ? "Ակտիվ" : "Անջատված") + "</span>" +
          '<div class="actions">' +
          (table.active ? '<a class="btn-sm" href="menu.html?table=' + table.id + '" target="_blank" rel="noopener" ' +
            'title="Հյուրի մենյուի հղումը այս սեղանի համար (QR կոդի համար)">Մենյու ↗</a>' : "") +
          '<button class="btn-sm" data-action="table-edit" data-table="' + table.id + '">Խմբագրել</button>' +
          '<button class="btn-sm' + (table.active ? " warn" : " success") + '" data-action="table-toggle" data-table="' + table.id + '"' +
          (table.active && locked ? ' title="Ունի ակտիվ ամրագրումներ"' : "") + ">" +
          (table.active ? "Անջատել" : "Միացնել") + "</button>" +
          '<button class="btn-sm danger" data-action="table-delete" data-table="' + table.id + '"' +
          (locked ? ' title="Ունի ակտիվ ամրագրումներ"' : "") + ">Ջնջել</button>" +
          "</div></li>";
      }).join("") + "</ul></div>";
  }).join("");
}

function openTableForm(tableId) {
  editingTableId = tableId ? Number(tableId) : null;
  const table = editingTableId ? getTable(editingTableId) : null;

  $("table-edit-title").textContent = table ? "Խմբագրել՝ " + table.name : "Նոր սեղան";
  $("t-name").value = table ? table.name : "Սեղան " + settings.nextTableId;
  $("t-seats").value = table ? table.seats : 4;
  $("t-seats").max = String(Core.MAX_TABLE_SEATS);
  $("t-active").checked = table ? table.active : true;
  $("t-zone").innerHTML = (settings.zones.length ? "" : '<option value="">Առանց սրահի</option>') +
    settings.zones.map(function (zone) {
      return '<option value="' + zone.id + '"' + (table && table.zoneId === zone.id ? " selected" : "") + ">" +
        escapeHtml(zone.name) + "</option>";
    }).join("");

  const actives = table ? Core.activeReservationsForTable(reservations, table.id) : [];
  $("t-hint").textContent = actives.length
    ? "Այս սեղանն ունի " + actives.length + " ակտիվ ամրագրում․ այն չի կարելի անջատել կամ փոքրացնել դրանց հյուրերի քանակից։"
    : "";
  $("table-edit-error").hidden = true;
  openModal("table-edit-modal");
  setTimeout(function () { $("t-name").focus(); $("t-name").select(); }, 50);
}

function readTableForm() {
  return {
    name: $("t-name").value,
    seats: Number($("t-seats").value),
    zoneId: $("t-zone").value || null,
    active: $("t-active").checked
  };
}

function handleTableSubmit(event) {
  event.preventDefault();
  const result = Core.saveTable(settings, reservations, readTableForm(), editingTableId);
  if (!result.ok) {
    showBoxErrors("table-edit-error", result.errors);
    return;
  }
  const isNew = editingTableId === null;
  applySettingsResult(result, function () {
    closeModal("table-edit-modal");
    showToast(isNew ? "Սեղանը ավելացվեց ✓" : "Սեղանը թարմացվեց ✓");
  });
}

// Արագ միացնել / անջատել ցուցակից
function toggleTableActive(tableId) {
  const table = getTable(tableId);
  if (!table) return;
  const result = Core.saveTable(settings, reservations, {
    name: table.name, seats: table.seats, zoneId: table.zoneId, active: !table.active
  }, table.id);
  if (!result.ok) {
    showToast(result.errors[0], "error");
    return;
  }
  applySettingsResult(result, function () {
    showToast(table.name + (table.active ? "-ը անջատվեց" : "-ը միացվեց ✓"), table.active ? "warning" : "success");
  });
}

function requestDeleteTable(tableId) {
  const table = getTable(tableId);
  if (!table) return;
  const check = Core.deleteTable(settings, reservations, table.id);
  if (!check.ok) {
    showToast(check.errors[0], "error");
    return;
  }
  askConfirm("Ջնջե՞լ սեղանը", table.name + "-ը կջնջվի։" +
    (check.softDeleted ? " Պատմության ամրագրումները կպահպանվեն։" : ""), "Այո, ջնջել", function () {
    applySettingsResult(Core.deleteTable(settings, reservations, table.id), function () {
      showToast(table.name + "-ը ջնջվեց", "warning");
    });
  });
}

/* =========================================================
   10բ. ՕՐԱՑՈՒՅՑ (օր / շաբաթ, 15 րոպեանոց սլոթեր)
   ========================================================= */

const CAL_KIND_LABELS = {
  reserved: "Ամրագրված",
  seated: "Զբաղված",
  late: "Ուշացած",
  completed: "Ավարտված",
  noshow: "Չեկավ"
};
const WEEKDAYS_SHORT = ["Կիր", "Երկ", "Երք", "Չրք", "Հնգ", "Ուրբ", "Շբթ"];

function calTablesHtmlGroups(tables) {
  return tablesByZone(tables);
}

// Ամսաթվի և աշխատանքային ժամերի տեքստը օրացույցի վերնագրի համար
function calDayHoursText(date) {
  const day = Core.getDayHours(settings, date);
  return day.closed ? "Փակ է" : Core.hoursLabel(day);
}

function renderCalendar() {
  if (!calDate) calDate = todayStr();
  $("cal-date").value = calDate;
  document.querySelectorAll("#cal-viewswitch [data-calview]").forEach(function (b) {
    const active = b.dataset.calview === calView;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", active ? "true" : "false");
  });

  // Սրահների ֆիլտր
  const zones = Cal.zoneOptions(settings);
  if (calZone !== "all" && !zones.some(function (z) { return z.id === calZone; })) calZone = "all";
  $("cal-zones").innerHTML = [{ id: "all", name: "Բոլոր սրահները" }].concat(zones).map(function (z) {
    return '<button class="chip' + (z.id === calZone ? " active" : "") + '" data-action="cal-zone" data-zone="' +
      escapeHtml(z.id) + '" aria-pressed="' + (z.id === calZone) + '">' + escapeHtml(z.name) + "</button>";
  }).join("");

  // Ոլորման դիրքը պահպանում ենք 30 վայրկյանը մեկ թարմացման ժամանակ
  const oldScroll = $("cal-scroll");
  const scrollLeft = oldScroll ? oldScroll.scrollLeft : 0;

  if (calView === "week") renderCalendarWeek();
  else renderCalendarDay();

  const scroller = $("cal-scroll");
  if (scroller) {
    if (calScrollToNow) {
      // Օրվա տեսքում՝ ներկա ժամը, շաբաթվա տեսքում՝ ընտրված օրը (կարևոր է հեռախոսում)
      const marker = scroller.querySelector(calView === "week" ? ".cal-week-day.selected" : ".cal-now");
      const nameWidth = scroller.querySelector(".cal-name") ? scroller.querySelector(".cal-name").offsetWidth : 0;
      const offset = calView === "week" ? 0 : 60;
      scroller.scrollLeft = marker ? Math.max(0, marker.offsetLeft - nameWidth - offset) : 0;
    } else {
      scroller.scrollLeft = scrollLeft;
    }
  }
  // Ոլորում ենք միայն, երբ օրացույցը տեսանելի է (հակառակ դեպքում չափերը 0 են)
  if ($("view-calendar").classList.contains("active")) calScrollToNow = false;
}

function calBookingTitle(r) {
  return r.name + " · " + r.time + "–" + endLabel(r) + " · " + r.guests + " հյուր · " +
    tableLabel(r.tableId) + " · " + (isLate(r) ? "Ուշացած" : STATUS_LABELS[r.status]);
}

// ---------- Օրվա տեսք ----------
function renderCalendarDay() {
  const ctx = nowContext();
  const L = Cal.dayLayout(settings, reservations, calDate, ctx);
  $("cal-subtitle").textContent = WEEKDAYS[Core.weekdayOf(calDate)] + ", " + formatDate(calDate) + " · " +
    calDayHoursText(calDate);

  const body = $("cal-body");
  if (L.closed) {
    body.innerHTML = '<div class="empty"><span class="empty-icon">🌙</span><p>Այս օրը սրճարանը փակ է</p>' +
      '<button class="link-btn" data-view="settings">Աշխատանքային ժամեր →</button></div>';
    return;
  }

  const bookedIds = L.bookings.map(function (b) { return b.tableId; });
  const tables = Cal.tablesForView(settings, bookedIds, calZone);
  if (tables.length === 0) {
    body.innerHTML = '<div class="empty"><span class="empty-icon">🪑</span><p>Այս ֆիլտրով սեղաններ չկան</p></div>';
    return;
  }

  const midnight = Core.absMinutes(calDate, Core.DAY);
  const nowAbs = Core.nowAbs(ctx);

  // Ժամերի վերնագիր (ամեն ժամ՝ 4 սլոթ)
  let head = "";
  for (let i = 0; i < L.slots; i++) {
    const abs = Cal.slotAbs(L, i);
    if (abs % 60 !== 0) continue;
    head += '<span class="cal-hour" style="grid-column:' + (i + 1) + " / span " + Math.min(4, L.slots - i) + '">' +
      Core.minutesToTime(abs) + (abs >= midnight ? "<small>+1</small>" : "") + "</span>";
  }

  let rows = "";
  calTablesHtmlGroups(tables).forEach(function (group) {
    rows += '<div class="cal-zone-row"><span>' + escapeHtml(group.name) + "</span></div>";
    group.tables.forEach(function (table) {
      let track = "";
      for (let i = 0; i < L.slots; i++) {
        const state = Cal.slotState(L, table, i, ctx);
        if (state === "booked") continue;
        const abs = Cal.slotAbs(L, i);
        const cls = "cal-slot " + state + (abs % 60 === 0 ? " hour-start" : "") + (abs === midnight ? " midnight" : "");
        const time = Core.minutesToTime(abs);
        if (state === "free") {
          track += '<button class="' + cls + '" style="grid-column:' + (i + 1) + '" data-action="cal-slot" data-table="' +
            table.id + '" data-abs="' + abs + '" aria-label="' + escapeHtml(table.name) + ", " + time + " — ազատ" +
            '" title="' + escapeHtml(table.name) + " · " + time + ' — ազատ"></button>';
        } else {
          track += '<span class="' + cls + '" style="grid-column:' + (i + 1) + '" aria-hidden="true"></span>';
        }
      }
      L.bookings.forEach(function (b) {
        if (b.tableId !== table.id || b.endSlot <= b.startSlot) return;
        const r = b.reservation;
        track += '<button class="cal-booking k-' + b.kind + " lane-" + b.lane +
          (b.clippedStart ? " clip-start" : "") + (b.clippedEnd ? " clip-end" : "") + (b.overstay ? " overstay" : "") +
          '" style="grid-column:' + (b.startSlot + 1) + " / " + (b.endSlot + 1) + '" data-action="cal-booking" data-id="' +
          r.id + '" title="' + escapeHtml(calBookingTitle(r)) + '" aria-label="' + escapeHtml(calBookingTitle(r)) + '">' +
          (b.lane === "main"
            ? "<strong>" + escapeHtml(r.name) + "</strong><small>" + r.time + "–" + endLabel(r) + " · " + r.guests + " հյ․</small>"
            : "") + "</button>";
      });
      if (nowAbs >= L.start && nowAbs <= L.end) {
        track += '<span class="cal-now" style="left:calc(var(--slot-w) * ' + ((nowAbs - L.start) / Cal.SLOT).toFixed(3) +
          ')" aria-hidden="true"></span>';
      }
      rows += '<div class="cal-row' + (table.active && !table.deleted ? "" : " inactive") + '">' +
        '<div class="cal-name"><strong>' + escapeHtml(table.name) + "</strong><small>" + table.seats + " տեղ" +
        (table.deleted ? " · ջնջված" : (!table.active ? " · անջատված" : "")) + "</small></div>" +
        '<div class="cal-track" data-table="' + table.id + '">' + track + "</div></div>";
    });
  });

  body.innerHTML = '<div class="cal-scroll" id="cal-scroll"><div class="cal-grid" style="--slots:' + L.slots + '">' +
    '<div class="cal-row cal-head"><div class="cal-name">Սեղան</div><div class="cal-track">' + head + "</div></div>" +
    rows + "</div></div>";
}

// ---------- Շաբաթվա տեսք ----------
function renderCalendarWeek() {
  const ctx = nowContext();
  const today = todayStr();
  const dates = Cal.weekDates(calDate);
  const layouts = dates.map(function (d) { return Cal.dayLayout(settings, reservations, d, ctx); });
  $("cal-subtitle").textContent = formatDate(dates[0]) + " – " + formatDate(dates[6]);

  const bookedIds = [];
  layouts.forEach(function (L) { L.bookings.forEach(function (b) { bookedIds.push(b.tableId); }); });
  const tables = Cal.tablesForView(settings, bookedIds, calZone);
  const body = $("cal-body");
  if (tables.length === 0) {
    body.innerHTML = '<div class="empty"><span class="empty-icon">🪑</span><p>Այս ֆիլտրով սեղաններ չկան</p></div>';
    return;
  }

  let head = '<div class="cal-name">Սեղան</div>';
  dates.forEach(function (d) {
    const date = new Date(d + "T00:00:00");
    head += '<button class="cal-week-day' + (d === today ? " today" : "") + (d === calDate ? " selected" : "") +
      '" data-action="cal-goto-day" data-date="' + d + '"><strong>' + WEEKDAYS_SHORT[date.getDay()] + " " + date.getDate() +
      "</strong><small>" + calDayHoursText(d) + "</small></button>";
  });

  let rows = "";
  calTablesHtmlGroups(tables).forEach(function (group) {
    rows += '<div class="cal-zone-row"><span>' + escapeHtml(group.name) + "</span></div>";
    group.tables.forEach(function (table) {
      let cells = "";
      layouts.forEach(function (L, idx) {
        // Գծերը չեն ծածկում իրար․ հատվողները դասավորվում են տարբեր շարքերում
        const packed = Cal.weekBars(L, table.id, 30);
        const active = packed.bars.filter(function (bar) { return bar.booking.lane === "main"; }).length;
        let bars = "";
        packed.bars.forEach(function (bar) {
          const r = bar.booking.reservation;
          bars += '<button class="cal-bar k-' + bar.booking.kind + " lane-" + bar.booking.lane + '" style="left:' +
            bar.left.toFixed(2) + "%;width:" + bar.width.toFixed(2) + "%;--row:" + bar.row + '" data-action="cal-booking" data-id="' +
            r.id + '" title="' + escapeHtml(calBookingTitle(r)) + '" aria-label="' + escapeHtml(calBookingTitle(r)) + '">' +
            '<span class="cal-bar-time">' + r.time + '</span><span class="cal-bar-name">' + escapeHtml(r.name) + "</span></button>";
        });
        cells += '<div class="cal-week-cell' + (L.closed ? " closed" : "") + (dates[idx] === today ? " today" : "") +
          '" style="--rows:' + packed.rows + '">' +
          '<button class="cal-week-open" data-action="cal-goto-day" data-date="' + dates[idx] + '" aria-label="' +
          escapeHtml(table.name) + ", " + formatDate(dates[idx]) + " — " + active + ' ամրագրում"></button>' +
          (active ? '<span class="cal-count">' + active + "</span>" : "") + bars + "</div>";
      });
      rows += '<div class="cal-week-row"><div class="cal-name"><strong>' + escapeHtml(table.name) + "</strong><small>" +
        table.seats + " տեղ</small></div>" + cells + "</div>";
    });
  });

  body.innerHTML = '<div class="cal-scroll" id="cal-scroll"><div class="cal-week">' +
    '<div class="cal-week-row cal-week-head">' + head + "</div>" + rows + "</div></div>";
}

// ---------- Գործողություններ ----------
function calNavigate(direction) {
  calDate = addDays(calDate || todayStr(), (calView === "week" ? 7 : 1) * direction);
  calScrollToNow = true;
  renderCalendar();
}

function calSetDate(date) {
  calDate = date || todayStr();
  calScrollToNow = true;
  renderCalendar();
}

// Ազատ սլոթ → նախապես լրացված ամրագրման ձևաթուղթ (ստուգումները նույնն են)
function openCalendarSlot(tableId, abs) {
  const ctx = nowContext();
  const L = Cal.dayLayout(settings, reservations, calDate, ctx);
  const at = Cal.slotDateTime(Number(abs));
  openReservationForm({
    mode: "new",
    tableId: tableId,
    date: at.date,
    time: at.time,
    duration: Cal.suggestDuration(Cal.freeDuration(L, tableId, Number(abs)))
  });
}

// ---------- Ամրագրման մանրամասներ ----------
function openBookingModal(id) {
  if (!getReservation(id)) return;
  openBookingId = id;
  renderBookingModal(id);
  openModal("booking-modal");
}

function renderBookingModal(id) {
  const r = getReservation(id);
  if (!r) {
    closeModal("booking-modal");
    return;
  }
  const table = getTable(r.tableId);
  $("booking-modal-title").textContent = r.name;
  const row = function (label, value) {
    return "<div><dt>" + label + "</dt><dd>" + value + "</dd></div>";
  };
  const actions = reservationActionsHtml(r);
  $("booking-modal-body").innerHTML =
    '<p class="booking-status">' + statusBadgeHtml(r) + "</p>" +
    '<dl class="booking-details">' +
    row("Ամսաթիվ", formatDate(r.date) + " (" + WEEKDAYS[Core.weekdayOf(r.date)] + ")") +
    row("Ժամ", r.time + "–" + endLabel(r) + " · " + formatDuration(Number(r.duration))) +
    row("Սեղան", escapeHtml(tableLabel(r.tableId)) + (table ? " · " + escapeHtml(Core.zoneName(settings, table.zoneId)) : "")) +
    row("Հյուրեր", String(r.guests)) +
    row("Հեռախոս", r.phone ? escapeHtml(r.phone) : "—") +
    (r.notes ? row("Նշումներ", escapeHtml(r.notes)) : "") +
    "</dl>" +
    (actions ? '<div class="actions booking-actions">' + actions + "</div>" : "") +
    (table && !table.deleted
      ? '<div class="detail-actions single"><button class="btn btn-ghost" data-action="open-table" data-table="' + table.id +
        '">Սեղանի մանրամասներ</button></div>'
      : "");
}

/* =========================================================
   11. ԾԱՆՈՒՑՈՒՄՆԵՐ, ՆԱՎԻԳԱՑԻԱ, ՌԵԺԻՄ
   ========================================================= */

// Ցույց է տալիս փոքր ծանուցում էկրանի անկյունում
// type — "success", "error" կամ "warning"
function showToast(message, type) {
  const toast = document.createElement("div");
  toast.className = "toast " + (type || "success");
  toast.textContent = message;
  $("toasts").appendChild(toast);

  // 3.5 վայրկյան հետո ծանուցումը անհետանում է
  setTimeout(function () {
    toast.classList.add("hide");
    setTimeout(function () { toast.remove(); }, 300);
  }, 3500);
}

// Բաժինների միջև անցում (Վահանակ / Սեղաններ / Պատմություն / Կարգավորումներ)
function switchView(viewName) {
  if (LAN_MODE && window.LanReservations && !window.LanReservations.canOpen(viewName)) return; // դերը չունի իրավունք
  // Կարգավորումներից դուրս գալիս չպահպանված ժամերը չեղարկվում են
  if (viewName !== "settings" && hoursDirty) {
    hoursDirty = false;
    renderHoursForm();
  }
  document.querySelectorAll(".view").forEach(function (section) {
    section.classList.toggle("active", section.id === "view-" + viewName);
  });
  document.querySelectorAll(".nav-btn").forEach(function (button) {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
  setNavOpen(false);
  window.scrollTo({ top: 0, behavior: "smooth" });
  // Օրացույցը բացելիս ոլորում ենք ներկա ժամին
  if (viewName === "calendar") {
    calScrollToNow = true;
    renderCalendar();
  }
}

// Հեռախոսում/պլանշետում կողային մենյուն բացվում է որպես պանել (drawer)
function setNavOpen(open) {
  document.body.classList.toggle("nav-open", open);
  $("nav-toggle").setAttribute("aria-expanded", open ? "true" : "false");
}

// Սեղանների ֆիլտրի փոփոխում
function setTableFilter(filter) {
  tableFilter = filter;
  document.querySelectorAll("#table-filter .chip").forEach(function (chip) {
    chip.classList.toggle("active", chip.dataset.filter === filter);
  });
  renderTables();
}

// Light / Dark ռեժիմ
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_KEY, theme);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved) {
    applyTheme(saved);
  } else {
    // Եթե օգտատերը դեռ չի ընտրել, վերցնում ենք համակարգի կարգավորումը
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-theme", prefersDark ? "dark" : "light");
  }
}

/* =========================================================
   12. EVENT LISTENERS — իրադարձությունների մշակիչներ
   ========================================================= */

// Մեկ ընդհանուր click մշակիչ ամբողջ էջի համար (event delegation)
document.addEventListener("click", function (event) {
  // 1) Գործողությունների կոճակներ (data-action)
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    event.preventDefault();
    handleAction(actionButton.dataset.action, actionButton.dataset.id, actionButton.dataset.table,
      actionButton.dataset.zone, actionButton.dataset);
    return;
  }

  // 2) Նավիգացիա (data-view)
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    event.preventDefault();
    switchView(viewButton.dataset.view);
    return;
  }

  // 3) Վիճակագրության քարտեր → սեղաններ համապատասխան ֆիլտրով
  const statCard = event.target.closest("[data-goto-filter]");
  if (statCard) {
    setTableFilter(statCard.dataset.gotoFilter);
    switchView("tables");
    return;
  }

  // 4) «Այսօրվա ամրագրումներ» քարտ → պատմություն այսօրվա ամսաթվով
  if (event.target.closest("[data-goto-history-today]")) {
    historyDate.value = todayStr();
    historyStatus.value = "all";
    renderHistory();
    switchView("history");
    return;
  }

  // 5) Սեղանների ֆիլտրի կոճակներ
  const chip = event.target.closest("#table-filter .chip");
  if (chip) {
    setTableFilter(chip.dataset.filter);
    return;
  }

  // 6) Պատուհանի փակման կոճակներ
  const closeButton = event.target.closest("[data-close-modal]");
  if (closeButton) {
    closeModal(closeButton.closest(".modal-overlay").id);
    return;
  }

  // 7) Սեղմում մուգ ֆոնի վրա → պատուհանը փակվում է
  if (event.target.classList.contains("modal-overlay")) {
    closeModal(event.target.id);
  }
});

// Հաստատման «Այո» կոճակը
$("confirm-ok").addEventListener("click", function () {
  const callback = confirmCallback;
  closeModal("confirm-modal");
  if (callback) callback();
});

// Escape ստեղնը փակում է վերջին բացված պատուհանը
document.addEventListener("keydown", function (event) {
  if (event.key !== "Escape") return;
  const openModals = document.querySelectorAll(".modal-overlay.open");
  if (openModals.length > 0) {
    closeModal(openModals[openModals.length - 1].id);
  } else if (document.body.classList.contains("nav-open")) {
    setNavOpen(false);
  }
});

// Ձևաթղթի ուղարկում
form.addEventListener("submit", handleFormSubmit);

// Կարգավորումների ձևաթղթեր
$("hours-form").addEventListener("submit", handleHoursSubmit);
$("hours-form").addEventListener("input", function (event) {
  hoursDirty = true;
  $("hours-error").hidden = true;
  const row = event.target.closest(".hours-row");
  if (row) syncHoursRow(row);
});
$("hours-reset").addEventListener("click", function () {
  hoursDirty = false;
  renderHoursForm();
});
$("zone-form").addEventListener("submit", handleZoneSubmit);
$("cal-date").addEventListener("change", function () { calSetDate($("cal-date").value); });
$("table-edit-form").addEventListener("submit", handleTableSubmit);

// Հյուրերի քանակը, ամսաթիվը կամ ժամը փոխելիս թարմացնում ենք սեղանների ցանկը
[fGuests, fDate, fTime, fDuration].forEach(function (input) {
  input.addEventListener("input", function () {
    updateTableOptions();
    hideFormErrors();
  });
});
fTable.addEventListener("change", function () { updateTableOptions(); });

// Պատմության որոնում և ֆիլտրեր
historySearch.addEventListener("input", renderHistory);
historyDate.addEventListener("change", renderHistory);
historyStatus.addEventListener("change", renderHistory);
$("history-reset").addEventListener("click", function () {
  historySearch.value = "";
  historyDate.value = "";
  historyStatus.value = "all";
  renderHistory();
});

// Ռեժիմի փոխարկիչներ (կողային մենյուում և հեռախոսի վերնագրում)
document.querySelectorAll("[data-theme-toggle]").forEach(function (button) {
  button.addEventListener("click", function () {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  });
});

// Կողային մենյուի բացում/փակում (փոքր էկրաններում)
$("nav-toggle").addEventListener("click", function () {
  setNavOpen(!document.body.classList.contains("nav-open"));
});
$("sidebar-backdrop").addEventListener("click", function () { setNavOpen(false); });

// Եթե տվյալները փոխվել են այլ ներդիրում (tab), թարմացնում ենք այստեղ էլ
window.addEventListener("storage", function (event) {
  if (event.key === STORAGE_KEY || event.key === SETTINGS_KEY) {
    if (LAN_MODE) return;
    loadState();
    renderAll();
  } else if (window.AdminMenu && (event.key === window.TableBookMenu.MENU_KEY || event.key === window.TableBookMenu.ORDERS_KEY)) {
    // Հյուրի էջից եկած նոր պատվեր կամ մենյուի փոփոխություն այլ ներդիրում
    window.AdminMenu.reload(event.key);
  }
});

/* =========================================================
   13. ԾՐԱԳՐԻ ՄԵԿՆԱՐԿ
   ========================================================= */

function init() {
  initTheme();

  if (LAN_MODE) {
    // Տվյալները գալիս են սերվերից մուտքից հետո․ localStorage-ի հին ամրագրումներին չենք դիպչում
    settings = Core.defaultSettings();
    renderAll();
    setInterval(renderAll, 30000);
    return;
  }

  // Կարդում ենք պահպանված տվյալները (և անհրաժեշտության դեպքում միգրացիա ենք անում)
  const state = loadState();

  // Առաջին բացման ժամանակ ավելացնում ենք օրինակային տվյալներ
  if (!localStorage.getItem(SEEDED_KEY) && reservations.length === 0) {
    reservations = createDemoData();
    saveReservations();
  }
  localStorage.setItem(SEEDED_KEY, "1");

  renderAll();

  if (state.warnings.length > 0) {
    showToast("Որոշ պահպանված տվյալներ վնասված էին։ Դրանց պատճենը պահվել է localStorage-ում (…_backup_…)։", "error");
  }

  // Ամեն 30 վայրկյանը մեկ թարմացնում ենք ժամը և սեղանների կարգավիճակը
  setInterval(renderAll, 30000);
}

init();
