/* =========================================================
   TableBook — հիմնական տրամաբանություն (core)
   ---------------------------------------------------------
   Այս ֆայլը չի աշխատում էջի (DOM) հետ․ այստեղ են
   կարգավորումները (սրահներ, սեղաններ, աշխատանքային ժամեր),
   localStorage-ի անվտանգ միգրացիան և ամրագրումների ստուգումը։
   Այդ պատճառով այն հեշտ է ստուգել թեստերով (tests/)։
   ========================================================= */

(function (root) {
  "use strict";

  /* ---------- Հաստատուններ ---------- */

  const RESERVATIONS_KEY = "tablebook_reservations";
  const SETTINGS_KEY = "tablebook_settings";
  const SETTINGS_VERSION = 1;

  const DEFAULT_OPEN = "09:00";
  const DEFAULT_CLOSE = "23:00";
  const MIN_SEATS = 1;
  const MAX_TABLE_SEATS = 20;
  const NAME_MAX = 40;
  const DAY = 24 * 60; // րոպե մեկ օրում

  const WEEKDAYS = ["Կիրակի", "Երկուշաբթի", "Երեքշաբթի", "Չորեքշաբթի", "Հինգշաբթի", "Ուրբաթ", "Շաբաթ"];

  // Հին տարբերակում կոդում գրված սեղանները։ Միգրացիայի ժամանակ
  // դրանք դառնում են պահպանված կարգավորումներ՝ նույն id-ներով։
  const LEGACY_TABLES = [
    { id: 1, seats: 2, zone: "Պատուհանի մոտ" },
    { id: 2, seats: 2, zone: "Պատուհանի մոտ" },
    { id: 3, seats: 2, zone: "Տեռաս" },
    { id: 4, seats: 2, zone: "Տեռաս" },
    { id: 5, seats: 4, zone: "Գլխավոր սրահ" },
    { id: 6, seats: 4, zone: "Գլխավոր սրահ" },
    { id: 7, seats: 4, zone: "Գլխավոր սրահ" },
    { id: 8, seats: 4, zone: "Բուխարու մոտ" },
    { id: 9, seats: 6, zone: "VIP անկյուն" },
    { id: 10, seats: 6, zone: "VIP անկյուն" }
  ];

  /* ---------- Ժամի օգնականներ ---------- */

  function pad(n) { return String(n).padStart(2, "0"); }

  function isTimeStr(value) {
    return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  }

  function timeToMinutes(time) {
    const parts = String(time).split(":");
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  // Կեսգիշերից հետո ժամը շարունակվում է հաջորդ օրում․ 1500 → "01:00"
  function minutesToTime(minutes) {
    minutes = ((Math.round(minutes) % DAY) + DAY) % DAY;
    return pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);
  }

  // Օրվա համարը (1970-01-01-ից)՝ ամսաթվերը համեմատելու և կեսգիշերն անցնելու համար
  function dayNumber(dateStr) {
    const p = String(dateStr).split("-");
    return Math.round(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / 86400000);
  }

  // «Բացարձակ» րոպեներ․ ամսաթիվ + ժամ մեկ թվով (կեսգիշերից հետո էլ ճիշտ է համեմատվում)
  function absMinutes(dateStr, time) {
    return dayNumber(dateStr) * DAY + (typeof time === "number" ? time : timeToMinutes(time));
  }

  function addDays(dateStr, days) {
    const d = new Date((dayNumber(dateStr) + days) * 86400000);
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
  }

  function weekdayOf(dateStr) {
    return new Date(dateStr + "T00:00:00").getDay();
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /* ---------- Ամրագրումների օգնականներ ---------- */

  function isActive(r) {
    return r.status === "reserved" || r.status === "seated";
  }

  function getEndMinutes(r) {
    return timeToMinutes(r.time) + Number(r.duration);
  }

  function startAbs(r) { return absMinutes(r.date, r.time); }
  function endAbs(r) { return startAbs(r) + Number(r.duration); }
  function nowAbs(ctx) { return absMinutes(ctx.today, ctx.nowMin); }

  // Ավարտի ժամը տեքստով․ եթե անցնում է կեսգիշերը՝ «(+1)» նշումով
  function endTimeLabel(r) {
    const end = getEndMinutes(r);
    return minutesToTime(end) + (end >= DAY ? " (+1)" : "");
  }

  // Ամրագրման ժամն ավարտվել է, իսկ հյուրը չի եկել
  function isLate(r, ctx) {
    return r.status === "reserved" && endAbs(r) <= nowAbs(ctx);
  }

  // «Չեկավ» կարելի է նշել, երբ ամրագրման սկիզբն արդեն անցել է
  function canMarkNoShow(r, ctx) {
    return r.status === "reserved" && startAbs(r) <= nowAbs(ctx);
  }

  // Նշում է «Չեկավ»․ ամրագրումը մնում է պատմության մեջ, իսկ սեղանը ազատվում է
  function markNoShow(r, ctx, stamp) {
    if (!canMarkNoShow(r, ctx)) return false;
    r.status = "noshow";
    r.noShowAt = stamp || new Date().toISOString();
    return true;
  }

  // «Ժամանեց» կարելի է նշել այսօրվա ամրագրման համար, ինչպես նաև երեկվա
  // գիշերային ամրագրման համար, որը դեռ չի ավարտվել
  function canArrive(r, ctx) {
    if (r.status !== "reserved") return false;
    if (r.date === ctx.today) return true;
    return r.date === addDays(ctx.today, -1) && endAbs(r) > nowAbs(ctx);
  }

  /* ---------- Կարգավորումներ (settings) ---------- */

  function defaultHours() {
    const days = [];
    for (let i = 0; i < 7; i++) days.push({ closed: false, open: DEFAULT_OPEN, close: DEFAULT_CLOSE });
    return days;
  }

  // Լռելյայն կարգավորումներ՝ հին TABLES զանգվածից (նույն id-ներ, անուններ, սրահներ)
  function defaultSettings() {
    const zones = [];
    const zoneIdByName = {};
    LEGACY_TABLES.forEach(function (t) {
      if (!zoneIdByName[t.zone]) {
        zoneIdByName[t.zone] = "z" + (zones.length + 1);
        zones.push({ id: zoneIdByName[t.zone], name: t.zone });
      }
    });
    return {
      version: SETTINGS_VERSION,
      zones: zones,
      tables: LEGACY_TABLES.map(function (t) {
        return { id: t.id, name: "Սեղան " + t.id, seats: t.seats, zoneId: zoneIdByName[t.zone], active: true, deleted: false };
      }),
      hours: defaultHours(),
      nextTableId: LEGACY_TABLES.length + 1,
      nextZoneId: zones.length + 1
    };
  }

  function cleanName(value, maxLen) {
    return typeof value === "string" ? value.trim().slice(0, maxLen || NAME_MAX) : "";
  }

  // Ստուգում և ուղղում է կարդացած կարգավորումները։ Երբեք չի ջնջում
  // սեղան, որին հղում է անում որևէ ամրագրում․ եթե այդպիսի սեղան չկա,
  // ստեղծում է անջատված «վերականգնված» սեղան նույն id-ով։
  function normalizeSettings(raw, reservations) {
    const base = defaultSettings();
    const src = raw && typeof raw === "object" ? raw : {};
    const out = { version: SETTINGS_VERSION, zones: [], tables: [], hours: [], nextTableId: 1, nextZoneId: 1 };

    // Սրահներ
    const zoneIds = {};
    (Array.isArray(src.zones) ? src.zones : base.zones).forEach(function (z) {
      if (!z || typeof z !== "object") return;
      const id = typeof z.id === "string" && z.id ? z.id : null;
      const name = cleanName(z.name);
      if (!id || !name || zoneIds[id]) return;
      zoneIds[id] = true;
      out.zones.push({ id: id, name: name });
    });

    // Սեղաններ
    const tableIds = {};
    (Array.isArray(src.tables) ? src.tables : base.tables).forEach(function (t) {
      if (!t || typeof t !== "object") return;
      const id = Number(t.id);
      if (!Number.isInteger(id) || id < 1 || tableIds[id]) return;
      tableIds[id] = true;
      let seats = Math.round(Number(t.seats));
      if (!Number.isFinite(seats)) seats = 2;
      seats = Math.max(MIN_SEATS, Math.min(MAX_TABLE_SEATS, seats));
      out.tables.push({
        id: id,
        name: cleanName(t.name) || "Սեղան " + id,
        seats: seats,
        zoneId: zoneIds[t.zoneId] ? t.zoneId : null,
        active: t.active !== false && t.deleted !== true,
        deleted: t.deleted === true
      });
    });

    // Աշխատանքային ժամեր (7 օր, 0 = կիրակի)
    const srcHours = Array.isArray(src.hours) && src.hours.length === 7 ? src.hours : base.hours;
    srcHours.forEach(function (d) {
      const day = d && typeof d === "object" ? d : {};
      const ok = isTimeStr(day.open) && isTimeStr(day.close) && day.open !== day.close;
      out.hours.push({
        closed: day.closed === true,
        open: ok ? day.open : DEFAULT_OPEN,
        close: ok ? day.close : DEFAULT_CLOSE
      });
    });

    // Ամրագրումների սեղանները պետք է գոյություն ունենան (id-ները պահպանվում են)
    (reservations || []).forEach(function (r) {
      const id = Number(r && r.tableId);
      if (!Number.isInteger(id) || id < 1 || tableIds[id]) return;
      tableIds[id] = true;
      const guests = Number(r.guests) || 2;
      out.tables.push({ id: id, name: "Սեղան " + id, seats: Math.max(MIN_SEATS, Math.min(MAX_TABLE_SEATS, guests)),
        zoneId: null, active: false, deleted: false, restored: true });
    });
    // Վերականգնված սեղանը պետք է տեղավորի իր բոլոր ամրագրումների հյուրերին
    out.tables.forEach(function (t) {
      if (!t.restored) return;
      (reservations || []).forEach(function (r) {
        if (Number(r.tableId) === t.id) t.seats = Math.max(t.seats, Math.min(MAX_TABLE_SEATS, Number(r.guests) || 0));
      });
    });

    // Հաջորդ id-ները․ երբեք չենք օգտագործում արդեն եղած (կամ ջնջված) id
    const maxTableId = out.tables.reduce(function (m, t) { return Math.max(m, t.id); }, 0);
    out.nextTableId = Math.max(Number(src.nextTableId) || 1, maxTableId + 1);
    const maxZoneNum = out.zones.reduce(function (m, z) {
      const n = Number(String(z.id).replace(/^z/, ""));
      return Number.isInteger(n) ? Math.max(m, n) : m;
    }, 0);
    out.nextZoneId = Math.max(Number(src.nextZoneId) || 1, maxZoneNum + 1);

    return out;
  }

  /* ---------- Պահպանում և միգրացիա ---------- */

  function backupKey(key) {
    return key + "_backup_" + new Date().toISOString().replace(/[:.]/g, "-");
  }

  // Անվտանգ կարդում է ամբողջ վիճակը։ Վնասված տվյալները չեն կորչում․
  // դրանք պատճենվում են «..._backup_<ժամ>» բանալիով։
  function loadState(storage) {
    const warnings = [];
    let reservations = [];
    let migrated = false;

    const rawRes = storage.getItem(RESERVATIONS_KEY);
    if (rawRes) {
      let parsed = null;
      try { parsed = JSON.parse(rawRes); } catch (e) { parsed = null; }
      if (Array.isArray(parsed)) {
        reservations = parsed.filter(function (r) { return r && typeof r === "object"; });
        reservations.forEach(function (r) {
          r.tableId = Number(r.tableId);
          r.guests = Number(r.guests);
          r.duration = Number(r.duration);
          if (typeof r.phone !== "string") r.phone = r.phone == null ? "" : String(r.phone);
          if (typeof r.notes !== "string") r.notes = r.notes == null ? "" : String(r.notes);
        });
      } else {
        storage.setItem(backupKey(RESERVATIONS_KEY), rawRes);
        warnings.push("reservations-corrupt");
      }
    }

    let settings;
    const rawSet = storage.getItem(SETTINGS_KEY);
    if (!rawSet) {
      settings = normalizeSettings(defaultSettings(), reservations);
      migrated = true;
    } else {
      let parsed = null;
      try { parsed = JSON.parse(rawSet); } catch (e) { parsed = null; }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        settings = normalizeSettings(parsed, reservations);
      } else {
        storage.setItem(backupKey(SETTINGS_KEY), rawSet);
        warnings.push("settings-corrupt");
        settings = normalizeSettings(defaultSettings(), reservations);
        migrated = true;
      }
    }

    return { settings: settings, reservations: reservations, migrated: migrated, warnings: warnings };
  }

  function saveSettings(storage, settings) {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function saveReservations(storage, reservations) {
    storage.setItem(RESERVATIONS_KEY, JSON.stringify(reservations));
  }

  /* ---------- Սեղաններ և սրահներ ---------- */

  function getTable(settings, tableId) {
    const id = Number(tableId);
    return settings.tables.find(function (t) { return t.id === id; });
  }

  function getZone(settings, zoneId) {
    return settings.zones.find(function (z) { return z.id === zoneId; });
  }

  function zoneName(settings, zoneId) {
    const zone = getZone(settings, zoneId);
    return zone ? zone.name : "Առանց սրահի";
  }

  // Սեղաններ, որոնք երևում են կարգավորումներում (ջնջվածներից բացի)
  function visibleTables(settings) {
    return settings.tables.filter(function (t) { return !t.deleted; });
  }

  // Սեղաններ, որոնք կարելի է ամրագրել
  function bookableTables(settings) {
    return settings.tables.filter(function (t) { return t.active && !t.deleted; });
  }

  function maxSeats(settings) {
    return bookableTables(settings).reduce(function (m, t) { return Math.max(m, t.seats); }, 0);
  }

  function activeReservationsForTable(reservations, tableId) {
    const id = Number(tableId);
    return reservations.filter(function (r) { return r.tableId === id && isActive(r); });
  }

  function describeReservations(list) {
    return list.slice(0, 3).map(function (r) {
      return r.date + " " + r.time + " (" + r.name + ")";
    }).join(", ") + (list.length > 3 ? " և ևս " + (list.length - 3) : "");
  }

  // Ստուգում է սեղանի ձևաթղթի տվյալները։ existingId = null նոր սեղանի համար։
  function validateTableInput(settings, reservations, input, existingId) {
    const errors = [];
    const name = cleanName(input.name, 200);
    const seats = Number(input.seats);
    const existing = existingId != null ? getTable(settings, existingId) : null;

    if (existingId != null && (!existing || existing.deleted)) {
      return ["Սեղանը չի գտնվել։"];
    }

    if (!name) errors.push("Մուտքագրեք սեղանի անունը։");
    else if (name.length > NAME_MAX) errors.push("Սեղանի անունը պետք է լինի առավելագույնը " + NAME_MAX + " նիշ։");
    else {
      const duplicate = visibleTables(settings).find(function (t) {
        return t.id !== Number(existingId) && t.name.toLowerCase() === name.toLowerCase();
      });
      if (duplicate) errors.push("«" + name + "» անունով սեղան արդեն կա։");
    }

    if (!Number.isInteger(seats) || seats < MIN_SEATS || seats > MAX_TABLE_SEATS) {
      errors.push("Տեղերի քանակը պետք է լինի " + MIN_SEATS + "-ից " + MAX_TABLE_SEATS + " ամբողջ թիվ։");
    }

    if (settings.zones.length > 0 && !getZone(settings, input.zoneId)) {
      errors.push("Ընտրեք սրահը։");
    }

    if (existing) {
      const actives = activeReservationsForTable(reservations, existing.id);
      if (input.active === false && existing.active && actives.length > 0) {
        errors.push(existing.name + "-ը չի կարելի անջատել․ ունի " + actives.length + " ակտիվ ամրագրում (" +
          describeReservations(actives) + ")։ Նախ չեղարկեք, տեղափոխեք կամ նշեք «Չեկավ»։");
      }
      if (Number.isInteger(seats)) {
        const tooBig = actives.filter(function (r) { return r.guests > seats; });
        if (tooBig.length > 0) {
          errors.push("Տեղերի քանակը չի կարելի նվազեցնել մինչև " + seats + "․ կա " + tooBig.length +
            " ակտիվ ամրագրում ավելի շատ հյուրերով (" + describeReservations(tooBig) + ")։");
        }
      }
    }
    return errors;
  }

  // Վերադարձնում է նոր կարգավորումներ (բնօրինակը չի փոխվում)
  function saveTable(settings, reservations, input, existingId) {
    const errors = validateTableInput(settings, reservations, input, existingId);
    if (errors.length) return { ok: false, errors: errors, settings: settings };
    const next = clone(settings);
    const fields = {
      name: cleanName(input.name),
      seats: Number(input.seats),
      zoneId: getZone(next, input.zoneId) ? input.zoneId : null,
      active: input.active !== false
    };
    let id;
    if (existingId != null) {
      const table = getTable(next, existingId);
      Object.assign(table, fields);
      delete table.restored;
      id = table.id;
    } else {
      id = next.nextTableId;
      next.nextTableId = id + 1;
      next.tables.push({ id: id, name: fields.name, seats: fields.seats, zoneId: fields.zoneId,
        active: fields.active, deleted: false });
    }
    return { ok: true, errors: [], settings: next, id: id };
  }

  // Ջնջում է սեղանը։ Ակտիվ ամրագրումներով սեղանը ջնջել չի կարելի։
  // Եթե պատմության մեջ կան ամրագրումներ, սեղանը նշվում է ջնջված
  // (id-ն և անունը մնում են պատմության համար)։
  function deleteTable(settings, reservations, tableId) {
    const table = getTable(settings, tableId);
    if (!table || table.deleted) return { ok: false, errors: ["Սեղանը չի գտնվել։"], settings: settings };
    const actives = activeReservationsForTable(reservations, table.id);
    if (actives.length > 0) {
      return { ok: false, settings: settings, errors: [table.name + "-ը չի կարելի ջնջել․ ունի " + actives.length +
        " ակտիվ ամրագրում (" + describeReservations(actives) + ")։ Նախ չեղարկեք, տեղափոխեք կամ նշեք «Չեկավ»։"] };
    }
    const next = clone(settings);
    const hasHistory = reservations.some(function (r) { return r.tableId === table.id; });
    if (hasHistory) {
      const t = getTable(next, table.id);
      t.deleted = true;
      t.active = false;
    } else {
      next.tables = next.tables.filter(function (t) { return t.id !== table.id; });
    }
    return { ok: true, errors: [], settings: next, softDeleted: hasHistory };
  }

  function validateZoneName(settings, name, existingId) {
    const clean = cleanName(name, 200);
    if (!clean) return ["Մուտքագրեք սրահի անունը։"];
    if (clean.length > NAME_MAX) return ["Սրահի անունը պետք է լինի առավելագույնը " + NAME_MAX + " նիշ։"];
    const duplicate = settings.zones.find(function (z) {
      return z.id !== existingId && z.name.toLowerCase() === clean.toLowerCase();
    });
    return duplicate ? ["«" + clean + "» անունով սրահ արդեն կա։"] : [];
  }

  function saveZone(settings, name, existingId) {
    const errors = validateZoneName(settings, name, existingId);
    if (existingId != null && !getZone(settings, existingId)) errors.push("Սրահը չի գտնվել։");
    if (errors.length) return { ok: false, errors: errors, settings: settings };
    const next = clone(settings);
    let id = existingId;
    if (existingId != null) {
      getZone(next, existingId).name = cleanName(name);
    } else {
      id = "z" + next.nextZoneId;
      while (getZone(next, id)) { next.nextZoneId++; id = "z" + next.nextZoneId; }
      next.nextZoneId++;
      next.zones.push({ id: id, name: cleanName(name) });
    }
    return { ok: true, errors: [], settings: next, id: id };
  }

  function deleteZone(settings, zoneId) {
    const zone = getZone(settings, zoneId);
    if (!zone) return { ok: false, errors: ["Սրահը չի գտնվել։"], settings: settings };
    const used = visibleTables(settings).filter(function (t) { return t.zoneId === zoneId; });
    if (used.length > 0) {
      return { ok: false, settings: settings, errors: ["«" + zone.name + "» սրահը չի կարելի ջնջել․ այնտեղ կա " +
        used.length + " սեղան։ Նախ տեղափոխեք կամ ջնջեք դրանք։"] };
    }
    const next = clone(settings);
    next.zones = next.zones.filter(function (z) { return z.id !== zoneId; });
    next.tables.forEach(function (t) { if (t.zoneId === zoneId) t.zoneId = null; });
    return { ok: true, errors: [], settings: next };
  }

  /* ---------- Աշխատանքային ժամեր ---------- */

  function getDayHours(settings, dateStr) {
    return settings.hours[weekdayOf(dateStr)];
  }

  // Փակման ժամը կեսգիշերից հետո է (օր․ 18:00–02:00)
  function isOvernight(day) {
    return timeToMinutes(day.close) <= timeToMinutes(day.open);
  }

  // Փակման ժամը րոպեներով՝ բացման օրվա սկզբից (02:00 գիշերային → 1560)
  function closeMinutes(day) {
    const close = timeToMinutes(day.close);
    return isOvernight(day) ? close + DAY : close;
  }

  function hoursLabel(day) {
    return day.open + "–" + day.close + (isOvernight(day) ? " (հաջորդ օրը)" : "");
  }

  function validateHours(days) {
    const errors = [];
    if (!Array.isArray(days) || days.length !== 7) return ["Աշխատանքային ժամերը սխալ են։"];
    days.forEach(function (d, i) {
      if (d.closed) return;
      if (!isTimeStr(d.open) || !isTimeStr(d.close)) {
        errors.push(WEEKDAYS[i] + "․ նշեք բացման և փակման ժամերը։");
      } else if (d.open === d.close) {
        errors.push(WEEKDAYS[i] + "․ բացման և փակման ժամերը չեն կարող նույնը լինել։");
      } else if (isOvernight(d)) {
        // Գիշերային ժամերը չպետք է հատվեն հաջորդ օրվա բացման հետ
        const next = days[(i + 1) % 7];
        if (!next.closed && isTimeStr(next.open) && timeToMinutes(d.close) > timeToMinutes(next.open)) {
          errors.push(WEEKDAYS[i] + "․ փակումը (" + d.close + ", հաջորդ օրը) պետք է լինի մինչև " +
            WEEKDAYS[(i + 1) % 7] + " օրվա բացումը (" + next.open + ")։");
        }
      }
    });
    if (days.every(function (d) { return d.closed; })) errors.push("Առնվազն մեկ օր սրճարանը պետք է բաց լինի։");
    return errors;
  }

  function saveHours(settings, days) {
    const errors = validateHours(days);
    if (errors.length) return { ok: false, errors: errors, settings: settings };
    const next = clone(settings);
    next.hours = days.map(function (d) {
      return { closed: d.closed === true, open: isTimeStr(d.open) ? d.open : DEFAULT_OPEN, close: isTimeStr(d.close) ? d.close : DEFAULT_CLOSE };
    });
    return { ok: true, errors: [], settings: next };
  }

  // Վերադարձնում է սխալի տեքստ, եթե ամրագրումը դուրս է աշխատանքային ժամերից։
  // Ամրագրումը կարող է լինել (1) այդ օրվա ժամերում, այդ թվում՝ կեսգիշերից հետո,
  // կամ (2) նախորդ օրվա գիշերային ժամերի շարունակության մեջ (օր․ շաբաթ 00:30,
  // եթե ուրբաթ օրը բաց է մինչև 02:00)։
  function checkHours(settings, date, time, duration) {
    const day = getDayHours(settings, date);
    const prev = settings.hours[(weekdayOf(date) + 6) % 7];
    const name = WEEKDAYS[weekdayOf(date)];
    const start = timeToMinutes(time);
    const end = start + Number(duration);
    const prevSpill = !prev.closed && isOvernight(prev);

    if (!day.closed && start >= timeToMinutes(day.open) && end <= closeMinutes(day)) return null;
    if (prevSpill && end <= timeToMinutes(prev.close)) return null;

    const windows = [];
    if (prevSpill) windows.push("00:00–" + prev.close);
    if (!day.closed) windows.push(hoursLabel(day));
    if (windows.length === 0) return name + " օրը սրճարանը փակ է։ Ընտրեք այլ օր։";
    return name + " օրը սրճարանն աշխատում է " + windows.join(" և ") +
      "։ Ամրագրումը պետք է սկսվի և ավարտվի այդ ընթացքում։";
  }

  // Ակտիվ ամրագրումներ (այսօրվանից սկսած), որոնք դուրս են մնում նոր ժամերից
  function reservationsOutsideHours(settings, reservations, today) {
    return reservations.filter(function (r) {
      return isActive(r) && r.date >= today && checkHours(settings, r.date, r.time, r.duration) !== null;
    });
  }

  /* ---------- Կրկնակի ամրագրում և ստուգում ---------- */

  // ctx = { today, nowMin } — ընթացիկ ամսաթիվը և ժամը (րոպեներով)։
  // Համեմատում ենք բացարձակ րոպեներով, ուստի կեսգիշերն անցնող ամրագրումները
  // (օր․ ուրբաթ 23:30–01:00) բախվում են հաջորդ օրվա վաղ ամրագրումների հետ։
  function findConflict(reservations, tableId, date, time, duration, excludeId, ctx) {
    const start = absMinutes(date, time);
    const end = start + Number(duration);
    const id = Number(tableId);
    const now = ctx ? nowAbs(ctx) : null;
    return reservations.find(function (r) {
      if (r.id === excludeId) return false;
      if (r.tableId !== id) return false;
      if (!isActive(r)) return false;
      const otherStart = startAbs(r);
      let otherEnd = endAbs(r);
      // Նստած հյուրը, որ մնացել է իր ժամից ավել, զբաղեցնում է սեղանը մինչև հիմա (+15 րոպե)
      if (r.status === "seated" && now !== null && otherStart <= now) {
        otherEnd = Math.max(otherEnd, now + 15);
      }
      return start < otherEnd && otherStart < end;
    });
  }

  // data — ձևաթղթի տվյալներ
  // ctx = { settings, reservations, mode, original, editingId, today, nowMin }
  function validateReservation(data, ctx) {
    const errors = [];
    const settings = ctx.settings;
    const original = ctx.original || null;
    const mode = ctx.mode || "new";

    if (data.name.length < 2) errors.push("Մուտքագրեք հաճախորդի անունը (առնվազն 2 տառ)։");

    const phoneDigits = data.phone.replace(/[\s\-()]/g, "");
    if (phoneDigits === "" && mode !== "walkin") {
      errors.push("Մուտքագրեք հեռախոսահամարը։");
    } else if (phoneDigits !== "" && !/^(\+374|0)\d{8}$/.test(phoneDigits)) {
      errors.push("Հեռախոսահամարը սխալ է։ Օրինակ՝ +374 91 123456 կամ 091 123456։");
    }

    if (!data.date) errors.push("Ընտրեք ամսաթիվը։");
    if (!data.time) errors.push("Ընտրեք ժամը։");

    if (data.date && data.time) {
      const start = timeToMinutes(data.time);
      const timeChanged = !original || original.date !== data.date || original.time !== data.time;
      const slotChanged = timeChanged || Number(original.duration) !== Number(data.duration);

      // Ժամերը ստուգում ենք նոր ամրագրման կամ ժամի փոփոխության դեպքում,
      // որպեսզի ժամերի փոփոխությունից հետո հին ամրագրման նշումը հնարավոր լինի խմբագրել
      if (slotChanged) {
        const hoursError = checkHours(settings, data.date, data.time, data.duration);
        if (hoursError) errors.push(hoursError);
      }

      const isPast = data.date < ctx.today || (data.date === ctx.today && start < ctx.nowMin - 5);
      if (mode !== "walkin" && timeChanged && isPast) {
        errors.push("Չի կարելի ամրագրել անցած ամսաթվի կամ ժամի համար։");
      }
    }

    const max = maxSeats(settings);
    if (!Number.isInteger(data.guests) || data.guests < 1) {
      errors.push("Հյուրերի քանակը պետք է լինի առնվազն 1։");
    } else if (max === 0) {
      errors.push("Ակտիվ սեղաններ չկան։ Ավելացրեք կամ միացրեք սեղան «Կարգավորումներ» բաժնում։");
    } else if (data.guests > max) {
      errors.push("Ամենամեծ ակտիվ սեղանը " + max + " տեղանոց է։");
    }

    const table = data.tableId ? getTable(settings, data.tableId) : null;
    if (!table || table.deleted) {
      errors.push("Ընտրեք սեղանը։");
    } else {
      const sameTable = original && Number(original.tableId) === table.id;
      if (!table.active && !sameTable) {
        errors.push(table.name + "-ը անջատված է և չի կարող ամրագրվել։");
      }
      if (data.guests > table.seats) {
        errors.push(table.name + "-ը նախատեսված է առավելագույնը " + table.seats +
          " հյուրի համար։ Ընտրեք ավելի մեծ սեղան։");
      }
      if (data.date && data.time) {
        const conflict = findConflict(ctx.reservations, table.id, data.date, data.time, data.duration, ctx.editingId, ctx);
        if (conflict) {
          errors.push(table.name + "-ն այդ ժամին արդեն զբաղված է (" + (conflict.date !== data.date
            ? conflict.date + " " : "") + conflict.time + "–" + endTimeLabel(conflict) + ", " + conflict.name + ")։");
        }
      }
    }
    return errors;
  }

  /* ---------- «Չեկավ»-ի չեղարկում (undo no-show) ---------- */

  // Ստուգում է՝ արդյոք «Չեկավ» նշված ամրագրումը կարելի է վերադարձնել «Ամրագրված»։
  // ctx = { settings, reservations, today, nowMin }
  function validateUndoNoShow(r, ctx) {
    if (!r || r.status !== "noshow") return ["Այս ամրագրումը նշված չէ «Չեկավ»։"];
    const errors = [];
    const table = getTable(ctx.settings, r.tableId);
    if (!table || table.deleted) {
      return ["Սեղան " + r.tableId + "-ը ջնջված է․ ամրագրումը հնարավոր չէ վերականգնել։ Ստեղծեք նոր ամրագրում։"];
    }
    if (!table.active) {
      errors.push(table.name + "-ը անջատված է․ նախ միացրեք այն «Կարգավորումներ» բաժնում։");
    }
    if (Number(r.guests) > table.seats) {
      errors.push(table.name + "-ը այժմ " + table.seats + " տեղանոց է, իսկ ամրագրումը " + r.guests +
        " հյուրի համար է։");
    }
    const conflict = findConflict(ctx.reservations, table.id, r.date, r.time, r.duration, r.id, ctx);
    if (conflict) {
      errors.push(table.name + "-ն այդ ժամին արդեն զբաղված է (" + (conflict.date !== r.date ? conflict.date + " " : "") +
        conflict.time + "–" + endTimeLabel(conflict) + ", " + conflict.name + ")։");
    }
    return errors;
  }

  // Վերադարձնում է ամրագրումը «Ամրագրված» կարգավիճակի, եթե ստուգումն անցնում է
  function undoNoShow(r, ctx, stamp) {
    const errors = validateUndoNoShow(r, ctx);
    if (errors.length) return { ok: false, errors: errors };
    r.status = "reserved";
    delete r.noShowAt;
    r.noShowUndoneAt = stamp || new Date().toISOString();
    return { ok: true, errors: [] };
  }

  const api = {
    RESERVATIONS_KEY: RESERVATIONS_KEY,
    SETTINGS_KEY: SETTINGS_KEY,
    SETTINGS_VERSION: SETTINGS_VERSION,
    MIN_SEATS: MIN_SEATS,
    MAX_TABLE_SEATS: MAX_TABLE_SEATS,
    NAME_MAX: NAME_MAX,
    WEEKDAYS: WEEKDAYS,
    LEGACY_TABLES: LEGACY_TABLES,
    pad: pad,
    isTimeStr: isTimeStr,
    timeToMinutes: timeToMinutes,
    minutesToTime: minutesToTime,
    weekdayOf: weekdayOf,
    DAY: DAY,
    dayNumber: dayNumber,
    absMinutes: absMinutes,
    addDays: addDays,
    isActive: isActive,
    getEndMinutes: getEndMinutes,
    startAbs: startAbs,
    endAbs: endAbs,
    nowAbs: nowAbs,
    endTimeLabel: endTimeLabel,
    isLate: isLate,
    canMarkNoShow: canMarkNoShow,
    markNoShow: markNoShow,
    canArrive: canArrive,
    validateUndoNoShow: validateUndoNoShow,
    undoNoShow: undoNoShow,
    isOvernight: isOvernight,
    closeMinutes: closeMinutes,
    hoursLabel: hoursLabel,
    defaultSettings: defaultSettings,
    normalizeSettings: normalizeSettings,
    loadState: loadState,
    saveSettings: saveSettings,
    saveReservations: saveReservations,
    getTable: getTable,
    getZone: getZone,
    zoneName: zoneName,
    visibleTables: visibleTables,
    bookableTables: bookableTables,
    maxSeats: maxSeats,
    activeReservationsForTable: activeReservationsForTable,
    validateTableInput: validateTableInput,
    saveTable: saveTable,
    deleteTable: deleteTable,
    validateZoneName: validateZoneName,
    saveZone: saveZone,
    deleteZone: deleteZone,
    getDayHours: getDayHours,
    validateHours: validateHours,
    saveHours: saveHours,
    checkHours: checkHours,
    reservationsOutsideHours: reservationsOutsideHours,
    findConflict: findConflict,
    validateReservation: validateReservation
  };

  root.TableBookCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
