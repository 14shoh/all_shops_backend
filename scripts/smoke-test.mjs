// Сквозная проверка API на засеянной базе (npm run seed).
// Запуск: node scripts/smoke-test.mjs [http://localhost:3000]
// Скрипт создаёт и удаляет собственные тестовые записи; запускайте его
// только на локальной/тестовой базе, не на рабочей.

const BASE = process.argv[2] || 'http://localhost:3000';
if (!/localhost|127\.0\.0\.1/.test(BASE) && !process.env.ALLOW_REMOTE) {
  console.error('Отказ: скрипт рассчитан на локальный сервер.');
  process.exit(2);
}

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, details = '') {
  if (condition) {
    passed++;
    console.log(`  ok    ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  FAIL  ${name} ${details}`);
  }
}

async function api(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function login(username, password) {
  const res = await api('POST', '/auth/login', null, { username, password });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`Не удалось войти как ${username}: ${res.status}`);
  }
  return { token: res.data.access_token, user: res.data.user };
}

const num = (v) => Number(v);

async function main() {
  console.log(`API: ${BASE}\n`);

  console.log('Авторизация');
  const admin = await login('admin', 'admin123');
  const ownerA = await login('owner_clothing', 'owner123');
  const sellerA = await login('seller_clothing', 'seller123');
  const ownerB = await login('owner_grocery', 'owner123');
  const sellerB = await login('seller_grocery', 'seller123');
  check('все тестовые учётные записи входят', true);
  const bad = await api('POST', '/auth/login', null, {
    username: 'admin',
    password: 'wrong-password',
  });
  check('неверный пароль отклоняется (401)', bad.status === 401);
  const anon = await api('GET', '/products');
  check('запрос без токена отклоняется (401)', anon.status === 401);

  const shopA = sellerA.user.shopId;
  const shopB = sellerB.user.shopId;

  console.log('\nТовары');
  const stamp = Date.now();
  const created = await api('POST', '/products', sellerA.token, {
    name: `Smoke куртка ${stamp}`,
    barcode: `SMK${stamp}`,
    category: 'Smoke',
    purchasePrice: 100,
    quantity: 10,
    size: 'M',
    shopId: shopA,
  });
  check('продавец создаёт товар', created.status === 201, JSON.stringify(created.data));
  const product = created.data;
  check('количество приходит числом, а не строкой', typeof product.quantity === 'number');

  const weighed = await api('POST', '/products', sellerB.token, {
    name: `Smoke рис ${stamp}`,
    barcode: `SMR${stamp}`,
    category: 'Smoke',
    purchasePrice: 12.5,
    quantity: 20.5,
    weight: 1,
    shopId: shopB,
  });
  check('весовой товар с дробным остатком создаётся', weighed.status === 201, JSON.stringify(weighed.data));
  check('дробный остаток сохранён без обрезания', num(weighed.data?.quantity) === 20.5);

  const listShop = await api('GET', `/products?shopId=${shopA}&limit=5`, admin.token);
  check('фильтр ?shopId= в списке товаров работает (раньше 400)', listShop.status === 200, JSON.stringify(listShop.data));
  const search = await api('GET', `/products?search=SMK${stamp}`, sellerA.token);
  check('поиск по штрихкоду находит товар', search.status === 200 && search.data.data.length === 1);
  const cats = await api('GET', `/products/categories?shopId=${shopA}`, sellerA.token);
  check('список категорий магазина', cats.status === 200 && cats.data.includes('Smoke'));

  const foreign = await api('GET', `/products/${product.id}`, sellerB.token);
  check('продавец чужого магазина не видит товар (403)', foreign.status === 403);
  const foreignOwner = await api('PATCH', `/products/${product.id}`, ownerB.token, { name: 'hack' });
  check('владелец чужого магазина не может править товар (403)', foreignOwner.status === 403);

  console.log('\nПродажи и склад');
  const saleNoTotal = await api('POST', '/sales', sellerA.token, {
    shopId: shopA,
    items: [{ productId: product.id, quantity: 2, salePrice: 150 }],
  });
  check('продажа без totalPrice проходит (раньше 400)', saleNoTotal.status === 201, JSON.stringify(saleNoTotal.data));
  check('сумма чека посчитана', num(saleNoTotal.data?.totalAmount) === 300);
  check('в ответе нет хеша пароля продавца', saleNoTotal.data?.seller && !('password' in saleNoTotal.data.seller));

  let p = await api('GET', `/products/${product.id}`, sellerA.token);
  check('остаток уменьшился 10 → 8', num(p.data.quantity) === 8, `получено ${p.data.quantity}`);

  const saleTwoLines = await api('POST', '/sales', sellerA.token, {
    shopId: shopA,
    items: [
      { productId: product.id, quantity: 5, salePrice: 150, totalPrice: 750 },
      { productId: product.id, quantity: 5, salePrice: 150, totalPrice: 750 },
    ],
  });
  check('нельзя продать больше остатка двумя строками одного товара (400)', saleTwoLines.status === 400);
  p = await api('GET', `/products/${product.id}`, sellerA.token);
  check('после отказа остаток не изменился (транзакция)', num(p.data.quantity) === 8, `получено ${p.data.quantity}`);

  const emptySale = await api('POST', '/sales', sellerA.token, { shopId: shopA, items: [] });
  check('пустой чек отклоняется (400)', emptySale.status === 400);
  const wrongShopSale = await api('POST', '/sales', sellerB.token, {
    shopId: shopA,
    items: [{ productId: product.id, quantity: 1, salePrice: 150 }],
  });
  check('продавец не может продавать в чужом магазине (403)', wrongShopSale.status === 403);

  // Параллельные чеки: суммарно просим 12 при остатке 8 — пройти должны не все
  const parallel = await Promise.all(
    Array.from({ length: 4 }, () =>
      api('POST', '/sales', sellerA.token, {
        shopId: shopA,
        items: [{ productId: product.id, quantity: 3, salePrice: 150 }],
      }),
    ),
  );
  const okCount = parallel.filter((r) => r.status === 201).length;
  p = await api('GET', `/products/${product.id}`, sellerA.token);
  check(
    'одновременные продажи не уводят остаток в минус',
    okCount === 2 && num(p.data.quantity) === 2,
    `успешных: ${okCount}, остаток: ${p.data.quantity}`,
  );

  const del = await api('DELETE', `/sales/${saleNoTotal.data.id}`, ownerA.token);
  check('владелец удаляет чек', del.status === 200, JSON.stringify(del.data));
  p = await api('GET', `/products/${product.id}`, sellerA.token);
  check('товар вернулся на склад 2 → 4 (раньше остаток портился)', num(p.data.quantity) === 4, `получено ${p.data.quantity}`);

  const fractional = await api('POST', '/sales', sellerB.token, {
    shopId: shopB,
    items: [{ productId: weighed.data.id, quantity: 1.25, salePrice: 20, totalPrice: 25 }],
  });
  check('продажа дробного количества (1.25 кг)', fractional.status === 201, JSON.stringify(fractional.data));
  p = await api('GET', `/products/${weighed.data.id}`, sellerB.token);
  check('дробный остаток 20.5 → 19.25', num(p.data.quantity) === 19.25, `получено ${p.data.quantity}`);

  const sales = await api('GET', '/sales?scope=shop&limit=10', sellerA.token);
  check('история продаж магазина', sales.status === 200 && sales.data.total >= 2);
  const ownerOther = await api('GET', `/sales?shopId=${shopB}`, ownerA.token);
  check(
    'владелец не получает продажи чужого магазина через ?shopId=',
    ownerOther.status === 200 && ownerOther.data.data.every((s) => s.shopId === shopA),
  );
  const report = await api('GET', `/sales/seller/${sellerA.user.id}/daily`, sellerA.token);
  check('продавец открывает свой дневной отчёт (раньше 403)', report.status === 200 && report.data.totalSales >= 2, JSON.stringify(report.data).slice(0, 200));
  const reportOther = await api('GET', `/sales/seller/${sellerB.user.id}/daily`, sellerA.token);
  check('чужой дневной отчёт закрыт (403)', reportOther.status === 403);
  const daily = await api('GET', `/sales/daily?shopId=${shopA}`, sellerA.token);
  check('продажи за день', daily.status === 200 && daily.data.totalSales >= 2);
  const deleted = await api('GET', `/sales/deleted/statistics?shopId=${shopA}`, ownerA.token);
  check('статистика удалённых чеков', deleted.status === 200 && deleted.data.totalDeleted >= 1);

  console.log('\nАналитика и кеш');
  const finA = await api('GET', '/analytics/financial?period=day', ownerA.token);
  const finB = await api('GET', '/analytics/financial?period=day', ownerB.token);
  check('финансы магазина А', finA.status === 200 && num(finA.data.revenue) >= 900, JSON.stringify(finA.data));
  check(
    'кеш не отдаёт магазину Б данные магазина А',
    finB.status === 200 && num(finB.data.revenue) !== num(finA.data.revenue),
    `A=${finA.data?.revenue} B=${finB.data?.revenue}`,
  );
  const sa = await api('GET', `/analytics/sales?shopId=${shopA}`, ownerA.token);
  check(
    'выручка в /analytics/sales совпадает с финансами (без задвоения)',
    sa.status === 200 && num(sa.data.totalRevenue) === num(finA.data.revenue),
    `sales=${sa.data?.totalRevenue} financial=${finA.data?.revenue}`,
  );
  const saForeign = await api('GET', `/analytics/sales?shopId=${shopB}`, ownerA.token);
  check('аналитика чужого магазина закрыта (403)', saForeign.status === 403);
  const top = await api('GET', '/analytics/top-products', ownerA.token);
  check('топ товаров', top.status === 200 && Array.isArray(top.data) && top.data.length >= 1);
  const unsold = await api('GET', '/analytics/unsold-products?days=30', ownerA.token);
  check('товары без продаж', unsold.status === 200 && Array.isArray(unsold.data));
  for (const path of ['/analytics/admin/sales?period=week', '/analytics/admin/shops?period=week', '/analytics/admin/top-products?period=week']) {
    const r = await api('GET', path, admin.token);
    check(`админ: ${path}`, r.status === 200 && Array.isArray(r.data) && r.data.length >= 1, JSON.stringify(r.data).slice(0, 160));
  }
  const adminDenied = await api('GET', '/analytics/admin/sales', ownerA.token);
  check('админская аналитика закрыта для владельца (403)', adminDenied.status === 403);

  console.log('\nСклад, расходы, долги');
  const wh = await api('GET', '/warehouse/status', ownerA.token);
  check('состояние склада', wh.status === 200 && typeof wh.data.totalValue === 'number');
  check(
    'количество по категориям — число (раньше склеивались строки)',
    wh.status === 200 && wh.data.categories.every((c) => typeof c.quantity === 'number'),
  );
  const low = await api('GET', `/warehouse/low-stock?shopId=${shopA}&threshold=5`, ownerA.token);
  check('товары с низким остатком', low.status === 200 && low.data.some((x) => x.id === product.id));
  const stats = await api('GET', `/shops/${shopA}/statistics`, ownerA.token);
  check('статистика магазина', stats.status === 200 && typeof stats.data.totalQuantity === 'number', JSON.stringify(stats.data));

  const exp = await api('POST', '/expenses', ownerA.token, { amount: 55.5, description: 'Smoke', category: 'Smoke', shopId: shopA });
  check('расход создаётся', exp.status === 201, JSON.stringify(exp.data));
  const expTotal = await api('GET', `/expenses/total?shopId=${shopA}`, ownerA.token);
  check('сумма расходов считается', expTotal.status === 200 && num(expTotal.data) >= 55.5, JSON.stringify(expTotal.data));
  const expForeign = await api('GET', `/expenses/${exp.data.id}`, ownerB.token);
  check('чужой расход закрыт (403)', expForeign.status === 403);
  await api('DELETE', `/expenses/${exp.data.id}`, ownerA.token);

  const debt = await api('POST', '/customer-debts', sellerA.token, {
    customerName: `Smoke клиент ${stamp}`,
    amount: 200,
    debtDate: new Date().toISOString().slice(0, 10),
    shopId: shopA,
  });
  check('долг клиента создаётся', debt.status === 201, JSON.stringify(debt.data));
  const listA = await api('GET', '/customer-debts', sellerA.token);
  const listB = await api('GET', '/customer-debts', sellerB.token);
  check('долг виден в своём магазине', listA.data.some((d) => d.id === debt.data.id));
  check('долг не виден в чужом магазине', !listB.data.some((d) => d.id === debt.data.id));
  const pay = await api('POST', `/customer-debts/${debt.data.id}/payment`, sellerA.token, { amount: 50 });
  check('платёж по долгу: остаток 150', (pay.status === 201 || pay.status === 200) && num(pay.data.remainingAmount) === 150, JSON.stringify(pay.data));
  const overpay = await api('POST', `/customer-debts/${debt.data.id}/payment`, sellerA.token, { amount: 500 });
  check('переплата по долгу отклоняется (400)', overpay.status === 400);
  const totalDebts = await api('GET', '/customer-debts/total', sellerA.token);
  check('общий долг клиентов считается', totalDebts.status === 200 && num(totalDebts.data) >= 150, JSON.stringify(totalDebts.data));
  await api('DELETE', `/customer-debts/${debt.data.id}`, sellerA.token);

  const sdebt = await api('POST', '/supplier-debts', ownerA.token, { supplierName: `Smoke фирма ${stamp}`, totalDebt: 1000, shopId: shopA });
  check('долг поставщику создаётся', sdebt.status === 201, JSON.stringify(sdebt.data));
  const spay = await api('POST', `/supplier-debts/${sdebt.data.id}/payment`, ownerA.token, { amount: 400 });
  check('платёж поставщику: остаток 600', num(spay.data?.remainingAmount) === 600, JSON.stringify(spay.data));
  const summary = await api('GET', '/supplier-debts/summary', ownerA.token);
  check('сводка долгов поставщикам', summary.status === 200 && num(summary.data.totalRemaining) >= 600, JSON.stringify(summary.data));
  await api('DELETE', `/supplier-debts/${sdebt.data.id}`, ownerA.token);

  console.log('\nИнвентаризация');
  const inv = await api('POST', '/inventory', ownerB.token, {
    shopId: shopB,
    notes: 'Smoke',
    items: [{ productId: weighed.data.id, expectedQuantity: 19.25, actualQuantity: 18.5 }],
  });
  check('инвентаризация с дробным количеством', inv.status === 201, JSON.stringify(inv.data).slice(0, 200));
  const invBad = await api('POST', '/inventory', ownerB.token, {
    shopId: shopB,
    items: [{ productId: product.id, expectedQuantity: 1, actualQuantity: 1 }],
  });
  check('чужой товар в инвентаризации отклоняется (400)', invBad.status === 400);
  const invDone = await api('PATCH', `/inventory/${inv.data.id}/complete`, ownerB.token);
  check('инвентаризация завершается', invDone.status === 200 && invDone.data.isCompleted === true, JSON.stringify(invDone.data).slice(0, 200));
  p = await api('GET', `/products/${weighed.data.id}`, sellerB.token);
  check('остаток обновлён по факту: 18.5', num(p.data.quantity) === 18.5, `получено ${p.data.quantity}`);
  const invReport = await api('GET', `/inventory/${inv.data.id}/report`, ownerB.token);
  check('отчёт инвентаризации: расхождение -0.75', invReport.status === 200 && num(invReport.data.totalDifference) === -0.75, JSON.stringify(invReport.data).slice(0, 200));
  const invForeign = await api('GET', `/inventory/${inv.data.id}`, ownerA.token);
  check('чужая инвентаризация закрыта (403)', invForeign.status === 403);

  console.log('\nАдмин-панель');
  for (const path of ['/shops', '/users', '/categories', '/shops/dashboard/stats', '/users/dashboard/stats', '/products/dashboard/stats', '/dashboard/recent-activity', '/dashboard/sales-chart?period=week', '/logs?page=1&limit=5']) {
    const r = await api('GET', path, admin.token);
    check(`админ: GET ${path}`, r.status === 200, `${r.status} ${JSON.stringify(r.data).slice(0, 160)}`);
  }
  const users = await api('GET', '/users', admin.token);
  check('список пользователей без хешей паролей', users.data.every((u) => !('password' in u)));
  const logs = await api('GET', '/logs?type=auth&limit=5', admin.token);
  check('входы записываются в журнал', logs.status === 200 && logs.data.logs.length >= 1);
  const settings = await api('GET', `/shop-settings/${shopA}`, admin.token);
  check('настройки магазина читаются', settings.status === 200 && typeof settings.data.enableSizes === 'boolean');
  const patched = await api('PATCH', `/shop-settings/${shopA}`, admin.token, { enableBarcode: settings.data.enableBarcode });
  check('настройки магазина сохраняются', patched.status === 200, JSON.stringify(patched.data).slice(0, 160));
  const cat = await api('POST', '/categories', admin.token, { name: `Smoke ${stamp}`, color: '#0B7A75' });
  check('категория создаётся', cat.status === 201, JSON.stringify(cat.data));
  if (cat.data?.id) await api('DELETE', `/categories/${cat.data.id}`, admin.token);
  const usersDenied = await api('GET', '/users', ownerA.token);
  check('список пользователей закрыт для владельца (403)', usersDenied.status === 403);

  console.log('\nНовые возможности');
  const refreshed = await api('POST', '/auth/refresh', sellerA.token);
  check('продление сессии выдаёт новый токен', refreshed.status === 200 && !!refreshed.data?.access_token, JSON.stringify(refreshed.data).slice(0, 120));
  const refreshAnon = await api('POST', '/auth/refresh');
  check('продление без токена отклоняется (401)', refreshAnon.status === 401);

  const foreignSettings = await api('PATCH', `/shop-settings/${shopB}`, ownerA.token, { paymentAccountNumber: '000' });
  check('владелец не может менять настройки чужого магазина (403)', foreignSettings.status === 403);
  const foreignAccount = await api('GET', `/shop-settings/${shopB}/payment-account`, sellerA.token);
  check('номер счёта чужого магазина закрыт (403)', foreignAccount.status === 403);

  // Приёмка товара с долгом поставщику
  const recvProduct = await api('POST', '/products', ownerA.token, {
    name: `Smoke приход ${stamp}`, barcode: `SMP${stamp}`, purchasePrice: 50, quantity: 2, size: 'L', shopId: shopA,
  });
  const recv = await api('POST', `/products/${recvProduct.data.id}/receive`, ownerA.token, {
    quantity: 10, purchasePrice: 60, supplierName: `Smoke поставщик ${stamp}`, paidNow: 100,
  });
  check('приёмка товара проходит', recv.status === 201, JSON.stringify(recv.data).slice(0, 200));
  check('остаток после приёмки 2 → 12', num(recv.data?.product?.quantity) === 12);
  check('закупочная цена обновилась до 60', num(recv.data?.product?.purchasePrice) === 60);
  check('долг поставщику записан: 600 − 100 = 500', num(recv.data?.supplierDebt?.remainingAmount) === 500, JSON.stringify(recv.data?.supplierDebt));
  const recvForeign = await api('POST', `/products/${recvProduct.data.id}/receive`, ownerB.token, { quantity: 1 });
  check('приёмка в чужой магазин закрыта (403)', recvForeign.status === 403);

  // История платежей поставщику
  const sid = recv.data?.supplierDebt?.id;
  await api('POST', `/supplier-debts/${sid}/payment`, ownerA.token, { amount: 200, note: 'наличными' });
  await api('POST', `/supplier-debts/${sid}/payment`, ownerA.token, { amount: 50 });
  const sp = await api('GET', `/supplier-debts/${sid}/payments`, ownerA.token);
  check(
    'история платежей поставщику: 2 записи, остаток 250',
    sp.status === 200 && sp.data.length === 2 && num(sp.data[0].remainingAfter) === 250 && sp.data[1].note === 'наличными',
    JSON.stringify(sp.data).slice(0, 240),
  );
  check('в истории указан автор платежа без пароля', sp.data?.[0]?.user?.username === 'owner_clothing' && !('password' in (sp.data?.[0]?.user ?? {})));
  const spForeign = await api('GET', `/supplier-debts/${sid}/payments`, ownerB.token);
  check('история платежей чужого магазина закрыта (403)', spForeign.status === 403);
  const zeroPay = await api('POST', `/supplier-debts/${sid}/payment`, ownerA.token, { amount: 0 });
  check('нулевой платёж отклоняется (400)', zeroPay.status === 400);
  const parallelPays = await Promise.all(
    Array.from({ length: 4 }, () => api('POST', `/supplier-debts/${sid}/payment`, ownerA.token, { amount: 100 })),
  );
  const afterPar = await api('GET', `/supplier-debts/${sid}`, ownerA.token);
  check(
    'одновременные платежи не уводят долг в минус',
    parallelPays.filter((r) => r.status === 201).length === 2 && num(afterPar.data.remainingAmount) === 50,
    `успешных: ${parallelPays.filter((r) => r.status === 201).length}, остаток: ${afterPar.data?.remainingAmount}`,
  );

  // История платежей клиента
  const cdebt = await api('POST', '/customer-debts', sellerA.token, {
    customerName: `Smoke история ${stamp}`, amount: 300, debtDate: new Date().toISOString().slice(0, 10), shopId: shopA,
  });
  await api('POST', `/customer-debts/${cdebt.data.id}/payment`, sellerA.token, { amount: 120, note: 'перевод' });
  const cp = await api('GET', `/customer-debts/${cdebt.data.id}/payments`, sellerA.token);
  check('история платежей клиента', cp.status === 200 && cp.data.length === 1 && num(cp.data[0].remainingAfter) === 180 && cp.data[0].note === 'перевод', JSON.stringify(cp.data));
  await api('DELETE', `/customer-debts/${cdebt.data.id}`, sellerA.token);

  // Возврат части чека
  const rs = await api('POST', '/sales', sellerA.token, {
    shopId: shopA,
    items: [{ productId: recvProduct.data.id, quantity: 4, salePrice: 100 }],
  });
  const itemId = rs.data?.items?.[0]?.id;
  const ret1 = await api('POST', `/sales/${rs.data.id}/return`, sellerA.token, { items: [{ saleItemId: itemId, quantity: 1 }], reason: 'брак' });
  check('частичный возврат: сумма чека 400 → 300', ret1.status === 201 && num(ret1.data?.sale?.totalAmount) === 300 && num(ret1.data?.returnedAmount) === 100, JSON.stringify(ret1.data).slice(0, 200));
  let rp = await api('GET', `/products/${recvProduct.data.id}`, ownerA.token);
  check('после возврата товар вернулся на склад: 12 − 4 + 1 = 9', num(rp.data.quantity) === 9, `получено ${rp.data.quantity}`);
  const retTooMuch = await api('POST', `/sales/${rs.data.id}/return`, sellerA.token, { items: [{ saleItemId: itemId, quantity: 5 }] });
  check('нельзя вернуть больше, чем осталось в позиции (400)', retTooMuch.status === 400);
  const retForeign = await api('POST', `/sales/${rs.data.id}/return`, ownerB.token, { items: [{ saleItemId: itemId, quantity: 1 }] });
  check('возврат по чеку чужого магазина закрыт (403)', retForeign.status === 403);
  const retAll = await api('POST', `/sales/${rs.data.id}/return`, ownerA.token, { items: [{ saleItemId: itemId, quantity: 3 }] });
  check('полный возврат удаляет чек', retAll.status === 201 && retAll.data?.fullyReturned === true && retAll.data?.sale === null);
  rp = await api('GET', `/products/${recvProduct.data.id}`, ownerA.token);
  check('после полного возврата остаток 12', num(rp.data.quantity) === 12, `получено ${rp.data.quantity}`);
  const retLog = await api('GET', '/logs?type=all&limit=20', admin.token);
  check('возвраты и приходы пишутся в журнал', retLog.data.logs.some((l) => l.action === 'sale_return') && retLog.data.logs.some((l) => l.action === 'product_receive'));
  await api('DELETE', `/supplier-debts/${sid}`, ownerA.token);
  await api('DELETE', `/products/${recvProduct.data.id}`, ownerA.token);

  // Уборка
  await api('DELETE', `/products/${product.id}`, ownerA.token);
  await api('DELETE', `/products/${weighed.data.id}`, ownerB.token);

  console.log('\nУдалённые товары в истории');
  const history = await api('GET', '/sales?scope=shop&limit=5', sellerA.token);
  check(
    'в старых чеках сохраняется название удалённого товара',
    history.status === 200 && history.data.data.some((s) => s.items.some((i) => i.product?.id === product.id)),
  );
  // Ответ аналитики кешируется на 30 секунд — уникальный адрес обходит кеш
  const topAfter = await api('GET', `/analytics/admin/top-products?period=year&limit=50&t=${stamp}`, admin.token);
  check(
    'удалённый товар остаётся в статистике продаж',
    topAfter.status === 200 && topAfter.data.some((x) => x.name === product.name),
  );

  // Продуктовый магазин может добавить штучный товар (раньше сервер требовал вес)
  const piece = await api('POST', '/products', ownerB.token, {
    name: `Smoke хлеб ${stamp}`, purchasePrice: 3, quantity: 15, shopId: shopB,
  });
  check('продуктовый магазин добавляет штучный товар без веса', piece.status === 201, JSON.stringify(piece.data).slice(0, 160));
  if (piece.data?.id) await api('DELETE', `/products/${piece.data.id}`, ownerB.token);

  console.log('\nАптека и сроки годности');
  const ownerPh = await login('owner_pharmacy', 'owner123');
  const sellerPh = await login('seller_pharmacy', 'seller123');
  const shopPh = sellerPh.user.shopId;
  const day = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const expShoe = await api('GET', '/products/expiring', sellerA.token);
  check('магазину одежды сроки годности не показываются (enabled: false)', expShoe.status === 200 && expShoe.data.enabled === false && expShoe.data.items.length === 0);
  const expPh = await api('GET', '/products/expiring', sellerPh.token);
  check('аптека: учёт сроков включён', expPh.status === 200 && expPh.data.enabled === true, JSON.stringify(expPh.data).slice(0, 200));
  check('аптека: просроченная партия Ношпы в списке', expPh.data.items?.some((i) => i.name.startsWith('Ношпа') && i.status === 'expired'));
  check('аптека: Терафлю, истекающий завтра, в списке', expPh.data.items?.some((i) => i.name.startsWith('Терафлю') && i.daysLeft === 1));
  check('аптека: свежий Витамин C (1,5 года) не в списке', !expPh.data.items?.some((i) => i.name.startsWith('Витамин')));

  // Пример: 10 Терафлю портятся завтра, привезли ещё 10 свежих
  const tf = await api('POST', '/products', ownerPh.token, {
    name: `Smoke Терафлю ${stamp}`, barcode: `SMT${stamp}`, purchasePrice: 30, quantity: 10, shopId: shopPh, expiresAt: day(1),
  });
  check('товар со сроком годности создаётся', tf.status === 201, JSON.stringify(tf.data).slice(0, 160));
  const tfRecv = await api('POST', `/products/${tf.data.id}/receive`, ownerPh.token, { quantity: 10, expiresAt: day(365) });
  check('приход свежей партии', tfRecv.status === 201 && num(tfRecv.data?.product?.quantity) === 20);
  let batches = await api('GET', `/products/${tf.data.id}/batches`, sellerPh.token);
  check('у товара две партии с разными сроками', batches.data?.batches?.length === 2 && batches.data.batches[0].expiresAt === day(1), JSON.stringify(batches.data));
  const listPh = await api('GET', `/products?search=SMT${stamp}`, sellerPh.token);
  check('в списке товаров виден ближайший срок', listPh.data?.data?.[0]?.nearestExpiresAt === day(1), JSON.stringify(listPh.data?.data?.[0]?.nearestExpiresAt));

  const tfSale = await api('POST', '/sales', sellerPh.token, {
    shopId: shopPh, items: [{ productId: tf.data.id, quantity: 12, salePrice: 45 }],
  });
  check('продажа 12 шт.', tfSale.status === 201, JSON.stringify(tfSale.data).slice(0, 160));
  batches = await api('GET', `/products/${tf.data.id}/batches`, sellerPh.token);
  check(
    'сначала продана партия, которая испортится завтра (FEFO): осталась только свежая, 8 шт.',
    batches.data?.batches?.length === 1 && batches.data.batches[0].quantity === 8 && batches.data.batches[0].expiresAt === day(365),
    JSON.stringify(batches.data?.batches),
  );

  const tfRet = await api('POST', `/sales/${tfSale.data.id}/return`, sellerPh.token, {
    items: [{ saleItemId: tfSale.data.items[0].id, quantity: 3 }],
  });
  check('возврат 3 шт.', tfRet.status === 201);
  batches = await api('GET', `/products/${tf.data.id}/batches`, sellerPh.token);
  const tomorrowBatch = batches.data?.batches?.find((b) => b.expiresAt === day(1));
  const freshBatch = batches.data?.batches?.find((b) => b.expiresAt === day(365));
  check(
    'возврат вернулся в свои партии: свежая 10, завтрашняя 1',
    freshBatch?.quantity === 10 && tomorrowBatch?.quantity === 1,
    JSON.stringify(batches.data?.batches),
  );

  // Просроченное не продаётся, пока есть годное
  const old = await api('POST', '/products', ownerPh.token, {
    name: `Smoke просрочка ${stamp}`, purchasePrice: 10, quantity: 5, shopId: shopPh, expiresAt: day(-2),
  });
  await api('POST', `/products/${old.data.id}/receive`, ownerPh.token, { quantity: 5, expiresAt: day(100) });
  await api('POST', '/sales', sellerPh.token, { shopId: shopPh, items: [{ productId: old.data.id, quantity: 3, salePrice: 15 }] });
  batches = await api('GET', `/products/${old.data.id}/batches`, sellerPh.token);
  const expiredB = batches.data?.batches?.find((b) => b.expiresAt === day(-2));
  check(
    'при продаже просроченная партия не тронута, взяты годные',
    expiredB?.quantity === 5 && batches.data.batches.find((b) => b.expiresAt === day(100))?.quantity === 2,
    JSON.stringify(batches.data?.batches),
  );

  const exp2 = await api('GET', '/products/expiring', ownerPh.token);
  const oldItem = exp2.data.items.find((i) => i.batchId === expiredB?.id);
  check('просроченная партия видна владельцу со статусом expired', oldItem?.status === 'expired' && oldItem?.daysLeft === -2);
  const wo = await api('POST', `/products/batches/${expiredB?.id}/write-off`, sellerPh.token, { reason: 'просрочено' });
  check('продавец списывает просроченную партию', (wo.status === 201 || wo.status === 200) && num(wo.data?.quantity) === 2, JSON.stringify(wo.data));
  const exp3 = await api('GET', '/products/expiring', ownerPh.token);
  check('после списания партии нет в списке', !exp3.data.items.some((i) => i.batchId === expiredB?.id));
  const woForeign = await api('POST', `/products/batches/${freshBatch?.id}/write-off`, sellerA.token, {});
  check('чужую партию списать нельзя (403)', woForeign.status === 403);

  const qtyFix = await api('PATCH', `/products/${tf.data.id}/quantity`, ownerPh.token, { quantity: 4 });
  batches = await api('GET', `/products/${tf.data.id}/batches`, ownerPh.token);
  const inBatches = (batches.data?.batches ?? []).reduce((s, b) => s + b.quantity, 0);
  check('ручная правка остатка приводит партии в соответствие', qtyFix.status === 200 && inBatches <= 4 && !batches.data.batches.some((b) => b.expiresAt === day(1)), JSON.stringify(batches.data?.batches));

  const newPh = await api('POST', '/shops', admin.token, { name: `Smoke аптека ${stamp}`, type: 'pharmacy' });
  const newPhSettings = await api('GET', `/shop-settings/${newPh.data.id}`, admin.token);
  check('новая аптека: учёт сроков включён автоматически', newPh.status === 201 && newPhSettings.data?.enableExpiry === true, JSON.stringify(newPhSettings.data).slice(0, 160));
  const warn = await api('PATCH', `/shop-settings/${shopPh}`, ownerPh.token, { expiryWarnDays: 60 });
  check('владелец меняет срок предупреждения', warn.status === 200 && warn.data.expiryWarnDays === 60);
  await api('PATCH', `/shop-settings/${shopPh}`, ownerPh.token, { expiryWarnDays: 30 });
  await api('DELETE', `/shops/${newPh.data.id}`, admin.token);
  await api('DELETE', `/products/${tf.data.id}`, ownerPh.token);
  await api('DELETE', `/products/${old.data.id}`, ownerPh.token);

  // Последней, потому что после неё вход с этого адреса заблокирован на минуту
  console.log('\nОграничение попыток входа');
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await api('POST', '/auth/login', null, { username: `nobody_${stamp}`, password: 'wrong' });
    limited = r.status === 429;
  }
  check('перебор пароля упирается в лимит (429)', limited);

  console.log(`\nИтог: ${passed} пройдено, ${failed} не пройдено`);
  if (failed > 0) {
    console.log('Не пройдено:\n  - ' + failures.join('\n  - '));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nСкрипт прерван:', err);
  process.exit(1);
});
