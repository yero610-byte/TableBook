/* =========================================================
   TableBook — ադմինի «Մենյու», «Պատվերներ» և «Խոհանոց» բաժինները
   Օգտագործում է script.js-ի օգնականները ($, escapeHtml, openModal,
   closeModal, askConfirm, showToast, settings) և menu-core.js-ը։

   ⚠ Պատվերները դեմո են․ պահվում են միայն այս բրաուզերի localStorage-ում,
   մինչև միացվի ընդհանուր սերվեր (backend)։
   ========================================================= */

(function () {
  "use strict";

  const M = window.TableBookMenu;
  const MAX_IMAGE_SIDE = 1000;          // նկարի առավելագույն կողմը (px)
  const SERVED_VISIBLE_MS = 2 * 3600e3; // խոհանոցում մատուցվածները երևում են 2 ժամ

  let menu = null;
  let orders = [];
  let editingItemId = null;    // null = նոր ուտեստ
  let editingCatId = null;     // null = նոր բաժին
  let itemImage = "";          // ձևաթղթի ընթացիկ նկարը (dataURL կամ assets/... ուղի)
  let heroImage = "";          // ռեստորանի գլխավոր նկարը (ձևաթղթում)
  let restaurantDirty = false; // պրոֆիլի ձևաթուղթը փոփոխված է, բայց չպահպանված
  let ordersFilter = "active";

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
    if (!persistMenu(result.menu)) return false;
    renderMenu();
    if (successMessage) showToast(successMessage);
    return true;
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
    if (!persistMenu(result.menu)) return;
    closeModal("item-modal");
    renderMenu();
    showToast(editingItemId ? "Ուտեստը թարմացվեց" : "Ուտեստը ավելացվեց մենյուում");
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
    if (!persistMenu(result.menu)) return;
    closeModal("category-modal");
    renderMenu();
    showToast(editingCatId ? "Բաժինը անվանափոխվեց" : "Բաժինը ավելացվեց");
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
    if (!persistMenu(result.menu)) return;
    restaurantDirty = false;
    renderMenu();
    showToast("Ռեստորանի պրոֆիլը պահպանվեց");
  }

  /* ---------- Պատվերներ ---------- */

  function tableName(order) {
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
    }
  }

  // Այլ ներդիրում (օր․ հյուրի էջում) տվյալները փոխվել են
  function reload(key) {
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
    processImage(this.files[0], setItemImage);
  });
  $("i-image-clear").addEventListener("click", function () { setItemImage(""); });
  $("r-hero-file").addEventListener("change", function () {
    processImage(this.files[0], function (data) {
      heroImage = data;
      restaurantDirty = true;
      $("r-hero-preview").src = data;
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
    if (apply(M.setAvailability(menu, input.dataset.avail, input.checked))) {
      showToast("«" + item.name + "»․ " + (input.checked ? "հասանելի է" : "նշվեց որպես վերջացած"));
    }
  });

  const warnings = load();
  render();
  if (warnings.length) {
    showToast("Մենյուի կամ պատվերների պահպանված տվյալները վնասված էին։ Պատճենը պահվել է (…_backup_…)։", "error");
  }

  window.AdminMenu = { render: render, handle: handle, reload: reload, _state: function () { return { menu: menu, orders: orders }; } };
})();
