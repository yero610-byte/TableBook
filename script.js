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

// localStorage-ի բանալիներ (key), որոնցով պահում ենք տվյալները
const STORAGE_KEY = "tablebook_reservations";
const THEME_KEY = "tablebook_theme";
const SEEDED_KEY = "tablebook_seeded";

// Սրճարանի աշխատանքային ժամերը
const OPEN_TIME = "09:00";
const CLOSE_TIME = "23:00";

// Սեղանների զանգված․ յուրաքանչյուր սեղան օբյեկտ է
// 4 երկտեղանոց, 4 չորստեղանոց և 2 վեցտեղանոց սեղան
const TABLES = [
  { id: 1, name: "Սեղան 1", seats: 2, zone: "Պատուհանի մոտ" },
  { id: 2, name: "Սեղան 2", seats: 2, zone: "Պատուհանի մոտ" },
  { id: 3, name: "Սեղան 3", seats: 2, zone: "Տեռաս" },
  { id: 4, name: "Սեղան 4", seats: 2, zone: "Տեռաս" },
  { id: 5, name: "Սեղան 5", seats: 4, zone: "Գլխավոր սրահ" },
  { id: 6, name: "Սեղան 6", seats: 4, zone: "Գլխավոր սրահ" },
  { id: 7, name: "Սեղան 7", seats: 4, zone: "Գլխավոր սրահ" },
  { id: 8, name: "Սեղան 8", seats: 4, zone: "Բուխարու մոտ" },
  { id: 9, name: "Սեղան 9", seats: 6, zone: "VIP անկյուն" },
  { id: 10, name: "Սեղան 10", seats: 6, zone: "VIP անկյուն" }
];

// Ամենամեծ սեղանի տեղերի քանակը (6)
const MAX_SEATS = Math.max(...TABLES.map(function (t) { return t.seats; }));

// Ամրագրման կարգավիճակների հայերեն անվանումները
const STATUS_LABELS = {
  reserved: "Ամրագրված",
  seated: "Զբաղված",
  completed: "Ավարտված",
  cancelled: "Չեղարկված"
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
const WEEKDAYS = ["Կիրակի", "Երկուշաբթի", "Երեքշաբթի", "Չորեքշաբթի", "Հինգշաբթի", "Ուրբաթ", "Շաբաթ"];

/* =========================================================
   2. ՓՈՓՈԽԱԿԱՆՆԵՐ (let) — ծրագրի ընթացիկ վիճակը
   ========================================================= */

let reservations = [];        // բոլոր ամրագրումների զանգվածը
let tableFilter = "all";      // սեղանների ֆիլտրը (all / free / reserved / occupied)
let formMode = "new";         // ձևաթղթի ռեժիմը՝ "new", "edit" կամ "walkin"
let editingId = null;         // խմբագրվող ամրագրման id-ն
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
  const parts = time.split(":");
  return Number(parts[0]) * 60 + Number(parts[1]);
}

// 870 րոպե → "14:30"
function minutesToTime(minutes) {
  minutes = Math.max(0, Math.min(minutes, 24 * 60 - 1));
  return pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);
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
  return TABLES.find(function (table) {
    return table.id === Number(tableId);
  });
}

// Գտնում է ամրագրումը ըստ id-ի
function getReservation(id) {
  return reservations.find(function (r) {
    return r.id === id;
  });
}

// Ամրագրման ավարտի ժամը րոպեներով
function getEndMinutes(reservation) {
  return timeToMinutes(reservation.time) + Number(reservation.duration);
}

// Ամրագրումը «ակտիվ» է, եթե դեռ սպասվում է կամ հյուրը նստած է
function isActive(reservation) {
  return reservation.status === "reserved" || reservation.status === "seated";
}

// Ստուգում է՝ արդյոք ամրագրման ժամն արդեն անցել է, իսկ հյուրը չի եկել
function isLate(reservation) {
  if (reservation.status !== "reserved") return false;
  const today = todayStr();
  if (reservation.date < today) return true;
  return reservation.date === today && getEndMinutes(reservation) <= nowMinutes();
}

// Ամրագրումները դասավորում է ըստ ամսաթվի և ժամի (աճման կարգով)
function sortByDateTime(a, b) {
  return (a.date + a.time).localeCompare(b.date + b.time);
}

/* =========================================================
   5. ՏՎՅԱԼՆԵՐԻ ՊԱՀՊԱՆՈՒՄ (localStorage)
   ========================================================= */

// Կարդում է ամրագրումները localStorage-ից
function loadReservations() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const data = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data : [];
  } catch (error) {
    // Եթե տվյալները վնասված են, սկսում ենք դատարկ ցուցակից
    console.warn("Չհաջողվեց կարդալ տվյալները", error);
    return [];
  }
}

// Պահպանում է ամրագրումները localStorage-ում (JSON տեքստի տեսքով)
function saveReservations() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(reservations));
}

// Առաջին բացման ժամանակ ավելացնում ենք օրինակային տվյալներ,
// որպեսզի ծրագիրը դատարկ չերևա
function createDemoData() {
  const today = todayStr();
  const tomorrow = addDays(today, 1);
  const yesterday = addDays(today, -1);
  const now = nowMinutes();
  const open = timeToMinutes(OPEN_TIME);
  const close = timeToMinutes(CLOSE_TIME);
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
  const upcoming = reservations
    .filter(function (r) {
      return r.tableId === tableId && r.status === "reserved" &&
        r.date === today && getEndMinutes(r) > now;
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
  const start = timeToMinutes(time);
  const end = start + Number(duration);
  const today = todayStr();

  return reservations.find(function (r) {
    // Անտեսում ենք հենց խմբագրվող ամրագրումը, այլ սեղանները և ոչ ակտիվները
    if (r.id === excludeId) return false;
    if (r.tableId !== Number(tableId)) return false;
    if (!isActive(r)) return false;
    if (r.date !== date) return false;

    const otherStart = timeToMinutes(r.time);
    let otherEnd = getEndMinutes(r);

    // Եթե հյուրը դեռ նստած է իր ժամից ավել, սեղանը զբաղված է մինչև հիմա (+15 րոպե)
    if (r.status === "seated" && r.date === today) {
      otherEnd = Math.max(otherEnd, nowMinutes() + 15);
    }

    // Երկու ժամանակահատված հատվում են, եթե մեկը սկսվում է մյուսի ավարտից առաջ
    return start < otherEnd && otherStart < end;
  });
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
// (դատարկ զանգված = սխալ չկա)
function validateReservation(data, original) {
  const errors = [];

  // Անուն
  if (data.name.length < 2) {
    errors.push("Մուտքագրեք հաճախորդի անունը (առնվազն 2 տառ)։");
  }

  // Հեռախոս․ ընդունում ենք +374XXXXXXXX կամ 0XXXXXXXX ձևաչափերը
  const phoneDigits = data.phone.replace(/[\s\-()]/g, "");
  const phoneRequired = formMode !== "walkin";
  if (phoneDigits === "" && phoneRequired) {
    errors.push("Մուտքագրեք հեռախոսահամարը։");
  } else if (phoneDigits !== "" && !/^(\+374|0)\d{8}$/.test(phoneDigits)) {
    errors.push("Հեռախոսահամարը սխալ է։ Օրինակ՝ +374 91 123456 կամ 091 123456։");
  }

  // Ամսաթիվ և ժամ
  if (!data.date) errors.push("Ընտրեք ամսաթիվը։");
  if (!data.time) errors.push("Ընտրեք ժամը։");

  if (data.date && data.time) {
    const start = timeToMinutes(data.time);
    const end = start + data.duration;

    // Աշխատանքային ժամերի ստուգում
    if (start < timeToMinutes(OPEN_TIME) || end > timeToMinutes(CLOSE_TIME)) {
      errors.push("Սրճարանն աշխատում է " + OPEN_TIME + "–" + CLOSE_TIME +
        "։ Ամրագրումը պետք է սկսվի և ավարտվի այդ ընթացքում։");
    }

    // Անցյալ ժամի համար ամրագրել չի կարելի
    // (ստուգում ենք միայն, եթե ամսաթիվը/ժամը նոր է կամ փոխվել է)
    const timeChanged = !original || original.date !== data.date || original.time !== data.time;
    const today = todayStr();
    const isPast = data.date < today || (data.date === today && start < nowMinutes() - 5);
    if (formMode !== "walkin" && timeChanged && isPast) {
      errors.push("Չի կարելի ամրագրել անցած ամսաթվի կամ ժամի համար։");
    }
  }

  // Հյուրերի քանակ
  if (!Number.isInteger(data.guests) || data.guests < 1) {
    errors.push("Հյուրերի քանակը պետք է լինի առնվազն 1։");
  } else if (data.guests > MAX_SEATS) {
    errors.push("Ամենամեծ սեղանը " + MAX_SEATS + " տեղանոց է։");
  }

  // Սեղան և տարողունակություն
  const table = getTable(data.tableId);
  if (!table) {
    errors.push("Ընտրեք սեղանը։");
  } else {
    if (data.guests > table.seats) {
      errors.push(table.name + "-ը նախատեսված է առավելագույնը " + table.seats +
        " հյուրի համար։ Ընտրեք ավելի մեծ սեղան։");
    }

    // Կրկնակի ամրագրման ստուգում
    if (data.date && data.time) {
      const conflict = findConflict(table.id, data.date, data.time, data.duration, editingId);
      if (conflict) {
        errors.push(table.name + "-ն այդ ժամին արդեն զբաղված է (" + conflict.time + "–" +
          minutesToTime(getEndMinutes(conflict)) + ", " + conflict.name + ")։");
      }
    }
  }

  return errors;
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
  $("dashboard-title").textContent = greeting + " 👋";
}

// Ստեղծում է կոճակները կոնկրետ ամրագրման համար՝ ըստ կարգավիճակի
function reservationActionsHtml(r) {
  let html = "";
  if (r.status === "reserved") {
    if (r.date === todayStr()) {
      html += '<button class="btn-sm success" data-action="arrive" data-id="' + r.id + '">Ժամանեց</button>';
    }
    html += '<button class="btn-sm" data-action="edit" data-id="' + r.id + '">Խմբագրել</button>';
    html += '<button class="btn-sm danger" data-action="cancel" data-id="' + r.id + '">Չեղարկել</button>';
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
  const counts = { free: 0, reserved: 0, occupied: 0 };
  TABLES.forEach(function (table) {
    const info = getTableStatus(table.id);
    counts[info.status]++;
  });

  // Այսօրվա (չչեղարկված) ամրագրումները
  const todays = reservations
    .filter(function (r) { return r.date === today && r.status !== "cancelled"; })
    .sort(sortByDateTime);

  $("stat-total").textContent = TABLES.length;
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
    list.innerHTML = '<li class="empty empty-li"><span class="empty-icon">☕</span>' +
      "<p>Այսօր ամրագրումներ դեռ չկան</p>" +
      '<button class="btn btn-primary" data-action="new">+ Ավելացնել ամրագրում</button></li>';
  } else {
    list.innerHTML = todays.map(function (r) {
      const table = getTable(r.tableId);
      return '<li class="res-item">' +
        '<div class="res-time">' + r.time + "<small>մինչև " + minutesToTime(getEndMinutes(r)) + "</small></div>" +
        '<div class="res-main"><strong>' + escapeHtml(r.name) + "</strong>" +
        "<span>" + table.name + " · " + r.guests + " հյուր" + (r.phone ? " · " + escapeHtml(r.phone) : "") + "</span>" +
        (r.notes ? '<span class="note">«' + escapeHtml(r.notes) + "»</span>" : "") + "</div>" +
        '<div class="res-side">' + statusBadgeHtml(r) +
        '<div class="actions">' + reservationActionsHtml(r) + "</div></div>" +
        "</li>";
    }).join("");
  }

  // Զբաղվածության գիծը (տոկոսներով)
  const bar = $("occupancy-bar");
  bar.querySelector(".seg-occupied").style.width = (counts.occupied / TABLES.length * 100) + "%";
  bar.querySelector(".seg-reserved").style.width = (counts.reserved / TABLES.length * 100) + "%";
  bar.querySelector(".seg-free").style.width = (counts.free / TABLES.length * 100) + "%";
  const busyPercent = Math.round((counts.occupied / TABLES.length) * 100);
  $("occupancy-text").textContent = "Սրահի զբաղվածությունը՝ " + busyPercent + "% · " +
    counts.free + " ազատ սեղան";

  // Փոքր քարտեզ՝ յուրաքանչյուր սեղան գունավոր քառակուսի է
  $("mini-map").innerHTML = TABLES.map(function (table) {
    const info = getTableStatus(table.id);
    return '<button class="mini-table ' + info.status + '" data-action="open-table" data-table="' + table.id +
      '" title="' + table.name + " — " + TABLE_STATUS_LABELS[info.status] + '">' +
      table.id + "<small>" + table.seats + " տեղ</small></button>";
  }).join("");
}

// Սեղանի պատկերը աթոռներով (HTML)
function tableVisualHtml(table) {
  const topCount = Math.ceil(table.seats / 2);     // վերևի աթոռներ
  const bottomCount = Math.floor(table.seats / 2); // ներքևի աթոռներ
  const chair = '<span class="chair"></span>';
  return '<div class="table-visual seats-' + table.seats + '" aria-hidden="true">' +
    '<div class="chairs top">' + chair.repeat(topCount) + "</div>" +
    '<div class="table-top">' + table.id + "</div>" +
    '<div class="chairs bottom">' + chair.repeat(bottomCount) + "</div>" +
    "</div>";
}

// ---------- Սեղանների ցանց ----------
function renderTables() {
  const grid = $("tables-grid");
  let html = "";

  TABLES.forEach(function (table) {
    const info = getTableStatus(table.id);

    // Ֆիլտրում․ եթե ընտրված է կոնկրետ կարգավիճակ, մնացածը բաց ենք թողնում
    if (tableFilter !== "all" && info.status !== tableFilter) return;

    // Լրացուցիչ տեղեկություն քարտի ներքևում
    let note = "Պատրաստ է հյուրերի համար";
    if (info.status === "occupied") {
      note = escapeHtml(info.reservation.name) + " · մինչև " + minutesToTime(getEndMinutes(info.reservation));
    } else if (info.status === "reserved") {
      note = "Ամրագրում՝ " + info.reservation.time + " · " + escapeHtml(info.reservation.name);
    }

    html += '<button class="table-card ' + info.status + '" data-action="open-table" data-table="' + table.id + '">' +
      tableVisualHtml(table) +
      '<div class="table-info">' +
      '<div class="row"><strong>' + table.name + "</strong>" +
      '<span class="badge badge-' + info.status + '">' + TABLE_STATUS_LABELS[info.status] + "</span></div>" +
      "<small>" + table.seats + " տեղ · " + table.zone + "</small>" +
      '<small class="table-note">' + note + "</small>" +
      "</div></button>";
  });

  grid.innerHTML = html || '<div class="empty panel" style="grid-column:1/-1"><span class="empty-icon">🪑</span><p>Այս կարգավիճակով սեղաններ չկան</p></div>';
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
      const table = getTable(r.tableId);
      const text = [r.name, r.phone, r.phone.replace(/\s/g, ""), r.notes, table ? table.name : ""]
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
    const table = getTable(r.tableId);
    const actions = reservationActionsHtml(r) || '<span class="muted">—</span>';
    return "<tr>" +
      '<td data-label="Ամսաթիվ">' + formatDateShort(r.date) + "</td>" +
      '<td data-label="Ժամ">' + r.time + "–" + minutesToTime(getEndMinutes(r)) + "</td>" +
      '<td data-label="Հաճախորդ"><div><strong>' + escapeHtml(r.name) + "</strong>" +
      (r.notes ? '<span class="sub">' + escapeHtml(r.notes) + "</span>" : "") + "</div></td>" +
      '<td data-label="Հեռախոս">' + (r.phone ? escapeHtml(r.phone) : "—") + "</td>" +
      '<td data-label="Հյուրեր">' + r.guests + "</td>" +
      '<td data-label="Սեղան">' + table.name + "</td>" +
      '<td data-label="Կարգավիճակ">' + statusBadgeHtml(r) + "</td>" +
      '<td data-label="Գործողություններ"><div class="actions">' + actions + "</div></td>" +
      "</tr>";
  }).join("");

  $("history-empty").hidden = list.length > 0;
}

// ---------- Սեղանի մանրամասների պատուհան ----------
function renderTableModal(tableId) {
  const table = getTable(tableId);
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
    "<div><p><strong>" + table.seats + " տեղանոց</strong> · " + table.zone + "</p>" +
    '<p style="margin-top:.4rem"><span class="badge badge-' + info.status + '">' +
    TABLE_STATUS_LABELS[info.status] + "</span></p></div></div>";

  // Եթե սեղանը զբաղված է՝ ցույց ենք տալիս ընթացիկ հյուրին
  if (info.status === "occupied") {
    const r = info.reservation;
    html += '<div class="current-box" style="--status-soft: var(--red-soft)">' +
      "<p><strong>" + escapeHtml(r.name) + "</strong> · " + r.guests + " հյուր</p>" +
      "<p>" + r.time + "–" + minutesToTime(getEndMinutes(r)) + (r.phone ? " · " + escapeHtml(r.phone) : "") + "</p>" +
      (r.notes ? "<p><em>«" + escapeHtml(r.notes) + "»</em></p>" : "") + "</div>";
  }

  // Մոտակա ամրագրումների ցուցակ
  html += '<p class="section-title">Մոտակա ամրագրումներ</p>';
  if (upcoming.length === 0) {
    html += '<p class="muted small">Մոտակա ամրագրումներ չկան</p>';
  } else {
    html += '<ul class="detail-list">' + upcoming.map(function (r) {
      return "<li><strong>" + formatDateShort(r.date) + ", " + r.time + "–" + minutesToTime(getEndMinutes(r)) +
        "</strong>" + escapeHtml(r.name) + " · " + r.guests + " հյուր" +
        '<div class="actions" style="justify-content:flex-start;margin-top:.4rem">' + reservationActionsHtml(r) + "</div></li>";
    }).join("") + "</ul>";
  }

  // Գործողությունների կոճակներ՝ ըստ սեղանի կարգավիճակի
  html += '<div class="detail-actions">';
  if (info.status === "occupied") {
    html += '<button class="btn btn-danger" data-action="release" data-id="' + info.reservation.id + '">Ազատել սեղանը</button>';
  } else {
    html += '<button class="btn btn-brown" data-action="walkin" data-table="' + table.id + '">Նստեցնել հիմա</button>';
  }
  html += '<button class="btn btn-primary" data-action="new" data-table="' + table.id + '">Ամրագրել</button>';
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
function suggestDateTime() {
  const open = timeToMinutes(OPEN_TIME);
  const close = timeToMinutes(CLOSE_TIME);
  let minutes = Math.ceil((nowMinutes() + 15) / 15) * 15;
  let date = todayStr();

  if (minutes < open) minutes = open;
  if (minutes + 90 > close) {      // այսօր արդեն ուշ է՝ առաջարկում ենք վաղը
    date = addDays(date, 1);
    minutes = open + 3 * 60;       // 12:00
  }
  return { date: date, time: minutesToTime(minutes) };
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
    const suggestion = suggestDateTime();
    $("reservation-title").textContent = "Նոր ամրագրում";
    $("form-submit").textContent = "Ամրագրել";
    fDate.value = suggestion.date;
    fTime.value = suggestion.time;
    fGuests.value = 2;
    if (selectedTable) {
      fGuests.value = Math.min(2, getTable(selectedTable).seats);
    }
  }

  updateTableOptions(selectedTable);
  closeModal("table-modal");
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

  let html = '<option value="">— Ընտրեք սեղանը —</option>';
  TABLES.forEach(function (table) {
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
      table.name + " · " + table.seats + " տեղ · " + table.zone + (disabled ? " — " + reason : "") + "</option>";
  });
  fTable.innerHTML = html;

  // Հուշում սեղանի դաշտի տակ
  const hint = $("table-hint");
  hint.classList.remove("warn");
  if (wanted && !selectedIsValid && wantedReason) {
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

  if (r.date !== todayStr()) {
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
  r.status = "cancelled";
  r.cancelledAt = new Date().toISOString();
  saveReservations();
  renderAll();
  showToast("Ամրագրումը չեղարկվեց", "warning");
}

// Բոլոր data-action կոճակների մշակումը մեկ տեղում
function handleAction(action, id, tableId) {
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
    case "open-table":
      openTableModal(tableId);
      break;
  }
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

// Բաժինների միջև անցում (Վահանակ / Սեղաններ / Պատմություն)
function switchView(viewName) {
  document.querySelectorAll(".view").forEach(function (section) {
    section.classList.toggle("active", section.id === "view-" + viewName);
  });
  document.querySelectorAll(".nav-btn").forEach(function (button) {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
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
    handleAction(actionButton.dataset.action, actionButton.dataset.id, actionButton.dataset.table);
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
  }
});

// Ձևաթղթի ուղարկում
form.addEventListener("submit", handleFormSubmit);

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

// Ռեժիմի փոխարկիչ
$("theme-toggle").addEventListener("click", function () {
  const current = document.documentElement.getAttribute("data-theme");
  applyTheme(current === "dark" ? "light" : "dark");
});

// Եթե տվյալները փոխվել են այլ ներդիրում (tab), թարմացնում ենք այստեղ էլ
window.addEventListener("storage", function (event) {
  if (event.key === STORAGE_KEY) {
    reservations = loadReservations();
    renderAll();
  }
});

/* =========================================================
   13. ԾՐԱԳՐԻ ՄԵԿՆԱՐԿ
   ========================================================= */

function init() {
  initTheme();

  // Կարդում ենք պահպանված տվյալները
  reservations = loadReservations();

  // Առաջին բացման ժամանակ ավելացնում ենք օրինակային տվյալներ
  if (!localStorage.getItem(SEEDED_KEY) && reservations.length === 0) {
    reservations = createDemoData();
    saveReservations();
  }
  localStorage.setItem(SEEDED_KEY, "1");

  renderAll();

  // Ամեն 30 վայրկյանը մեկ թարմացնում ենք ժամը և սեղանների կարգավիճակը
  setInterval(renderAll, 30000);
}

init();
