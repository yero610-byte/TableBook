/* =========================================================
   TableBook — օրացույցի տրամաբանություն (առանց DOM-ի)
   ---------------------------------------------------------
   Հաշվում է օրվա ժամային միջակայքը, 15 րոպեանոց սլոթերը,
   ամրագրումների դիրքը (այդ թվում՝ կեսգիշերն անցնողները)
   և ազատ սլոթերի կարգավիճակը։ Էջի նկարումը script.js-ում է։

   «Աշխատանքային օր»․ օրացույցում D օրը ցույց է տալիս D-ի
   բացումից մինչև փակումը, նույնիսկ եթե փակումը հաջորդ օրն է
   (օր․ 18:00–02:00)։ Կեսգիշերից հետո ամրագրումը (օր․ շաբաթ 00:30)
   երևում է ուրբաթ օրվա օրացույցում, որին պատկանում է այդ հերթափոխը։
   ========================================================= */

(function (root) {
  "use strict";

  const Core = root.TableBookCore;
  const SLOT = 15;   // սլոթի տևողությունը՝ րոպե
  const DAY = Core.DAY;
  const DURATIONS = [60, 90, 120, 150, 180];

  // Աշխատանքային օրվա միջակայքը բացարձակ րոպեներով կամ null, եթե օրը փակ է
  function businessWindow(settings, date) {
    const day = Core.getDayHours(settings, date);
    if (day.closed) return null;
    return {
      start: Core.absMinutes(date, Core.timeToMinutes(day.open)),
      end: Core.absMinutes(date, Core.closeMinutes(day))
    };
  }

  // Նստած հյուրը, որ մնացել է իր ժամից ավել, զբաղեցնում է սեղանը մինչև հիմա + 15 րոպե
  // (նույն կանոնը, ինչ Core.findConflict-ում)
  function displayEnd(r, ctx) {
    let end = Core.endAbs(r);
    if (r.status === "seated" && ctx) {
      const now = Core.nowAbs(ctx);
      if (Core.startAbs(r) <= now) end = Math.max(end, now + 15);
    }
    return end;
  }

  function intersects(r, win, ctx) {
    return !!win && Core.startAbs(r) < win.end && displayEnd(r, ctx) > win.start;
  }

  // Ամրագրման տեսակը գույնի համար
  function bookingKind(r, ctx) {
    if (Core.isLate(r, ctx)) return "late";
    return r.status;
  }

  // Ակտիվ ամրագրումները հիմնական գծում են, պատմությունը (ավարտված, չեկավ)՝ ներքևի բարակ գծում
  function bookingLane(r) {
    return Core.isActive(r) ? "main" : "history";
  }

  // Օրվա դասավորությունը․ միջակայք, սլոթերի քանակ և ամրագրումների դիրքեր
  function dayLayout(settings, reservations, date, ctx) {
    const win = businessWindow(settings, date);
    const prevWin = businessWindow(settings, Core.addDays(date, -1));
    const shown = reservations.filter(function (r) { return r.status !== "cancelled"; });

    const inDay = win ? shown.filter(function (r) { return intersects(r, win, ctx); }) : [];
    // Աշխատանքային ժամերից դուրս մնացած ամրագրումներ (օր․ ժամերը փոխվել են ամրագրումից հետո)
    const outliers = shown.filter(function (r) {
      return r.date === date && !intersects(r, win, ctx) && !intersects(r, prevWin, ctx);
    });

    if (!win && outliers.length === 0) {
      return { date: date, closed: true, window: null, start: 0, end: 0, slots: 0, bookings: [] };
    }

    let start = win ? win.start : Infinity;
    let end = win ? win.end : -Infinity;
    outliers.forEach(function (r) {
      start = Math.min(start, Core.startAbs(r));
      end = Math.max(end, displayEnd(r, ctx));
    });
    start = Math.floor(start / 60) * 60;
    end = Math.ceil(end / SLOT) * SLOT;
    const slots = (end - start) / SLOT;

    const seen = {};
    const bookings = inDay.concat(outliers).filter(function (r) {
      if (seen[r.id]) return false;
      seen[r.id] = true;
      return true;
    }).map(function (r) {
      const s = Core.startAbs(r);
      const e = displayEnd(r, ctx);
      return {
        reservation: r,
        tableId: r.tableId,
        start: s,
        end: e,
        startSlot: Math.max(0, Math.floor((s - start) / SLOT)),
        endSlot: Math.min(slots, Math.ceil((e - start) / SLOT)),
        clippedStart: s < start,
        clippedEnd: e > end,
        crossesMidnight: Core.getEndMinutes(r) > DAY,
        overstay: e > Core.endAbs(r),
        lane: bookingLane(r),
        kind: bookingKind(r, ctx)
      };
    }).sort(function (a, b) { return a.start - b.start; });

    return { date: date, closed: false, window: win, start: start, end: end, slots: slots, bookings: bookings };
  }

  function slotAbs(layout, index) {
    return layout.start + index * SLOT;
  }

  // Բացարձակ րոպեներ → { date, time } (կեսգիշերից հետո՝ հաջորդ ամսաթիվ)
  function slotDateTime(abs) {
    return {
      date: Core.addDays("1970-01-01", Math.floor(abs / DAY)),
      time: Core.minutesToTime(abs % DAY)
    };
  }

  // Սլոթի կարգավիճակը տվյալ սեղանի համար․
  //  "booked" — ակտիվ ամրագրում, "closed" — աշխատանքային ժամերից դուրս կամ սեղանն անջատված է,
  //  "past" — ժամն անցել է, "free" — կարելի է ամրագրել
  function slotState(layout, table, index, ctx) {
    const abs = slotAbs(layout, index);
    const booked = layout.bookings.some(function (b) {
      return b.tableId === table.id && b.lane === "main" && b.startSlot <= index && index < b.endSlot;
    });
    if (booked) return "booked";
    if (!table.active || table.deleted) return "closed";
    if (!layout.window || abs < layout.window.start || abs + SLOT > layout.window.end) return "closed";
    if (abs < Core.nowAbs(ctx) - 5) return "past";
    return "free";
  }

  // Քանի րոպե է սեղանն ազատ abs-ից մինչև հաջորդ ակտիվ ամրագրումը կամ փակումը
  function freeDuration(layout, tableId, abs) {
    let limit = layout.window ? layout.window.end : abs;
    layout.bookings.forEach(function (b) {
      if (b.tableId === Number(tableId) && b.lane === "main" && b.start >= abs) limit = Math.min(limit, b.start);
    });
    return Math.max(0, limit - abs);
  }

  // Ձևաթղթի տևողությունը․ լռելյայն 90 րոպե, եթե տեղավորվում է, այլապես ամենամեծ հնարավորը (նվազագույնը 60)
  function suggestDuration(free) {
    if (free >= 90) return 90;
    let best = DURATIONS[0];
    DURATIONS.forEach(function (d) { if (d <= free) best = d; });
    return best;
  }

  // Շաբաթվա 7 օրը՝ երկուշաբթիից սկսած
  function weekDates(date) {
    const monday = Core.addDays(date, -((Core.weekdayOf(date) + 6) % 7));
    const out = [];
    for (let i = 0; i < 7; i++) out.push(Core.addDays(monday, i));
    return out;
  }

  // Սեղանները օրացույցի համար․ ամրագրելի սեղաններ + ցանկացած սեղան, որն ունի
  // ամրագրում այդ ժամանակահատվածում (օր․ անջատված կամ ջնջված՝ պատմության համար)
  // zone = "all" | "none" (առանց սրահի) | zoneId
  function tablesForView(settings, bookedTableIds, zone) {
    const ids = {};
    (bookedTableIds || []).forEach(function (id) { ids[id] = true; });
    return settings.tables.filter(function (t) {
      if (!((t.active && !t.deleted) || ids[t.id])) return false;
      if (zone === "all" || zone == null) return true;
      const hasZone = !!Core.getZone(settings, t.zoneId);
      if (zone === "none") return !hasZone;
      return t.zoneId === zone;
    });
  }

  // Սրահների ֆիլտրի տարբերակներ (միայն սրահներ, որտեղ կան ամրագրելի սեղաններ)
  function zoneOptions(settings) {
    const bookable = Core.bookableTables(settings);
    const options = settings.zones.filter(function (z) {
      return bookable.some(function (t) { return t.zoneId === z.id; });
    }).map(function (z) { return { id: z.id, name: z.name }; });
    if (bookable.some(function (t) { return !Core.getZone(settings, t.zoneId); })) {
      options.push({ id: "none", name: "Առանց սրահի" });
    }
    return options;
  }

  // Շաբաթվա տեսքի գծերը մեկ սեղանի մեկ օրվա համար․ դիրքը՝ % օրվա միջակայքից,
  // նվազագույն լայնությամբ (հեշտ սեղմելու համար)։ Եթե գծերը կհատվեին,
  // հաջորդը տեղափոխվում է նոր շարք, այնպես որ գծերը երբեք իրար չեն ծածկում։
  function weekBars(layout, tableId, minWidth) {
    const min = minWidth || 30;
    const span = layout.end - layout.start;
    if (!span) return { bars: [], rows: 0 };
    const clamp = function (v) { return Math.max(0, Math.min(100, v)); };
    const bars = layout.bookings.filter(function (b) { return b.tableId === Number(tableId); }).map(function (b) {
      const left = clamp((b.start - layout.start) / span * 100);
      const right = clamp((Math.min(b.end, layout.end) - layout.start) / span * 100);
      const width = Math.min(100, Math.max(right - left, min));
      return { booking: b, left: Math.min(left, 100 - width), width: width, row: 0 };
    }).sort(function (a, b) { return a.left - b.left || a.booking.start - b.booking.start; });

    const rowEnds = [];
    bars.forEach(function (bar) {
      let row = rowEnds.findIndex(function (end) { return end <= bar.left + 1e-9; });
      if (row === -1) { row = rowEnds.length; rowEnds.push(0); }
      rowEnds[row] = bar.left + bar.width;
      bar.row = row;
    });
    return { bars: bars, rows: rowEnds.length };
  }

  const api = {
    SLOT: SLOT,
    businessWindow: businessWindow,
    displayEnd: displayEnd,
    dayLayout: dayLayout,
    slotAbs: slotAbs,
    slotDateTime: slotDateTime,
    slotState: slotState,
    freeDuration: freeDuration,
    suggestDuration: suggestDuration,
    weekDates: weekDates,
    weekBars: weekBars,
    tablesForView: tablesForView,
    zoneOptions: zoneOptions
  };

  root.TableBookCalendar = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
