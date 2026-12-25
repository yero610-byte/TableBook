/* =========================================================
   TableBook — հյուրի մենյու և պատվեր սեղանից (menu.html)

   ⚠ ԴԵՄՈ․ պատվերները պահվում են այս բրաուզերի localStorage-ում։
   Խոհանոցը (index.html → Խոհանոց) տեսնում է դրանք միայն նույն
   բրաուզերում։ Իրական օգտագործման համար պետք է միացնել ընդհանուր
   սերվեր (backend), որը կփոխարինի loadOrders/saveOrders-ին։
   ========================================================= */

(function () {
  "use strict";

  const Core = window.TableBookCore;
  const M = window.TableBookMenu;
  const CART_KEY = "tablebook_guest_cart";      // sessionStorage
  const TRACK_KEY = "tablebook_guest_order";    // sessionStorage՝ վերջին պատվերի id-ն
  const THEME_KEY = "tablebook_theme";
  const POLL_MS = 4000;

  let menu = null;
  let settings = null;
  let cart = [];
  let qrTableId = null;        // սեղանը QR կոդից (?table=N)
  let dishId = null;           // բաց ուտեստի id-ն
  let dishQty = 1;
  let trackedId = null;        // հետևվող պատվերի id-ն
  let lastSeenStatus = null;
  let pollTimer = null;
  let toastTimer = null;
  let lastFocus = null;

  function $(id) { return document.getElementById(id); }

  function escapeHtml(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function readSession(key, fallback) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function writeSession(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* մասնավոր ռեժիմ */ }
  }

  function loadData() {
    menu = M.loadMenu(localStorage).menu;
    settings = Core.loadState(localStorage).settings;
  }

  function activeTables() {
    return Core.visibleTables(settings).filter(function (t) { return t.active; });
  }

  function showToast(text) {
    const toast = $("g-toast");
    toast.textContent = text;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("show"); }, 2200);
  }

  /* ---------- Նկարում ---------- */

  function renderRestaurant() {
    const r = menu.restaurant;
    document.title = "Մենյու — " + r.name;
    $("g-brand-name").textContent = r.name;
    $("g-title").textContent = r.name;
    $("g-tagline").textContent = r.tagline;
    $("g-welcome").textContent = r.welcome;
    $("g-footer-name").textContent = r.name;
    if ($("g-hero-img").getAttribute("src") !== r.heroImage) $("g-hero-img").src = r.heroImage;
  }

  function renderTable() {
    const table = qrTableId ? Core.getTable(settings, qrTableId) : null;
    $("g-table-pill").hidden = !table;
    $("g-hero-table").hidden = !table;
    if (table) {
      $("g-table-pill").textContent = table.name;
      $("g-hero-table").textContent = "Դուք նստած եք՝ " + table.name;
    }
  }

  function visibleCategories() {
    return menu.categories.filter(function (c) { return M.itemsInCategory(menu, c.id).length > 0; });
  }

  function cardHtml(item) {
    const qtyInCart = cart.reduce(function (s, l) { return l.itemId === item.id ? s + l.qty : s; }, 0);
    return '<article class="g-card' + (item.available ? "" : " is-unavailable") + '" data-dish="' + item.id + '">' +
      '<button class="g-card-media" data-open="' + item.id + '" aria-label="' + escapeHtml(item.name) + ' — մանրամասներ">' +
      (item.image ? '<img src="' + escapeHtml(item.image) + '" alt="" loading="lazy" decoding="async">' : '<span class="g-card-noimg">✦</span>') +
      (item.available ? "" : '<span class="g-soldout">Այսօր հասանելի չէ</span>') +
      (qtyInCart ? '<span class="g-incart">' + qtyInCart + " զամբյուղում</span>" : "") +
      "</button>" +
      '<div class="g-card-body">' +
      '<div class="g-card-top"><h3><button class="g-link" data-open="' + item.id + '">' + escapeHtml(item.name) + "</button></h3>" +
      '<span class="g-price">' + M.formatAMD(item.price) + "</span></div>" +
      '<p class="g-card-desc">' + escapeHtml(item.description) + "</p>" +
      '<div class="g-card-foot">' +
      '<span class="g-card-meta">' + escapeHtml(item.portion || "") + "</span>" +
      '<button class="g-add" data-add="' + item.id + '"' + (item.available ? "" : " disabled") + ' aria-label="Ավելացնել ' +
      escapeHtml(item.name) + '"><span aria-hidden="true">+</span> Ավելացնել</button>' +
      "</div></div></article>";
  }

  function renderMenu() {
    const cats = visibleCategories();
    $("g-cats-inner").innerHTML = cats.map(function (c) {
      return '<a class="g-cat" href="#cat-' + c.id + '" data-cat="' + c.id + '">' + escapeHtml(c.name) + "</a>";
    }).join("");
    $("menu").innerHTML = cats.map(function (c, i) {
      const items = M.itemsInCategory(menu, c.id);
      return '<section class="g-section" id="cat-' + c.id + '" aria-labelledby="cat-title-' + c.id + '">' +
        '<header class="g-section-head"><span class="g-section-num">' + String(i + 1).padStart(2, "0") + "</span>" +
        '<h2 id="cat-title-' + c.id + '">' + escapeHtml(c.name) + "</h2></header>" +
        '<div class="g-grid">' + items.map(cardHtml).join("") + "</div></section>";
    }).join("") || '<p class="g-empty">Մենյուն դեռ դատարկ է։</p>';
    observeSections();
  }

  /* ---------- Բաժինների ակտիվ նշում (scroll-spy) ---------- */

  let spy = null;
  function setActiveCat(id) {
    document.querySelectorAll(".g-cat").forEach(function (a) {
      const on = a.dataset.cat === id;
      a.classList.toggle("active", on);
      if (on) {
        a.setAttribute("aria-current", "true");
        // Ակտիվ բաժինը պահում ենք տեսանելի հորիզոնական ցանկում
        const bar = $("g-cats-inner");
        const left = a.offsetLeft - bar.clientWidth / 2 + a.clientWidth / 2;
        bar.scrollTo({ left: left, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } else {
        a.removeAttribute("aria-current");
      }
    });
  }

  function observeSections() {
    if (spy) spy.disconnect();
    if (!("IntersectionObserver" in window)) return;
    spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) setActiveCat(e.target.id.replace(/^cat-/, ""));
      });
    }, { rootMargin: "-35% 0px -60% 0px" });
    document.querySelectorAll(".g-section").forEach(function (s) { spy.observe(s); });
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function scrollToTarget(target) {
    if (!target) return;
    const offset = $("g-cats").offsetHeight + 8;
    const top = target.getBoundingClientRect().top + window.pageYOffset - (target.id === "menu" ? 0 : offset);
    window.scrollTo({ top: top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }

  /* ---------- Զամբյուղ ---------- */

  function saveCart() { writeSession(CART_KEY, cart); }

  function renderCartButton(bump) {
    const s = M.cartSummary(cart, menu);
    const btn = $("g-cart-btn");
    // Զամբյուղը դատարկ է, բայց կա ընթացիկ պատվեր → կոճակը ցույց է տալիս դրա կարգավիճակը
    const order = s.count === 0 ? trackedOrder() : null;
    const tracking = !!order && order.status !== "served";
    btn.hidden = s.count === 0 && !tracking;
    btn.classList.toggle("is-tracking", tracking);
    btn.dataset.mode = tracking ? "track" : "cart";
    if (tracking) {
      $("g-cart-count").textContent = "#" + order.number;
      $("g-cart-label").textContent = M.ORDER_STATUS_LABELS[order.status];
      $("g-cart-total").textContent = "Կարգավիճակ";
      btn.setAttribute("aria-label", "Պատվեր #" + order.number + "․ " + M.ORDER_STATUS_LABELS[order.status]);
      return;
    }
    $("g-cart-count").textContent = s.count;
    $("g-cart-label").textContent = "Իմ պատվերը";
    $("g-cart-total").textContent = M.formatAMD(s.total);
    btn.setAttribute("aria-label", "Իմ պատվերը․ " + s.count + " ուտեստ, " + M.formatAMD(s.total));
    if (bump && !prefersReducedMotion()) {
      btn.classList.remove("bump");
      void btn.offsetWidth; // վերագործարկում ենք անիմացիան
      btn.classList.add("bump");
    }
  }

  function refreshCards() {
    document.querySelectorAll(".g-card").forEach(function (card) {
      const item = M.getItem(menu, card.dataset.dish);
      if (!item) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = cardHtml(item);
      card.replaceWith(tmp.firstChild);
    });
  }

  function addItem(itemId, qty, note) {
    const item = M.getItem(menu, itemId);
    if (!item || !item.available) {
      showToast("Այս ուտեստը այժմ հասանելի չէ");
      return false;
    }
    cart = M.addToCart(cart, itemId, qty, note);
    saveCart();
    renderCartButton(true);
    refreshCards();
    showToast("«" + item.name + "» ավելացվեց");
    return true;
  }

  function tableOptionsHtml() {
    const tables = activeTables();
    return '<option value="">Ընտրեք սեղանը</option>' + tables.map(function (t) {
      return '<option value="' + t.id + '">' + escapeHtml(t.name) + " · " + escapeHtml(Core.zoneName(settings, t.zoneId)) + "</option>";
    }).join("");
  }

  function renderCartSheet() {
    const s = M.cartSummary(cart, menu);
    const empty = cart.length === 0;
    $("cart-empty").hidden = !empty;
    $("cart-form").hidden = empty;
    $("cart-lines").innerHTML = s.lines.map(function (l) {
      return '<li class="g-line">' +
        (l.item.image ? '<img src="' + escapeHtml(l.item.image) + '" alt="">' : '<span class="g-line-noimg">✦</span>') +
        '<div class="g-line-main"><strong>' + escapeHtml(l.item.name) + "</strong>" +
        (l.note ? '<em>«' + escapeHtml(l.note) + "»</em>" : "") +
        '<span class="g-line-price">' + M.formatAMD(l.lineTotal) + "</span></div>" +
        '<div class="g-stepper g-stepper-sm" role="group" aria-label="Քանակ՝ ' + escapeHtml(l.item.name) + '">' +
        '<button type="button" data-qty="' + l.index + '" data-delta="-1" aria-label="Պակասեցնել">−</button>' +
        "<output>" + l.qty + "</output>" +
        '<button type="button" data-qty="' + l.index + '" data-delta="1" aria-label="Ավելացնել">+</button>' +
        "</div></li>";
    }).join("") + s.unavailable.map(function (u) {
      return '<li class="g-line is-unavailable"><span class="g-line-noimg">!</span><div class="g-line-main"><strong>' +
        escapeHtml(u.name) + "</strong><em>Այլևս հասանելի չէ</em></div>" +
        '<button class="g-link" data-remove="' + u.index + '">Հեռացնել</button></li>';
    }).join("");
    $("cart-sum").textContent = M.formatAMD(s.total);

    const select = $("cart-table");
    const keep = select.value;
    select.innerHTML = tableOptionsHtml();
    if (qrTableId) {
      select.value = String(qrTableId);
      select.disabled = true;
      $("cart-table-hint").textContent = "Սեղանը որոշվել է QR կոդով։";
    } else {
      select.disabled = false;
      select.value = keep;
      $("cart-table-hint").textContent = "Սեղանի համարը գրված է սեղանի QR քարտին։";
    }
  }

  function submitOrder() {
    loadData(); // թարմ տվյալներ (մենյու, սեղաններ)
    const tableId = qrTableId || Number($("cart-table").value) || null;
    const latest = M.loadOrders(localStorage).orders; // կարդում ենք ամենավերջին պատվերները համարի համար
    const result = M.createOrder({ tableId: tableId, cart: cart, note: $("cart-note").value }, {
      settings: settings, menu: menu, orders: latest
    });
    const box = $("cart-error");
    if (!result.ok) {
      box.innerHTML = result.errors.map(function (e) { return "<div>" + escapeHtml(e) + "</div>"; }).join("");
      box.hidden = false;
      renderCartSheet();
      return;
    }
    latest.push(result.order);
    try {
      M.saveOrders(localStorage, latest);
    } catch (e) {
      box.textContent = "Պատվերը պահպանել չհաջողվեց։ Խնդրում ենք կանչել մատուցողին։";
      box.hidden = false;
      return;
    }
    box.hidden = true;
    cart = [];
    saveCart();
    $("cart-note").value = "";
    trackedId = result.order.id;
    writeSession(TRACK_KEY, trackedId);
    lastSeenStatus = null;
    renderCartButton(false);
    refreshCards();
    showStatusView();
  }

  /* ---------- Պատվերի կարգավիճակ ---------- */

  function trackedOrder() {
    if (!trackedId) return null;
    return M.loadOrders(localStorage).orders.find(function (o) { return o.id === trackedId; }) || null;
  }

  const STATUS_HINTS = {
    new: "Պատվերը փոխանցվել է խոհանոց",
    preparing: "Խոհարարները պատրաստում են ձեր ուտեստները",
    ready: "Պատրաստ է․ մատուցողը շուտով կբերի",
    served: "Բարի ախորժակ"
  };

  function renderStatus() {
    const order = trackedOrder();
    if (!order) {
      $("status-title").textContent = "Պատվերը չի գտնվել";
      $("status-meta").textContent = "Հնարավոր է՝ այն հեռացվել է։";
      $("status-tracker").innerHTML = "";
      $("status-lines").innerHTML = "";
      $("status-sum").textContent = "";
      $("status-live").textContent = "";
      return;
    }
    const idx = M.ORDER_STATUSES.indexOf(order.status);
    $("status-title").textContent = "Պատվեր #" + order.number;
    $("status-meta").textContent = order.tableName + " · " + STATUS_HINTS[order.status];
    $("status-tracker").innerHTML = M.ORDER_STATUSES.map(function (st, i) {
      const state = i < idx ? "done" : i === idx ? "current" : "todo";
      return '<li class="g-step is-' + state + '"' + (state === "current" ? ' aria-current="step"' : "") + ">" +
        '<span class="g-step-dot" aria-hidden="true"></span><span>' + M.ORDER_STATUS_LABELS[st] + "</span></li>";
    }).join("");
    $("status-live").textContent = order.status === "served" ? "" : "Կարգավիճակը թարմանում է ավտոմատ (դեմո՝ նույն բրաուզերում)";
    $("status-lines").innerHTML = order.items.map(function (it) {
      return '<li class="g-line"><div class="g-line-main"><strong>' + it.qty + "× " + escapeHtml(it.name) + "</strong>" +
        (it.note ? "<em>«" + escapeHtml(it.note) + "»</em>" : "") + "</div>" +
        '<span class="g-line-price">' + M.formatAMD(it.price * it.qty) + "</span></li>";
    }).join("");
    $("status-sum").textContent = M.formatAMD(M.orderTotal(order));
    if (lastSeenStatus && lastSeenStatus !== order.status) {
      showToast("Պատվեր #" + order.number + "․ " + M.ORDER_STATUS_LABELS[order.status]);
    }
    lastSeenStatus = order.status;
  }

  function renderTrackPill() {
    const order = trackedOrder();
    const show = !!order && order.status !== "served";
    $("g-track-pill").hidden = !show;
    if (show) $("g-track-pill-text").textContent = "#" + order.number + " · " + M.ORDER_STATUS_LABELS[order.status];
    renderCartButton(false);
  }

  function showStatusView() {
    $("cart-view").hidden = true;
    $("status-view").hidden = false;
    renderStatus();
    renderTrackPill();
    openSheet("cart-sheet");
    const check = document.querySelector(".g-check");
    check.classList.remove("play");
    void check.offsetWidth;
    check.classList.add("play");
  }

  function showCartView() {
    $("cart-view").hidden = false;
    $("status-view").hidden = true;
    $("cart-error").hidden = true;
    renderCartSheet();
  }

  /* ---------- Ներքևի պատուհաններ (sheet) ---------- */

  function openSheet(id) {
    const el = $(id);
    if (!el.classList.contains("open")) lastFocus = document.activeElement;
    el.classList.add("open");
    el.setAttribute("aria-hidden", "false");
    document.body.classList.add("sheet-open");
    const close = el.querySelector(".g-close");
    setTimeout(function () { if (close) close.focus({ preventScroll: true }); }, 30);
  }

  function closeSheet(id) {
    const el = $(id);
    el.classList.remove("open");
    el.setAttribute("aria-hidden", "true");
    if (!document.querySelector(".g-sheet-overlay.open")) {
      document.body.classList.remove("sheet-open");
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
  }

  function openDish(itemId) {
    const item = M.getItem(menu, itemId);
    if (!item) return;
    dishId = itemId;
    dishQty = 1;
    const cat = M.getCategory(menu, item.categoryId);
    const img = $("dish-img");
    img.hidden = !item.image;
    if (item.image) img.src = item.image; else img.removeAttribute("src");
    $("dish-cat").textContent = cat ? cat.name : "";
    $("dish-name").textContent = item.name;
    $("dish-price").textContent = M.formatAMD(item.price);
    $("dish-desc").textContent = item.description;
    $("dish-ingredients").textContent = item.ingredients;
    $("dish-ingredients-row").hidden = !item.ingredients;
    $("dish-portion").textContent = item.portion;
    $("dish-portion-row").hidden = !item.portion;
    $("dish-allergens").innerHTML = item.allergens.length
      ? item.allergens.map(function (a) { return '<span class="g-allergen">' + escapeHtml(M.ALLERGENS[a]) + "</span>"; }).join("")
      : '<span class="g-muted">Նշված ալերգեններ չկան</span>';
    $("dish-note").value = "";
    $("dish-unavailable").hidden = item.available;
    $("dish-add").disabled = !item.available;
    $("dish-minus").disabled = !item.available;
    $("dish-plus").disabled = !item.available;
    renderDishQty();
    openSheet("dish-sheet");
  }

  function renderDishQty() {
    const item = M.getItem(menu, dishId);
    $("dish-qty").textContent = dishQty;
    $("dish-minus").disabled = dishQty <= 1 || !item.available;
    $("dish-add").textContent = item.available ? "Ավելացնել · " + M.formatAMD(item.price * dishQty) : "Հասանելի չէ";
  }

  /* ---------- Թեմա ---------- */

  function toggleTheme() {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ոչինչ */ }
  }

  /* ---------- Իրադարձություններ ---------- */

  document.addEventListener("click", function (event) {
    const t = event.target;
    const add = t.closest("[data-add]");
    if (add) { addItem(add.dataset.add, 1, ""); return; }
    const open = t.closest("[data-open]");
    if (open) { openDish(open.dataset.open); return; }
    const qtyBtn = t.closest("[data-qty]");
    if (qtyBtn) {
      const index = Number(qtyBtn.dataset.qty);
      cart = M.setCartQty(cart, index, cart[index].qty + Number(qtyBtn.dataset.delta));
      saveCart();
      renderCartButton(false);
      renderCartSheet();
      refreshCards();
      return;
    }
    const remove = t.closest("[data-remove]");
    if (remove) {
      cart = M.setCartQty(cart, Number(remove.dataset.remove), 0);
      saveCart();
      renderCartButton(false);
      renderCartSheet();
      return;
    }
    if (t.closest("[data-theme-toggle]")) { toggleTheme(); return; }
    const closeBtn = t.closest("[data-close-sheet]");
    if (closeBtn) { closeSheet(closeBtn.closest(".g-sheet-overlay").id); return; }
    if (t.classList.contains("g-sheet-overlay")) { closeSheet(t.id); return; }
    const anchor = t.closest('a[href^="#"]');
    if (anchor && anchor.getAttribute("href").length > 1) {
      const target = document.querySelector(anchor.getAttribute("href"));
      if (target) {
        event.preventDefault();
        scrollToTarget(target);
        if (anchor.dataset.cat) setActiveCat(anchor.dataset.cat);
      }
    }
  });

  $("dish-minus").addEventListener("click", function () { dishQty = Math.max(1, dishQty - 1); renderDishQty(); });
  $("dish-plus").addEventListener("click", function () { dishQty = Math.min(50, dishQty + 1); renderDishQty(); });
  $("dish-add").addEventListener("click", function () {
    if (addItem(dishId, dishQty, $("dish-note").value)) closeSheet("dish-sheet");
  });
  $("g-cart-btn").addEventListener("click", function () {
    if (this.dataset.mode === "track") { showStatusView(); return; }
    showCartView();
    openSheet("cart-sheet");
  });
  $("cart-submit").addEventListener("click", submitOrder);
  $("cart-table").addEventListener("change", function () { $("cart-error").hidden = true; });
  $("status-new").addEventListener("click", function () {
    closeSheet("cart-sheet");
    scrollToTarget($("menu"));
  });
  $("g-track-pill").addEventListener("click", showStatusView);

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    const open = document.querySelectorAll(".g-sheet-overlay.open");
    if (open.length) closeSheet(open[open.length - 1].id);
  });

  // Վերնագիրը դառնում է անթափանց hero-ից ներքև ոլորելիս
  function onScroll() {
    const heroBottom = $("g-hero").offsetHeight - 80;
    document.body.classList.toggle("scrolled", window.pageYOffset > heroBottom);
  }
  window.addEventListener("scroll", onScroll, { passive: true });

  // Այլ ներդիրում (ադմին/խոհանոց) փոփոխություններ → թարմացնում ենք
  window.addEventListener("storage", function (event) {
    if (event.key === M.ORDERS_KEY) {
      renderStatus();
      renderTrackPill();
    } else if (event.key === M.MENU_KEY || event.key === Core.SETTINGS_KEY) {
      loadData();
      renderRestaurant();
      renderTable();
      renderMenu();
      renderCartButton(false);
      if ($("cart-sheet").classList.contains("open") && !$("cart-view").hidden) renderCartSheet();
    } else if (event.key === THEME_KEY && event.newValue) {
      document.documentElement.setAttribute("data-theme", event.newValue);
    }
  });

  /* ---------- Մեկնարկ ---------- */

  function init() {
    loadData();
    qrTableId = M.tableFromQuery(window.location.search, settings);
    cart = (readSession(CART_KEY, []) || []).filter(function (l) { return l && typeof l.itemId === "string" && l.qty > 0; });
    trackedId = readSession(TRACK_KEY, null);
    renderRestaurant();
    renderTable();
    renderMenu();
    renderCartButton(false);
    renderTrackPill();
    onScroll();
    if (/[?&]table=/.test(window.location.search) && !qrTableId) {
      showToast("Սեղանը չի գտնվել․ ընտրեք այն պատվիրելիս");
    }
    // Կարգավիճակի հետևում․ storage իրադարձությունները + պարբերական ստուգում
    pollTimer = setInterval(function () {
      if (!trackedId) return;
      renderTrackPill();
      if ($("cart-sheet").classList.contains("open") && !$("status-view").hidden) renderStatus();
    }, POLL_MS);
  }

  init();
  window.TableBookGuest = { _state: function () { return { cart: cart, qrTableId: qrTableId, trackedId: trackedId }; } };
})();
