/* =========================================================
   TableBook — ադմինի «Մենյու», «Պատվերներ» և «Խոհանոց» բաժինները
   Օգտագործում է script.js-ի օգնականները ($, escapeHtml, openModal,
   closeModal, askConfirm, showToast, settings) և menu-core.js-ը։

   Երկու ռեժիմ․
   • ԴԵՄՈ (GitHub Pages)․ մենյուն և պատվերները՝ այս բրաուզերի localStorage-ում։
   • LAN ՊԻԼՈՏ (server/tablebook_server.py)․ մուտք գաղտնաբառով, մենյուն ու
     պատվերները՝ սերվերում (SQLite), համաժամեցված ցանցի բոլոր սարքերի միջև։
   ========================================================= */

(function () {
  "use strict";

  const M = window.TableBookMenu;
  const MAX_IMAGE_SIDE = 1000;          // նկարի առավելագույն կողմը (px)
  const SERVED_VISIBLE_MS = 2 * 3600e3; // խոհանոցում մատուցվածները երևում են 2 ժամ
  const LAN = window.TableBookLAN || null; // կա միայն LAN սերվերի դեպքում
  const ORDERS_POLL_MS = 3000;
  const MENU_POLL_MS = 30000;
  const ROLE_LABELS = { admin: "Ադմին", manager: "Մենեջեր", waiter: "Մատուցող", kitchen: "Խոհանոց" };

  let menu = null;
  let orders = [];
  let editingItemId = null;    // null = նոր ուտեստ
  let editingCatId = null;     // null = նոր բաժին
  let itemImage = "";          // ձևաթղթի ընթացիկ նկարը (dataURL կամ assets/... ուղի)
  let heroImage = "";          // ռեստորանի գլխավոր նկարը (ձևաթղթում)
  let restaurantDirty = false; // պրոֆիլի ձևաթուղթը փոփոխված է, բայց չպահպանված
  let ordersFilter = "active";
  let user = null;             // LAN․ { username, role }
  let menuRevision = null;     // LAN․ մենյուի տարբերակը (միաժամանակյա խմբագրման ստուգում)
  let ordersRev = null;        // LAN․ պատվերների փոփոխությունների հաշվիչ
  let lanTables = [];          // LAN․ սեղաններ և QR հղումներ (միայն staff)
  let pollTimers = [];
  const busyOrders = {};       // LAN․ կարգավիճակի փոփոխություն ընթացքում (կրկնակի սեղմում)

  // Սինխրոն արժեք (դեմո) կամ Promise (LAN)՝ միասնական մշակում
  function after(value, fn) {
    return value && typeof value.then === "function" ? value.then(fn) : fn(value);
  }

  /* ---------- Պահպանում ---------- */

  function load() {
    const m = M.loadMenu(localStorage);
    const o = M.loadOrders(localStorage);
    menu = m.menu;
    orders = o.orders;
    return m.warnings.concat(o.warnings);
  }

  // Պահպանում է մենյուն․ եթե տեղը չի բավարարում (մեծ նկարներ), վերադարձնում է false
  function persistMenu(next) {
    if (LAN) return saveMenuLan(next);
    try {
      M.saveMenu(localStorage, next);
    } catch (err) {
      showToast("Չհաջողվեց պահպանել․ բրաուզերի հիշողությունը լցված է։ Օգտագործեք ավելի փոքր նկար։", "error");
      return false;
    }
    menu = next;
    return true;
  }

  function persistOrders() {
    try {
      M.saveOrders(localStorage, orders);
      return true;
    } catch (err) {
      showToast("Չհաջողվեց պահպանել պատվերները։", "error");
      return false;
    }
  }

  // Ընդհանուր օգնական mutator-ների համար ({ ok, errors, menu })
  function apply(result, successMessage) {
    if (!result.ok) {
      if (result.errors && result.errors.length) showToast(result.errors[0], "error");
      return false;
    }
    return after(persistMenu(result.menu), function (saved) {
      if (!saved) { renderMenu(); return false; }
      renderMenu();
      if (successMessage) showToast(successMessage);
      return true;
    });
  }

  /* ---------- Նկարների մշակում ---------- */

  // Կարդում է ֆայլը, փոքրացնում canvas-ով և վերադարձնում JPEG dataURL
  function processImage(file, callback) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      showToast("Ընտրեք JPEG, PNG կամ WebP նկար։", "error");
      return;
    }
    const reader = new FileReader();
    reader.onerror = function () { showToast("Նկարը կարդալ չհաջողվեց։", "error"); };
    reader.onload = function () {
      const img = new Image();
      img.onerror = function () { showToast("Նկարը կարդալ չհաջողվեց։", "error"); };
      img.onload = function () {
        let side = MAX_IMAGE_SIDE;
        let quality = 0.8;
        let data = "";
        // Աստիճանաբար փոքրացնում ենք, մինչև տեղավորվի սահմանաչափի մեջ
        for (let attempt = 0; attempt < 4; attempt++) {
          const scale = Math.min(1, side / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#111111";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          data = canvas.toDataURL("image/jpeg", quality);
          if (M.isImage(data)) break;
          side = Math.round(side * 0.75);
          quality -= 0.1;
        }
        if (!M.isImage(data)) {
          showToast("Նկարը չափազանց մեծ է։", "error");
          return;
        }
        callback(data);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* ---------- Մենյուի խմբագիր ---------- */

  function renderCategories() {
    $("menu-cats").innerHTML = menu.categories.map(function (cat, i) {
      const count = M.itemsInCategory(menu, cat.id).length;
      return '<li class="settings-item">' +
        '<div class="settings-item-main"><strong>' + escapeHtml(cat.name) + "</strong>" +
        '<span class="muted small">' + count + " ուտեստ</span></div>" +
        '<div class="actions">' +
        '<button class="btn-sm" data-action="cat-move" data-id="' + cat.id + '" data-dir="-1"' + (i === 0 ? " disabled" : "") +
        ' aria-label="Վեր" title="Վեր">↑</button>' +
        '<button class="btn-sm" data-action="cat-move" data-id="' + cat.id + '" data-dir="1"' +
        (i === menu.categories.length - 1 ? " disabled" : "") + ' aria-label="Վար" title="Վար">↓</button>' +
        '<button class="btn-sm" data-action="cat-edit" data-id="' + cat.id + '">Անվանել</button>' +
        '<button class="btn-sm danger" data-action="cat-delete" data-id="' + cat.id + '"' +
        (count ? ' title="Բաժինը դատարկ չէ"' : "") + ">Ջնջել</button>" +
        "</div></li>";
    }).join("");
  }

  function itemRowHtml(item, index, total) {
    const thumb = item.image
      ? '<img class="item-thumb" src="' + escapeHtml(item.image) + '" alt="" loading="lazy">'
      : '<span class="item-thumb item-thumb-empty" aria-hidden="true">✦</span>';
    return '<li class="menu-row' + (item.available ? "" : " unavailable") + '" data-item="' + item.id + '">' +
      thumb +
      '<div class="menu-row-main">' +
      "<strong>" + escapeHtml(item.name) + "</strong>" +
      '<span class="muted small">' + escapeHtml(item.description || "") + "</span>" +
      (item.allergens.length ? '<span class="allergen-mini">' + item.allergens.map(function (a) {
        return escapeHtml(M.ALLERGENS[a]);
      }).join(" · ") + "</span>" : "") +
      "</div>" +
      '<span class="menu-row-price">' + M.formatAMD(item.price) + "</span>" +
      '<label class="switch" title="Հասանելիություն">' +
      '<input type="checkbox" data-avail="' + item.id + '"' + (item.available ? " checked" : "") + ">" +
      '<span class="switch-track" aria-hidden="true"></span>' +
      '<span class="switch-text">' + (item.available ? "Հասանելի" : "Վերջացել է") + "</span></label>" +
      '<div class="actions">' +
      '<button class="btn-sm" data-action="item-move" data-id="' + item.id + '" data-dir="-1"' + (index === 0 ? " disabled" : "") +
      ' aria-label="Վեր" title="Վեր">↑</button>' +
      '<button class="btn-sm" data-action="item-move" data-id="' + item.id + '" data-dir="1"' + (index === total - 1 ? " disabled" : "") +
      ' aria-label="Վար" title="Վար">↓</button>' +
      '<button class="btn-sm" data-action="item-edit" data-id="' + item.id + '">Խմբագրել</button>' +
      '<button class="btn-sm danger" data-action="item-delete" data-id="' + item.id + '">Ջնջել</button>' +
      "</div></li>";
  }

  function renderItems() {
    $("menu-items").innerHTML = menu.categories.map(function (cat) {
      const items = M.itemsInCategory(menu, cat.id);
      return '<article class="panel menu-cat-panel">' +
        '<div class="panel-head"><h2>' + escapeHtml(cat.name) + ' <span class="muted small">' + items.length + "</span></h2>" +
        '<button class="link-btn" data-action="item-add" data-category="' + cat.id + '">+ Ավելացնել</button></div>' +
        (items.length
          ? '<ul class="menu-rows">' + items.map(function (item, i) { return itemRowHtml(item, i, items.length); }).join("") + "</ul>"
          : '<p class="muted small">Այս բաժնում դեռ ուտեստներ չկան։</p>') +
        "</article>";
    }).join("");
  }

  function renderRestaurantForm() {
    // Չպահպանված փոփոխությունները չենք ջնջում ավտոմատ թարմացման ժամանակ
    if (restaurantDirty) return;
    const r = menu.restaurant;
    $("r-name").value = r.name;
    $("r-tagline").value = r.tagline;
    $("r-welcome").value = r.welcome;
    heroImage = r.heroImage;
    $("r-hero-preview").src = heroImage;
    $("restaurant-error").hidden = true;
  }

  function renderMenu() {
    renderCategories();
    renderItems();
    renderRestaurantForm();
  }

  function openItemForm(itemId, categoryId) {
    editingItemId = itemId || null;
    const item = itemId ? M.getItem(menu, itemId) : null;
    $("item-modal-title").textContent = item ? "Խմբագրել ուտեստը" : "Նոր ուտեստ";
    $("i-category").innerHTML = menu.categories.map(function (c) {
      return '<option value="' + c.id + '">' + escapeHtml(c.name) + "</option>";
    }).join("");
    $("i-name").value = item ? item.name : "";
    $("i-category").value = item ? item.categoryId : (categoryId || menu.categories[0].id);
    $("i-price").value = item ? item.price : "";
    $("i-description").value = item ? item.description : "";
    $("i-ingredients").value = item ? item.ingredients : "";
    $("i-portion").value = item ? item.portion : "";
    $("i-available").checked = item ? item.available : true;
    const selected = item ? item.allergens : [];
    $("i-allergens").innerHTML = Object.keys(M.ALLERGENS).map(function (key) {
      return '<label class="check"><input type="checkbox" value="' + key + '"' + (selected.indexOf(key) >= 0 ? " checked" : "") +
        "><span>" + escapeHtml(M.ALLERGENS[key]) + "</span></label>";
    }).join("");
    setItemImage(item ? item.image : "");
    $("i-file").value = "";
    $("item-error").hidden = true;
    openModal("item-modal");
    setTimeout(function () { $("i-name").focus(); }, 50);
  }

  function setItemImage(src) {
    itemImage = src || "";
    const preview = $("i-preview");
    preview.hidden = !itemImage;
    if (itemImage) preview.src = itemImage; else preview.removeAttribute("src");
    $("i-image-clear").hidden = !itemImage;
  }

  function showErrors(boxId, errors) {
    const box = $(boxId);
    box.innerHTML = errors.map(function (e) { return "<div>" + escapeHtml(e) + "</div>"; }).join("");
    box.hidden = errors.length === 0;
  }

  function handleItemSubmit(event) {
    event.preventDefault();
    const priceText = $("i-price").value.trim();
    const input = {
      name: $("i-name").value,
      categoryId: $("i-category").value,
      price: priceText === "" ? NaN : Number(priceText),
      description: $("i-description").value,
      ingredients: $("i-ingredients").value,
      portion: $("i-portion").value,
      available: $("i-available").checked,
      image: itemImage,
      allergens: Array.prototype.map.call($("i-allergens").querySelectorAll("input:checked"), function (el) { return el.value; })
    };
    const result = M.saveItem(menu, input, editingItemId);
    if (!result.ok) {
      showErrors("item-error", result.errors);
      return;
    }
    const wasEditing = !!editingItemId;
    after(persistMenu(result.menu), function (saved) {
      if (!saved) return;
      closeModal("item-modal");
      renderMenu();
      showToast(wasEditing ? "Ուտեստը թարմացվեց" : "Ուտեստը ավելացվեց մենյուում");
    });
  }

  function openCategoryForm(catId) {
    editingCatId = catId || null;
    const cat = catId ? M.getCategory(menu, catId) : null;
    $("category-modal-title").textContent = cat ? "Անվանափոխել բաժինը" : "Նոր բաժին";
    $("c-name").value = cat ? cat.name : "";
    $("category-error").hidden = true;
    openModal("category-modal");
    setTimeout(function () { $("c-name").focus(); }, 50);
  }

  function handleCategorySubmit(event) {
    event.preventDefault();
    const result = M.saveCategory(menu, $("c-name").value, editingCatId);
    if (!result.ok) {
      showErrors("category-error", result.errors);
      return;
    }
    const wasEditing = !!editingCatId;
    after(persistMenu(result.menu), function (saved) {
      if (!saved) return;
      closeModal("category-modal");
      renderMenu();
      showToast(wasEditing ? "Բաժինը անվանափոխվեց" : "Բաժինը ավելացվեց");
    });
  }

  function handleRestaurantSubmit(event) {
    event.preventDefault();
    const result = M.saveRestaurant(menu, {
      name: $("r-name").value,
      tagline: $("r-tagline").value,
      welcome: $("r-welcome").value,
      heroImage: heroImage
    });
    if (!result.ok) {
      showErrors("restaurant-error", result.errors);
      return;
    }
    after(persistMenu(result.menu), function (saved) {
      if (!saved) return;
      restaurantDirty = false;
      renderMenu();
      showToast("Ռեստորանի պրոֆիլը պահպանվեց");
    });
  }

  /* ---------- Պատվերներ ---------- */

  function tableName(order) {
    if (LAN) return order.tableName;  // սերվերի սեղանները
    const table = Core.getTable(settings, order.tableId);
    return table ? table.name : order.tableName || ("Սեղան " + order.tableId);
  }

  function timeOf(iso) {
    const d = new Date(iso);
    return isNaN(d) ? "" : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function elapsedText(iso) {
    const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    if (minutes < 1) return "հենց հիմա";
    if (minutes < 60) return minutes + " րոպե առաջ";
    return Math.floor(minutes / 60) + " ժ " + (minutes % 60) + " ր առաջ";
  }

  function statusBadge(status) {
    return '<span class="badge order-badge order-' + status + '">' + M.ORDER_STATUS_LABELS[status] + "</span>";
  }

  function moveButtons(order, compact) {
    const next = M.nextStatus(order.status);
    const prev = M.prevStatus(order.status);
    return (prev ? '<button class="btn-sm" data-action="order-move" data-id="' + order.id + '" data-dir="-1" ' +
        'title="Վերադարձնել՝ ' + M.ORDER_STATUS_LABELS[prev] + '" aria-label="Վերադարձնել">←</button>' : "") +
      (next ? '<button class="btn-sm success" data-action="order-move" data-id="' + order.id + '" data-dir="1">' +
        (compact ? "" : "→ ") + M.ORDER_STATUS_LABELS[next] + "</button>" : "");
  }

  function itemsListHtml(order) {
    return '<ul class="order-items">' + order.items.map(function (it) {
      return "<li><span class=\"qty\">" + it.qty + "×</span> " + escapeHtml(it.name) +
        (it.note ? '<em class="order-note">«' + escapeHtml(it.note) + "»</em>" : "") + "</li>";
    }).join("") + "</ul>";
  }

  function sortedOrders() {
    return orders.slice().sort(function (a, b) { return b.createdAt < a.createdAt ? -1 : 1; });
  }

  function renderOrders() {
    const active = orders.filter(function (o) { return o.status !== "served"; });
    const revenue = orders.reduce(function (s, o) { return s + M.orderTotal(o); }, 0);
    $("orders-summary").textContent = orders.length
      ? active.length + " ակտիվ · " + orders.length + " ընդամենը · " + M.formatAMD(revenue)
      : "Պատվերներ դեռ չկան";
    document.querySelectorAll("#orders-filter button").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.filter === ordersFilter ? "true" : "false");
    });
    const list = sortedOrders().filter(function (o) {
      if (ordersFilter === "active") return o.status !== "served";
      if (ordersFilter === "served") return o.status === "served";
      return true;
    });
    $("orders-list").innerHTML = list.length ? list.map(function (o) {
      return '<article class="order-card panel">' +
        '<div class="order-head"><div><strong class="order-table">' + escapeHtml(tableName(o)) + "</strong>" +
        '<span class="muted small">Պատվեր #' + o.number + " · " + timeOf(o.createdAt) + " · " + elapsedText(o.createdAt) + "</span></div>" +
        statusBadge(o.status) + "</div>" +
        itemsListHtml(o) +
        (o.note ? '<p class="order-comment">«' + escapeHtml(o.note) + "»</p>" : "") +
        '<div class="order-foot"><strong>' + M.formatAMD(M.orderTotal(o)) + "</strong>" +
        '<div class="actions">' + moveButtons(o) + "</div></div></article>";
    }).join("") : '<div class="empty panel"><span class="empty-icon">✦</span><p>' +
      (ordersFilter === "served" ? "Մատուցված պատվերներ չկան" : "Ակտիվ պատվերներ չկան") + "</p>" +
      '<a class="btn btn-ghost" href="menu.html" target="_blank" rel="noopener">Բացել հյուրի մենյուն ↗</a></div>';
  }

  function renderKitchen() {
    const now = Date.now();
    $("kitchen-board").innerHTML = M.ORDER_STATUSES.map(function (status) {
      let list = orders.filter(function (o) { return o.status === status; });
      if (status === "served") {
        list = list.filter(function (o) { return now - new Date(o.updatedAt).getTime() < SERVED_VISIBLE_MS; })
          .sort(function (a, b) { return b.updatedAt < a.updatedAt ? -1 : 1; });
      } else {
        list.sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; }); // ամենահինը՝ վերևում
      }
      return '<section class="kitchen-col kitchen-' + status + '" aria-label="' + M.ORDER_STATUS_LABELS[status] + '">' +
        '<header class="kitchen-col-head"><span>' + M.ORDER_STATUS_LABELS[status] + "</span>" +
        '<span class="kitchen-count">' + list.length + "</span></header>" +
        '<div class="kitchen-cards">' + (list.length ? list.map(function (o) {
          const waitMin = (now - new Date(o.createdAt).getTime()) / 60000;
          const slow = status !== "served" && waitMin >= 20;
          return '<article class="ticket' + (slow ? " ticket-slow" : "") + '" data-order="' + o.id + '">' +
            '<div class="ticket-head"><strong class="ticket-table">' + escapeHtml(tableName(o)) + "</strong>" +
            '<span class="ticket-num">#' + o.number + "</span></div>" +
            '<span class="ticket-time">' + timeOf(o.createdAt) + " · " + elapsedText(o.createdAt) + "</span>" +
            itemsListHtml(o) +
            (o.note ? '<p class="order-comment">«' + escapeHtml(o.note) + "»</p>" : "") +
            '<div class="ticket-actions">' + moveButtons(o, true) + "</div></article>";
        }).join("") : '<p class="kitchen-empty">—</p>') + "</div></section>";
    }).join("");
  }

  function renderBadges() {
    const active = orders.filter(function (o) { return o.status !== "served"; }).length;
    const fresh = orders.filter(function (o) { return o.status === "new"; }).length;
    if ($("stat-orders")) $("stat-orders").textContent = active;
    $("nav-orders-badge").textContent = active ? String(active) : "";
    $("nav-kitchen-badge").textContent = fresh ? String(fresh) : "";
  }

  function moveOrderStatus(id, dir) {
    const order = orders.find(function (o) { return o.id === id; });
    if (!order) return;
    if (LAN) { moveOrderStatusLan(order, dir); return; }
    if (!M.moveOrder(order, dir)) return;
    if (!persistOrders()) return;
    renderOrdersAll();
    showToast("Պատվեր #" + order.number + "․ " + M.ORDER_STATUS_LABELS[order.status]);
  }

  function renderOrdersAll() {
    renderOrders();
    renderKitchen();
    renderBadges();
  }


  /* =========================================================
     LAN ՊԻԼՈՏ․ մուտք, սերվերի հետ համաժամեցում, QR կոդեր
     ========================================================= */

  function lanError(res, fallback) {
    if (res.status === 401) { showLogin("Սեսիան ավարտվել է։ Մուտք գործեք կրկին։"); return; }
    if (res.status === 403) { showToast("Այս հաշիվը չունի նման իրավունք։", "error"); return; }
    if (res.status === 0) { showToast("Կապ չկա սերվերի հետ։", "error"); return; }
    showToast((res.data && res.data.message) || fallback || "Սխալ սերվերում։", "error");
  }

  function saveMenuLan(next) {
    return LAN.request("PUT", "/api/menu", { menu: next, revision: menuRevision }).then(function (res) {
      if (res.ok) {
        menu = M.normalizeMenu(res.data.menu);
        menuRevision = res.data.revision;
        return true;
      }
      if (res.status === 409 && res.data.menu) {
        menu = M.normalizeMenu(res.data.menu);
        menuRevision = res.data.revision;
        renderMenu();
        showToast("Մենյուն փոխվել է այլ սարքից։ Ստուգեք և կրկնեք փոփոխությունը։", "warning");
        return false;
      }
      lanError(res, "Մենյուն պահպանել չհաջողվեց։");
      return false;
    });
  }

  // Դեմոյում նկարը պահվում է dataURL-ով, LAN-ում՝ վերբեռնվում է սերվեր
  function storeImage(data, callback) {
    if (!LAN) { callback(data); return; }
    LAN.request("POST", "/api/media", { dataUrl: data }).then(function (res) {
      if (res.ok) callback(res.data.path);
      else lanError(res, "Նկարը վերբեռնել չհաջողվեց։");
    });
  }

  function replaceOrder(updated) {
    const i = orders.findIndex(function (o) { return o.id === updated.id; });
    if (i >= 0) orders[i] = updated; else orders.push(updated);
  }

  function moveOrderStatusLan(order, dir) {
    const target = dir > 0 ? M.nextStatus(order.status) : M.prevStatus(order.status);
    if (!target || busyOrders[order.id]) return;
    busyOrders[order.id] = true;
    LAN.request("POST", "/api/orders/" + encodeURIComponent(order.id) + "/status", { from: order.status, to: target })
      .then(function (res) {
        delete busyOrders[order.id];
        if (res.ok) {
          replaceOrder(res.data.order);
          renderOrdersAll();
          showToast("Պատվեր #" + res.data.order.number + "․ " + M.ORDER_STATUS_LABELS[res.data.order.status]);
        } else if (res.status === 409 && res.data.order) {
          replaceOrder(res.data.order);
          renderOrdersAll();
          showToast("Պատվերն արդեն փոխվել է այլ սարքից։", "warning");
        } else {
          lanError(res, "Կարգավիճակը փոխել չհաջողվեց։");
        }
      });
  }

  function loadMenuLan() {
    return LAN.request("GET", "/api/menu").then(function (res) {
      if (!res.ok) { if (res.status === 401) showLogin(); return; }
      if (res.data.revision === menuRevision) return;
      // Չենք խանգարում բաց խմբագրման պատուհանին
      if (menuRevision !== null && document.querySelector("#item-modal.open, #category-modal.open")) return;
      menu = M.normalizeMenu(res.data.menu);
      menuRevision = res.data.revision;
      renderMenu();
    });
  }

  function loadOrdersLan() {
    return LAN.request("GET", "/api/orders").then(function (res) {
      if (!res.ok) { if (res.status === 401) showLogin("Սեսիան ավարտվել է։ Մուտք գործեք կրկին։"); return; }
      if (res.data.rev === ordersRev) return;
      const known = {};
      orders.forEach(function (o) { known[o.id] = true; });
      const fresh = ordersRev === null ? [] : res.data.orders.filter(function (o) { return !known[o.id]; });
      orders = res.data.orders;
      ordersRev = res.data.rev;
      renderOrdersAll();
      fresh.forEach(function (o) { showToast("Նոր պատվեր #" + o.number + " · " + o.tableName); });
    });
  }

  function loadTablesLan() {
    if (!can("tables")) return Promise.resolve();
    return LAN.request("GET", "/api/tables").then(function (res) {
      if (!res.ok) return;
      lanTables = res.data.tables;
      renderQrPanel();
    });
  }

  function renderQrPanel() {
    const grid = document.getElementById("lan-qr-grid");
    if (!grid) return;
    grid.innerHTML = lanTables.map(function (t) {
      return '<div class="lan-qr-card' + (t.active ? "" : " inactive") + '">' +
        '<img src="/api/tables/' + t.id + "/qr.svg?v=" + encodeURIComponent(t.tokenCreatedAt) + '" alt="QR՝ ' + escapeHtml(t.name) + '" width="132" height="132">' +
        '<div class="lan-qr-main"><strong>' + escapeHtml(t.name) + "</strong>" +
        '<span class="badge ' + (t.active ? "badge-free" : "badge-cancelled") + '">' + (t.active ? "Ակտիվ" : "Անջատված") + "</span>" +
        '<input class="lan-qr-url" readonly value="' + escapeHtml(t.url) + '" aria-label="Հղում՝ ' + escapeHtml(t.name) + '">' +
        '<div class="actions">' +
        '<button class="btn-sm" data-action="lan-copy" data-id="' + t.id + '">Պատճենել</button>' +
        '<button class="btn-sm warn" data-action="lan-rotate" data-id="' + t.id + '">Նոր կոդ</button>' +
        '<button class="btn-sm" data-action="lan-toggle" data-id="' + t.id + '">' + (t.active ? "Անջատել" : "Միացնել") + "</button>" +
        "</div></div></div>";
    }).join("");
  }

  function lanTable(id) {
    return lanTables.find(function (t) { return String(t.id) === String(id); });
  }

  function copyTableUrl(id) {
    const input = document.querySelector('.lan-qr-card input[value="' + (lanTable(id) || {}).url + '"]');
    const url = (lanTable(id) || {}).url;
    if (!url) return;
    const done = function () { showToast("Հղումը պատճենվեց"); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done, function () { showToast(url); });
    } else if (input) {
      input.select();
      try { document.execCommand("copy"); done(); } catch (e) { showToast(url); }
    }
  }

  function rotateTable(id) {
    const t = lanTable(id);
    if (!t) return;
    askConfirm("Ստեղծե՞լ նոր QR կոդ", t.name + "-ի հին QR կոդն այլևս չի աշխատի։ Տպեք և փոխարինեք քարտը սեղանին։",
      "Այո, նոր կոդ", function () {
        LAN.request("POST", "/api/tables/" + t.id + "/rotate", {}).then(function (res) {
          if (!res.ok) { lanError(res); return; }
          showToast(t.name + "․ նոր QR կոդը պատրաստ է");
          loadTablesLan();
        });
      });
  }

  function toggleTable(id) {
    const t = lanTable(id);
    if (!t) return;
    LAN.request("POST", "/api/tables/" + t.id + "/active", { active: !t.active }).then(function (res) {
      if (!res.ok) { lanError(res); return; }
      loadTablesLan();
    });
  }

  function buildLanUi() {
    // Դեմոյի պիտակները փոխարինում ենք պիլոտի պիտակներով
    document.querySelectorAll(".demo-banner").forEach(function (el) {
      el.innerHTML = "<strong>LAN պիլոտ</strong><span>Պատվերները պահվում են ռեստորանի տեղական սերվերում (SQLite) " +
        "և համաժամեցվում են ցանցի բոլոր սարքերի միջև։ Առցանց վճարումներ դեռ չկան։</span>";
      el.classList.add("lan-banner");
    });
    document.querySelectorAll(".demo-tag").forEach(function (el) { el.textContent = "LAN"; });

    const login = document.createElement("div");
    login.className = "lan-login";
    login.id = "lan-login";
    login.hidden = true;
    login.setAttribute("role", "dialog");
    login.setAttribute("aria-modal", "true");
    login.setAttribute("aria-labelledby", "lan-login-title");
    login.innerHTML = '<form class="lan-login-card" id="lan-login-form" novalidate>' +
      '<span class="brand-logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" ' +
      'stroke-linejoin="round"><path d="M7 3v7a2 2 0 0 0 2 2V21"/><path d="M11 3v7a2 2 0 0 1-2 2"/><path d="M17 21V3c-1.7 0-3 2.4-3 6s1.3 5 3 5"/></svg></span>' +
      '<span class="eyebrow">TableBook · LAN պիլոտ</span><h1 id="lan-login-title">Աշխատակազմի մուտք</h1>' +
      '<p class="muted small" id="lan-login-hint">Մուտք գործեք աշխատակցի կամ խոհանոցի հաշվով։</p>' +
      '<label class="field"><span>Օգտանուն</span><input type="text" id="lan-user" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="60"></label>' +
      '<label class="field"><span>Գաղտնաբառ</span><input type="password" id="lan-pass" autocomplete="current-password" maxlength="200"></label>' +
      '<div class="form-error" id="lan-login-error" role="alert" hidden></div>' +
      '<button type="submit" class="btn btn-primary" id="lan-login-submit">Մուտք</button></form>';
    document.body.appendChild(login);
    $("lan-login-form").addEventListener("submit", submitLogin);

    const foot = document.querySelector(".sidebar-foot");
    const chip = document.createElement("div");
    chip.className = "lan-user";
    chip.id = "lan-user-chip";
    chip.hidden = true;
    chip.innerHTML = '<span id="lan-user-name"></span><button class="link-btn" data-action="lan-logout">Ելք</button>';
    foot.insertBefore(chip, foot.firstChild);
  }

  // Սերվերից ստացված իրավունքները (սերվերը յուրաքանչյուր հարցման ժամանակ նորից է ստուգում)
  function can(permission) {
    return !!(user && user.permissions && user.permissions.indexOf(permission) >= 0);
  }

  const MODE_TAGS = { test: "ԹԵՍՏ", demo: "ԴԵՄՈ" };

  function sessionMode(data) {
    return data.dataMode || (data.testMode ? "test" : "real");
  }

  function announceSession(mode) {
    document.dispatchEvent(new CustomEvent("tablebook:session", {
      detail: { user: user, mode: mode || "real", testMode: mode === "test" }
    }));
  }

  function showLogin(message) {
    pollTimers.forEach(clearInterval);
    pollTimers = [];
    const wasLoggedIn = !!user;
    user = null;
    if (wasLoggedIn) announceSession("real");
    $("lan-login").hidden = false;
    document.body.classList.add("lan-locked");
    $("lan-login-error").hidden = !message;
    if (message) $("lan-login-error").textContent = message;
    setTimeout(function () { $("lan-user").focus(); }, 30);
  }

  function submitLogin(event) {
    event.preventDefault();
    const btn = $("lan-login-submit");
    if (btn.disabled) return;
    btn.disabled = true;
    LAN.request("POST", "/api/login", { username: $("lan-user").value.trim(), password: $("lan-pass").value }).then(function (res) {
      btn.disabled = false;
      $("lan-pass").value = "";
      if (res.ok) { startSession(res.data.user, sessionMode(res.data)); return; }
      const box = $("lan-login-error");
      box.textContent = res.status === 429 ? "Չափազանց շատ անհաջող փորձեր։ Փորձեք 10 րոպեից։"
        : res.status === 401 ? "Սխալ օգտանուն կամ գաղտնաբառ։" : "Կապ չկա սերվերի հետ։";
      box.hidden = false;
    });
  }

  function startSession(u, mode) {
    user = u;
    $("lan-login").hidden = true;
    document.body.classList.remove("lan-locked");
    document.body.classList.toggle("lan-test-mode", mode === "test" || mode === "demo");
    $("lan-user-chip").hidden = false;
    $("lan-user-name").textContent = (u.displayName || u.username) + " · " + (ROLE_LABELS[u.role] || u.role) +
      (MODE_TAGS[mode] ? " · " + MODE_TAGS[mode] : "");
    $("lan-user-name").title = "@" + u.username;
    // Մենյուի խմբագրիչը՝ միայն Ադմին/Մենեջեր (սերվերը նույնպես արգելում է)
    document.querySelectorAll('.nav-btn[data-view="menu"]').forEach(function (b) { b.hidden = !can("menu.write"); });
    if (u.role === "kitchen") switchView("kitchen");
    else if (u.role === "waiter") switchView("orders");
    else if (document.querySelector(".view.active") && document.querySelector(".view.active").id === "view-menu" && !can("menu.write")) {
      switchView("dashboard");
    }
    const manageTables = can("tables");
    let panel = document.getElementById("lan-qr-panel");
    if (manageTables && !panel) {
      panel = document.createElement("article");
      panel.className = "panel lan-qr-panel";
      panel.id = "lan-qr-panel";
      panel.innerHTML = '<div class="panel-head"><div><h2>Սեղանների QR կոդեր</h2>' +
        '<p class="muted small">LAN պիլոտ․ հյուրը սկանավորում է կոդը և պատվիրում իր սեղանից։ Կոդը գաղտնի է և անհնար է գուշակել։</p></div>' +
        '<a class="btn btn-ghost" href="/print-qr" target="_blank" rel="noopener">Տպել QR քարտերը ↗</a></div>' +
        '<div class="lan-qr-grid" id="lan-qr-grid"></div>' +
        '<p class="muted small">Ամրագրումները այս պիլոտում դեռ պահվում են միայն այս բրաուզերում և չեն համաժամեցվում։</p>';
      const grid = document.querySelector("#view-settings .settings-grid");
      grid.insertBefore(panel, grid.firstChild);
    }
    if (panel) panel.hidden = !manageTables;
    if (!manageTables) lanTables = [];
    menuRevision = null;
    ordersRev = null;
    Promise.all([loadMenuLan(), loadOrdersLan(), loadTablesLan()]).then(render);
    pollTimers.forEach(clearInterval);
    pollTimers = [setInterval(loadOrdersLan, ORDERS_POLL_MS), setInterval(loadMenuLan, MENU_POLL_MS)];
    announceSession(mode);
  }

  function logout() {
    LAN.request("POST", "/api/logout", {}).then(function () {
      orders = [];
      ordersRev = null;
      renderOrdersAll();
      $("lan-user-chip").hidden = true;
      showLogin();
    });
  }

  function initLan() {
    menu = { version: 1, restaurant: M.defaultMenu().restaurant, categories: [], items: [] };
    buildLanUi();
    render();
    LAN.request("GET", "/api/me").then(function (res) {
      if (res.ok) startSession(res.data.user, sessionMode(res.data)); else showLogin();
    });
  }

  /* ---------- Գործողություններ (script.js-ի handleAction-ից) ---------- */

  function handle(action, id, data) {
    data = data || {};
    switch (action) {
      case "item-add": openItemForm(null, data.category); break;
      case "item-edit": openItemForm(id); break;
      case "item-move": apply(M.moveItem(menu, id, Number(data.dir))); break;
      case "item-delete": {
        const item = M.getItem(menu, id);
        if (!item) return;
        askConfirm("Ջնջե՞լ ուտեստը", "«" + item.name + "»-ը կհեռացվի մենյուից։ Արդեն արված պատվերները չեն փոխվի։",
          "Այո, ջնջել", function () { apply(M.deleteItem(menu, id), "Ուտեստը ջնջվեց"); });
        break;
      }
      case "cat-add": openCategoryForm(null); break;
      case "cat-edit": openCategoryForm(id); break;
      case "cat-move": apply(M.moveCategory(menu, id, Number(data.dir))); break;
      case "cat-delete": {
        const cat = M.getCategory(menu, id);
        if (!cat) return;
        const check = M.deleteCategory(menu, id);
        if (!check.ok) { showToast(check.errors[0], "error"); return; }
        askConfirm("Ջնջե՞լ բաժինը", "«" + cat.name + "» բաժինը կհեռացվի։", "Այո, ջնջել", function () {
          apply(M.deleteCategory(menu, id), "Բաժինը ջնջվեց");
        });
        break;
      }
      case "order-move": moveOrderStatus(id, Number(data.dir)); break;
      case "orders-filter":
        ordersFilter = data.filter || "active";
        renderOrders();
        break;
      case "lan-copy": copyTableUrl(id); break;
      case "lan-rotate": rotateTable(id); break;
      case "lan-toggle": toggleTable(id); break;
      case "lan-logout": logout(); break;
    }
  }

  // Այլ ներդիրում (օր․ հյուրի էջում) տվյալները փոխվել են
  function reload(key) {
    if (LAN) return;  // LAN-ում տվյալները գալիս են սերվերից, ոչ localStorage-ից
    const before = orders.length;
    load();
    if (key === M.ORDERS_KEY && orders.length > before) {
      const last = orders[orders.length - 1];
      showToast("Նոր պատվեր #" + last.number + " · " + tableName(last));
    }
    render();
  }

  function render() {
    renderMenu();
    renderOrdersAll();
  }

  /* ---------- Իրադարձություններ ---------- */

  $("item-form").addEventListener("submit", handleItemSubmit);
  $("category-form").addEventListener("submit", handleCategorySubmit);
  $("restaurant-form").addEventListener("submit", handleRestaurantSubmit);
  $("restaurant-form").addEventListener("input", function () { restaurantDirty = true; });
  $("i-file").addEventListener("change", function () {
    processImage(this.files[0], function (data) { storeImage(data, setItemImage); });
  });
  $("i-image-clear").addEventListener("click", function () { setItemImage(""); });
  $("r-hero-file").addEventListener("change", function () {
    processImage(this.files[0], function (data) {
      storeImage(data, function (src) {
        heroImage = src;
        restaurantDirty = true;
        $("r-hero-preview").src = src;
      });
    });
  });
  $("r-hero-reset").addEventListener("click", function () {
    heroImage = M.defaultMenu().restaurant.heroImage;
    restaurantDirty = true;
    $("r-hero-preview").src = heroImage;
  });
  // Հասանելիության փոխարկիչ (checkbox)
  $("menu-items").addEventListener("change", function (event) {
    const input = event.target.closest("[data-avail]");
    if (!input) return;
    const item = M.getItem(menu, input.dataset.avail);
    const checked = input.checked;
    after(apply(M.setAvailability(menu, input.dataset.avail, checked)), function (ok) {
      if (ok) showToast("«" + item.name + "»․ " + (checked ? "հասանելի է" : "նշվեց որպես վերջացած"));
    });
  });

  if (LAN) {
    initLan();
  } else {
    const warnings = load();
    render();
    if (warnings.length) {
      showToast("Մենյուի կամ պատվերների պահպանված տվյալները վնասված էին։ Պատճենը պահվել է (…_backup_…)։", "error");
    }
  }

  window.AdminMenu = { render: render, handle: handle, reload: reload, _state: function () {
    return { menu: menu, orders: orders, user: user, menuRevision: menuRevision, lanTables: lanTables };
  } };
})();
