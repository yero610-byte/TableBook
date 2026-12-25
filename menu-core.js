/* =========================================================
   TableBook — մենյու, զամբյուղ և պատվերներ (առանց DOM-ի)
   ---------------------------------------------------------
   Օգտագործվում է և՛ հյուրի էջում (menu.html), և՛ ադմինում։
   ԴԵՄՈ․ պատվերները պահվում են այս բրաուզերի localStorage-ում,
   մինչև ընդհանուր սերվերի (backend) միացումը։
   ========================================================= */

(function (root) {
  "use strict";

  const Core = root.TableBookCore;

  const MENU_KEY = "tablebook_menu";
  const ORDERS_KEY = "tablebook_orders";
  const MENU_VERSION = 1;
  const MAX_PRICE = 10000000;
  const MAX_IMAGE_CHARS = 700000; // ~500 ԿԲ նկար (data URL)

  const ALLERGENS = {
    gluten: "Սնձան (գլյուտեն)",
    dairy: "Կաթնամթերք",
    eggs: "Ձու",
    nuts: "Ընկույզ",
    peanuts: "Գետնանուշ",
    fish: "Ձուկ",
    shellfish: "Ծովամթերք",
    soy: "Սոյա",
    sesame: "Քունջութ",
    celery: "Նեխուր",
    mustard: "Մանանեխ",
    sulphites: "Սուլֆիտներ"
  };

  const ORDER_STATUSES = ["new", "preparing", "ready", "served"];
  const ORDER_STATUS_LABELS = {
    new: "Նոր",
    preparing: "Պատրաստվում է",
    ready: "Պատրաստ է",
    served: "Մատուցված"
  };

  /* ---------- Օգնականներ ---------- */

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function clean(value, max) {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
  }

  function generateId(prefix) {
    return (prefix || "") + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // 12900 → "12 900 ֏"
  function formatAMD(amount) {
    const n = Math.round(Number(amount) || 0);
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0") + "\u00A0֏";
  }

  function backupKey(key) {
    return key + "_backup_" + new Date().toISOString().replace(/[:.]/g, "-");
  }

  /* ---------- Դեմո մենյու ---------- */

  function demoItem(id, categoryId, order, name, description, price, image, ingredients, allergens, portion) {
    return { id: id, categoryId: categoryId, order: order, name: name, description: description, price: price,
      image: "assets/menu/" + image + ".jpg", ingredients: ingredients, allergens: allergens, portion: portion, available: true };
  }

  function defaultMenu() {
    return {
      version: MENU_VERSION,
      restaurant: {
        name: "TableBook",
        tagline: "Fine dining · Հայկական խոհանոց",
        welcome: "Բարի գալուստ։ Սեզոնային բաղադրիչներ, հայկական ավանդույթներ և նրբագեղ մատուցում՝ ձեր սեղանին։",
        heroImage: "assets/menu/hero.jpg"
      },
      categories: [
        { id: "starters", name: "Նախուտեստներ", order: 1 },
        { id: "salads", name: "Աղցաններ", order: 2 },
        { id: "mains", name: "Տաք ուտեստներ", order: 3 },
        { id: "desserts", name: "Աղանդեր", order: 4 },
        { id: "drinks", name: "Ըմպելիքներ", order: 5 }
      ],
      items: [
        demoItem("bruschetta", "starters", 1, "Բրուսկետա լոլիկով և ռեհանով", "Թթխմորով հաց, հասած լոլիկ, թարմ ռեհան և ձիթապտղի յուղ",
          3800, "bruschetta", "Թթխմորով հաց, լոլիկ, ռեհան, սխտոր, ձիթապտղի յուղ, բալզամիկ քացախ", ["gluten"], "4 կտոր"),
        demoItem("tataki", "starters", 2, "Տավարի տատակի", "Թեթև տապակած տավարի սուկի, կոճապղպեղով սոուս և կանաչիներ",
          7900, "tataki", "Տավարի սուկի, սոյայի սոուս, կոճապղպեղ, չիլի, կանաչ սոխ, քունջութ", ["soy", "sesame"], "180 գ"),
        demoItem("halloumi", "starters", 3, "Գրիլ հալումի և լավաշ", "Գրիլ արված պանիր, սխտորային մածուն և տաք լավաշ",
          4900, "grilled-starter", "Հալումի պանիր, մածուն, սխտոր, անանուխ, լավաշ", ["dairy", "gluten"], "200 գ"),
        demoItem("berry-salad", "salads", 1, "Ամառային աղցան հատապտուղներով", "Ելակ, հապալաս, ֆետա, սպանախ և մեղրային սոուս",
          4600, "berry-salad", "Սպանախ, ելակ, հապալաս, ֆետա, ընկույզ, մեղր, կիտրոն", ["dairy", "nuts"], "250 գ"),
        demoItem("caesar", "salads", 2, "Կեսար հավով", "Ռոմեն, պարմեզան, տնական սուխարիկ և Կեսար սոուս",
          4800, "caesar", "Ռոմեն հազար, հավի կրծքամիս, պարմեզան, սուխարիկ, ձու, անչոուս, սխտոր", ["gluten", "dairy", "eggs", "fish"], "280 գ"),
        demoItem("garden-salad", "salads", 3, "Այգու կանաչ աղցան", "Սեզոնային կանաչիներ, ուտելի ծաղիկներ և կիտրոնային սոուս",
          4200, "garden-salad", "Կանաչիներ, ոլոռ, լոբի, բողկ, ուտելի ծաղիկներ, մանանեխով սոուս", ["mustard"], "240 գ"),
        demoItem("khorovats", "mains", 1, "Խորոված ասորտի", "Խոզի, գառան և հավի խորոված, գրիլ բանջարեղեն և լավաշ",
          12900, "khorovats", "Խոզի միս, գառան միս, հավ, սմբուկ, պղպեղ, լոլիկ, սոխ, լավաշ", ["gluten"], "550 գ · 2 անձի համար"),
        demoItem("salmon", "mains", 2, "Սաղմոն կիտրոնային կարագով", "Սաղմոնի ֆիլե, սպանախ, կիտրոն և կարագային սոուս",
          11500, "salmon", "Սաղմոն, սպանախ, կիտրոն, կարագ, սխտոր, թարխուն", ["fish", "dairy"], "220 գ"),
        demoItem("ribeye", "mains", 3, "Ռիբայ սթեյք", "Չորացված տավարի ռիբայ, ռոզմարին և պղպեղային սոուս",
          18900, "steak", "Տավարի ռիբայ, ռոզմարին, սխտոր, սև պղպեղ, սերուցք", ["dairy"], "300 գ"),
        demoItem("pork-chop", "mains", 4, "Խոզի չալաղաջ", "Մարինացված խոզի կոտլետ, տապակած կարտոֆիլ և բրոկոլի",
          8900, "pork-chop", "Խոզի կոտլետ, կարտոֆիլ, բրոկոլի, սոխ, համեմունքներ", [], "350 գ"),
        demoItem("raspberry-cake", "desserts", 1, "Ազնվամորու տորթ", "Վանիլային բիսկվիտ, մասկարպոնե և թարմ ազնվամորի",
          3400, "raspberry-cake", "Ալյուր, ձու, մասկարպոնե, սերուցք, ազնվամորի, վանիլ", ["gluten", "dairy", "eggs"], "1 կտոր"),
        demoItem("chocolate-cake", "desserts", 2, "Շոկոլադե տորթ", "Դառը շոկոլադ, գանաշ և աղի կարամել",
          3600, "chocolate-cake", "Դառը շոկոլադ, կակաո, կարագ, ձու, ալյուր, կարամել", ["gluten", "dairy", "eggs"], "1 կտոր"),
        demoItem("panna-cotta", "desserts", 3, "Պաննա կոտա ելակով", "Սերուցքային պաննա կոտա և ելակի կոմպոտ",
          2900, "panna-cotta", "Սերուցք, վանիլ, ժելատին, ելակ, շաքար", ["dairy"], "150 գ"),
        demoItem("ice-cream", "desserts", 4, "Վանիլային պաղպաղակ", "Տնական պաղպաղակ, տաք կարամել և վաֆլի",
          2600, "ice-cream", "Կաթ, սերուցք, ձու, վանիլ, կարամել, վաֆլի", ["dairy", "eggs", "gluten"], "2 գնդիկ"),
        demoItem("red-wine", "drinks", 1, "Արենի կարմիր գինի", "Չոր կարմիր գինի հայկական Արենի խաղողից, բաժակով",
          3500, "red-wine", "Արենի խաղող", ["sulphites"], "150 մլ"),
        demoItem("cocktail", "drinks", 2, "Հեղինակային կոկտեյլ", "Ծիրանի օղի, մեղր, կիտրոն և ռոզմարին",
          4500, "cocktail", "Ծիրանի օղի, մեղր, կիտրոն, ռոզմարին, սառույց", [], "200 մլ"),
        demoItem("brandy", "drinks", 3, "Հայկական կոնյակ, 10 տարի", "Հնեցված կոնյակ՝ սառույցով կամ առանց",
          5200, "brandy", "Կոնյակ", [], "50 մլ"),
        demoItem("cappuccino", "drinks", 4, "Կապուչինո", "Էսպրեսո և թավշյա կաթնափրփուր",
          1600, "coffee", "Էսպրեսո, կաթ", ["dairy"], "250 մլ"),
        demoItem("lemonade", "drinks", 5, "Ելակի լիմոնադ", "Թարմ ելակ, լայմ, անանուխ և գազավորված ջուր",
          2200, "lemonade", "Ելակ, լայմ, անանուխ, շաքար, գազավորված ջուր", [], "400 մլ")
      ]
    };
  }

  /* ---------- Ստուգում և վերականգնում ---------- */

  function isImage(value) {
    // data URL (դեմո), assets/... (դեմո լուսանկարներ) կամ media/<hash> (LAN սերվերում վերբեռնված)
    return typeof value === "string" && value.length <= MAX_IMAGE_CHARS && value.indexOf("..") === -1 &&
      (/^data:image\/(jpeg|png|webp);base64,/.test(value) || /^assets\/[\w\-./]+\.(jpe?g|png|webp)$/.test(value) ||
        /^media\/[0-9a-f]{64}\.(jpg|png|webp)$/.test(value));
  }

  function normalizeMenu(raw) {
    const base = defaultMenu();
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : base;
    const r = src.restaurant && typeof src.restaurant === "object" ? src.restaurant : base.restaurant;
    const out = {
      version: MENU_VERSION,
      restaurant: {
        name: clean(r.name, 60) || base.restaurant.name,
        tagline: clean(r.tagline, 80),
        welcome: clean(r.welcome, 300),
        heroImage: isImage(r.heroImage) ? r.heroImage : base.restaurant.heroImage
      },
      categories: [],
      items: []
    };

    const catIds = {};
    (Array.isArray(src.categories) ? src.categories : base.categories).forEach(function (c) {
      if (!c || typeof c !== "object") return;
      const id = clean(c.id, 60);
      const name = clean(c.name, 40);
      if (!id || !name || catIds[id]) return;
      catIds[id] = true;
      out.categories.push({ id: id, name: name, order: Number(c.order) || 0 });
    });
    if (out.categories.length === 0) out.categories = clone(base.categories);
    out.categories.sort(function (a, b) { return a.order - b.order; });
    out.categories.forEach(function (c, i) { c.order = i + 1; catIds[c.id] = true; });

    const itemIds = {};
    (Array.isArray(src.items) ? src.items : []).forEach(function (it) {
      if (!it || typeof it !== "object") return;
      const id = clean(it.id, 60);
      const name = clean(it.name, 80);
      if (!id || !name || itemIds[id]) return;
      itemIds[id] = true;
      const price = Math.round(Number(it.price));
      out.items.push({
        id: id,
        categoryId: catIds[it.categoryId] ? it.categoryId : out.categories[0].id,
        order: Number(it.order) || 0,
        name: name,
        description: clean(it.description, 300),
        price: Number.isFinite(price) ? Math.max(0, Math.min(MAX_PRICE, price)) : 0,
        image: isImage(it.image) ? it.image : "",
        ingredients: clean(it.ingredients, 300),
        allergens: (Array.isArray(it.allergens) ? it.allergens : []).filter(function (a, i, arr) {
          return ALLERGENS[a] && arr.indexOf(a) === i;
        }),
        portion: clean(it.portion, 40),
        available: it.available !== false
      });
    });
    renumberItems(out);
    return out;
  }

  // Յուրաքանչյուր բաժնում ուտեստների հերթականությունը՝ 1, 2, 3...
  function renumberItems(menu) {
    menu.categories.forEach(function (c) {
      itemsInCategory(menu, c.id).forEach(function (it, i) { it.order = i + 1; });
    });
  }

  function loadMenu(storage) {
    const raw = storage.getItem(MENU_KEY);
    if (!raw) return { menu: defaultMenu(), created: true, warnings: [] };
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { menu: normalizeMenu(parsed), created: false, warnings: [] };
    }
    storage.setItem(backupKey(MENU_KEY), raw);
    return { menu: defaultMenu(), created: true, warnings: ["menu-corrupt"] };
  }

  function saveMenu(storage, menu) {
    storage.setItem(MENU_KEY, JSON.stringify(menu));
  }

  /* ---------- Մենյուի կառավարում ---------- */

  function getCategory(menu, id) {
    return menu.categories.find(function (c) { return c.id === id; });
  }

  function getItem(menu, id) {
    return menu.items.find(function (it) { return it.id === id; });
  }

  function itemsInCategory(menu, categoryId) {
    return menu.items.filter(function (it) { return it.categoryId === categoryId; })
      .sort(function (a, b) { return a.order - b.order; });
  }

  function saveCategory(menu, name, existingId) {
    const n = clean(name, 200);
    const errors = [];
    if (!n) errors.push("Մուտքագրեք բաժնի անունը։");
    else if (n.length > 40) errors.push("Բաժնի անունը պետք է լինի առավելագույնը 40 նիշ։");
    else if (menu.categories.some(function (c) { return c.id !== existingId && c.name.toLowerCase() === n.toLowerCase(); })) {
      errors.push("«" + n + "» բաժինն արդեն կա։");
    }
    if (existingId && !getCategory(menu, existingId)) errors.push("Բաժինը չի գտնվել։");
    if (errors.length) return { ok: false, errors: errors, menu: menu };
    const next = clone(menu);
    let id = existingId;
    if (existingId) getCategory(next, existingId).name = n;
    else {
      id = generateId("c");
      next.categories.push({ id: id, name: n, order: next.categories.length + 1 });
    }
    return { ok: true, errors: [], menu: next, id: id };
  }

  function deleteCategory(menu, id) {
    const cat = getCategory(menu, id);
    if (!cat) return { ok: false, errors: ["Բաժինը չի գտնվել։"], menu: menu };
    const count = itemsInCategory(menu, id).length;
    if (count > 0) {
      return { ok: false, menu: menu, errors: ["«" + cat.name + "» բաժինը չի կարելի ջնջել․ այնտեղ կա " + count +
        " ուտեստ։ Նախ տեղափոխեք կամ ջնջեք դրանք։"] };
    }
    if (menu.categories.length === 1) return { ok: false, errors: ["Պետք է մնա առնվազն մեկ բաժին։"], menu: menu };
    const next = clone(menu);
    next.categories = next.categories.filter(function (c) { return c.id !== id; });
    next.categories.forEach(function (c, i) { c.order = i + 1; });
    return { ok: true, errors: [], menu: next };
  }

  // direction = -1 (վեր) կամ 1 (վար)
  function moveCategory(menu, id, direction) {
    const next = clone(menu);
    const list = next.categories;
    const i = list.findIndex(function (c) { return c.id === id; });
    const j = i + direction;
    if (i < 0 || j < 0 || j >= list.length) return { ok: false, menu: menu };
    const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    list.forEach(function (c, k) { c.order = k + 1; });
    return { ok: true, menu: next };
  }

  function validateItem(menu, input) {
    const errors = [];
    const name = clean(input.name, 200);
    const price = Number(input.price);
    if (!name) errors.push("Մուտքագրեք ուտեստի անունը։");
    else if (name.length > 80) errors.push("Անունը պետք է լինի առավելագույնը 80 նիշ։");
    if (!getCategory(menu, input.categoryId)) errors.push("Ընտրեք բաժինը։");
    if (!Number.isInteger(price) || price < 0 || price > MAX_PRICE) {
      errors.push("Գինը պետք է լինի ամբողջ թիվ դրամով (0–" + formatAMD(MAX_PRICE) + ")։");
    }
    if (clean(input.description, 1000).length > 300) errors.push("Նկարագրությունը պետք է լինի առավելագույնը 300 նիշ։");
    if (clean(input.ingredients, 1000).length > 300) errors.push("Բաղադրությունը պետք է լինի առավելագույնը 300 նիշ։");
    if (input.image && !isImage(input.image)) errors.push("Նկարը չափազանց մեծ է կամ սխալ ձևաչափի է (JPEG, PNG, WebP)։");
    return errors;
  }

  function saveItem(menu, input, existingId) {
    const errors = validateItem(menu, input);
    if (existingId && !getItem(menu, existingId)) errors.push("Ուտեստը չի գտնվել։");
    if (errors.length) return { ok: false, errors: errors, menu: menu };
    const next = clone(menu);
    const fields = {
      name: clean(input.name, 80),
      categoryId: input.categoryId,
      price: Number(input.price),
      description: clean(input.description, 300),
      ingredients: clean(input.ingredients, 300),
      allergens: (input.allergens || []).filter(function (a, i, arr) { return ALLERGENS[a] && arr.indexOf(a) === i; }),
      portion: clean(input.portion, 40),
      image: input.image || "",
      available: input.available !== false
    };
    let id = existingId;
    if (existingId) {
      const item = getItem(next, existingId);
      const moved = item.categoryId !== fields.categoryId;
      Object.assign(item, fields);
      if (moved) item.order = itemsInCategory(next, fields.categoryId).length + 1;
    } else {
      id = generateId("m");
      next.items.push(Object.assign({ id: id, order: itemsInCategory(next, fields.categoryId).length + 1 }, fields));
    }
    renumberItems(next);
    return { ok: true, errors: [], menu: next, id: id };
  }

  function deleteItem(menu, id) {
    if (!getItem(menu, id)) return { ok: false, errors: ["Ուտեստը չի գտնվել։"], menu: menu };
    const next = clone(menu);
    next.items = next.items.filter(function (it) { return it.id !== id; });
    renumberItems(next);
    return { ok: true, errors: [], menu: next };
  }

  function moveItem(menu, id, direction) {
    const item = getItem(menu, id);
    if (!item) return { ok: false, menu: menu };
    const next = clone(menu);
    const list = itemsInCategory(next, item.categoryId);
    const i = list.findIndex(function (it) { return it.id === id; });
    const j = i + direction;
    if (j < 0 || j >= list.length) return { ok: false, menu: menu };
    const a = list[i].order; list[i].order = list[j].order; list[j].order = a;
    renumberItems(next);
    return { ok: true, menu: next };
  }

  function setAvailability(menu, id, available) {
    if (!getItem(menu, id)) return { ok: false, menu: menu };
    const next = clone(menu);
    getItem(next, id).available = !!available;
    return { ok: true, menu: next };
  }

  function saveRestaurant(menu, input) {
    const errors = [];
    if (!clean(input.name, 200)) errors.push("Մուտքագրեք ռեստորանի անունը։");
    if (input.heroImage && !isImage(input.heroImage)) errors.push("Գլխավոր նկարը չափազանց մեծ է կամ սխալ ձևաչափի է։");
    if (errors.length) return { ok: false, errors: errors, menu: menu };
    const next = clone(menu);
    next.restaurant = {
      name: clean(input.name, 60),
      tagline: clean(input.tagline, 80),
      welcome: clean(input.welcome, 300),
      heroImage: input.heroImage || defaultMenu().restaurant.heroImage
    };
    return { ok: true, errors: [], menu: next };
  }

  /* ---------- Զամբյուղ ---------- */
  // cart = [{ itemId, qty, note }] — նույն ուտեստը տարբեր նշումով առանձին տող է

  function addToCart(cart, itemId, qty, note) {
    const next = clone(cart || []);
    const n = Math.max(1, Math.min(50, Math.round(Number(qty) || 1)));
    const text = clean(note, 200);
    const line = next.find(function (l) { return l.itemId === itemId && l.note === text; });
    if (line) line.qty = Math.min(50, line.qty + n);
    else next.push({ itemId: itemId, qty: n, note: text });
    return next;
  }

  // qty = 0 → տողը հեռացվում է
  function setCartQty(cart, index, qty) {
    const next = clone(cart || []);
    if (!next[index]) return next;
    const n = Math.round(Number(qty) || 0);
    if (n <= 0) next.splice(index, 1);
    else next[index].qty = Math.min(50, n);
    return next;
  }

  function cartSummary(cart, menu) {
    const lines = [];
    const unavailable = [];
    let count = 0, total = 0;
    (cart || []).forEach(function (l, index) {
      const item = getItem(menu, l.itemId);
      if (!item || !item.available) {
        unavailable.push({ index: index, itemId: l.itemId, name: item ? item.name : l.itemId });
        return;
      }
      const lineTotal = item.price * l.qty;
      lines.push({ index: index, item: item, qty: l.qty, note: l.note, lineTotal: lineTotal });
      count += l.qty;
      total += lineTotal;
    });
    return { lines: lines, unavailable: unavailable, count: count, total: total };
  }

  /* ---------- Պատվերներ (ԴԵՄՈ) ---------- */

  function loadOrders(storage) {
    const raw = storage.getItem(ORDERS_KEY);
    if (!raw) return { orders: [], warnings: [] };
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    if (Array.isArray(parsed)) {
      return { orders: parsed.filter(function (o) { return o && typeof o === "object" && Array.isArray(o.items); }), warnings: [] };
    }
    storage.setItem(backupKey(ORDERS_KEY), raw);
    return { orders: [], warnings: ["orders-corrupt"] };
  }

  function saveOrders(storage, orders) {
    storage.setItem(ORDERS_KEY, JSON.stringify(orders));
  }

  // Ստեղծում է պատվեր․ գներն ու անունները պահվում են պատվերի պահին (snapshot)
  // ctx = { settings, menu, orders, now }
  function createOrder(input, ctx) {
    const errors = [];
    const table = Core.getTable(ctx.settings, input.tableId);
    if (!table || table.deleted || !table.active) errors.push("Ընտրեք ձեր սեղանի համարը։");
    const summary = cartSummary(input.cart, ctx.menu);
    if (summary.unavailable.length) {
      errors.push("Որոշ ուտեստներ այլևս հասանելի չեն․ " + summary.unavailable.map(function (u) { return u.name; }).join(", ") + "։");
    }
    if (summary.lines.length === 0) errors.push("Զամբյուղը դատարկ է։");
    if (errors.length) return { ok: false, errors: errors };

    const orders = ctx.orders || [];
    const number = orders.reduce(function (m, o) { return Math.max(m, Number(o.number) || 0); }, 0) + 1;
    const stamp = ctx.now || new Date().toISOString();
    const order = {
      id: generateId("o"),
      number: number,
      tableId: table.id,
      tableName: table.name,
      items: summary.lines.map(function (l) {
        return { itemId: l.item.id, name: l.item.name, price: l.item.price, qty: l.qty, note: l.note };
      }),
      note: clean(input.note, 300),
      total: summary.total,
      status: "new",
      createdAt: stamp,
      updatedAt: stamp,
      demo: true
    };
    return { ok: true, errors: [], order: order };
  }

  function orderTotal(order) {
    return order.items.reduce(function (s, it) { return s + it.price * it.qty; }, 0);
  }

  function nextStatus(status) {
    const i = ORDER_STATUSES.indexOf(status);
    return i >= 0 && i < ORDER_STATUSES.length - 1 ? ORDER_STATUSES[i + 1] : null;
  }

  function prevStatus(status) {
    const i = ORDER_STATUSES.indexOf(status);
    return i > 0 ? ORDER_STATUSES[i - 1] : null;
  }

  // Փոխում է կարգավիճակը մեկ քայլով առաջ (+1) կամ հետ (-1)
  function moveOrder(order, direction, stamp) {
    const target = direction > 0 ? nextStatus(order.status) : prevStatus(order.status);
    if (!target) return false;
    order.status = target;
    order.updatedAt = stamp || new Date().toISOString();
    return true;
  }

  // ?table=5 → 5 (միայն ակտիվ սեղանի դեպքում)
  function tableFromQuery(search, settings) {
    const match = /[?&]table=(\d{1,4})(?:&|$)/.exec(search || "");
    if (!match) return null;
    const table = Core.getTable(settings, Number(match[1]));
    return table && table.active && !table.deleted ? table.id : null;
  }

  const api = {
    MENU_KEY: MENU_KEY,
    ORDERS_KEY: ORDERS_KEY,
    ALLERGENS: ALLERGENS,
    ORDER_STATUSES: ORDER_STATUSES,
    ORDER_STATUS_LABELS: ORDER_STATUS_LABELS,
    MAX_IMAGE_CHARS: MAX_IMAGE_CHARS,
    formatAMD: formatAMD,
    defaultMenu: defaultMenu,
    normalizeMenu: normalizeMenu,
    loadMenu: loadMenu,
    saveMenu: saveMenu,
    isImage: isImage,
    getCategory: getCategory,
    getItem: getItem,
    itemsInCategory: itemsInCategory,
    saveCategory: saveCategory,
    deleteCategory: deleteCategory,
    moveCategory: moveCategory,
    validateItem: validateItem,
    saveItem: saveItem,
    deleteItem: deleteItem,
    moveItem: moveItem,
    setAvailability: setAvailability,
    saveRestaurant: saveRestaurant,
    addToCart: addToCart,
    setCartQty: setCartQty,
    cartSummary: cartSummary,
    loadOrders: loadOrders,
    saveOrders: saveOrders,
    createOrder: createOrder,
    orderTotal: orderTotal,
    nextStatus: nextStatus,
    prevStatus: prevStatus,
    moveOrder: moveOrder,
    tableFromQuery: tableFromQuery
  };

  root.TableBookMenu = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
