import { EntityManager } from 'typeorm';
import { Product } from './entities/product.entity';
import { ProductBatch } from './entities/product-batch.entity';
import { SaleItemBatch } from '../sales/entities/sale-item-batch.entity';
import { round2 } from '../common/utils/shop-access';

/**
 * Работа с партиями товара. Все функции вызываются внутри транзакции
 * (получают её EntityManager), строки партий блокируются FOR UPDATE.
 *
 * Правила:
 *  - products.quantity — общий остаток; партии — его часть со сроками.
 *    Остаток минус сумма партий — «без партии» (старые товары, товары без срока).
 *  - Продажа берёт сначала годные партии с ближайшим сроком (FEFO),
 *    затем товар без партии, и только в последнюю очередь просроченные.
 *  - Недостача при инвентаризации списывается сначала с просроченных партий.
 */

const EPS = 1e-6;

/** Сегодняшняя дата по часам сервера в формате YYYY-MM-DD. */
export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isExpired(batch: ProductBatch, today: string): boolean {
  return batch.expiresAt !== null && batch.expiresAt < today;
}

/** Партии товара с остатком, по возрастанию срока (без срока — в конце). */
async function lockedBatches(manager: EntityManager, productId: number): Promise<ProductBatch[]> {
  return manager
    .getRepository(ProductBatch)
    .createQueryBuilder('b')
    .setLock('pessimistic_write')
    .where('b.productId = :productId', { productId })
    .andWhere('b.quantity > 0')
    .orderBy('CASE WHEN b.expiresAt IS NULL THEN 1 ELSE 0 END', 'ASC')
    .addOrderBy('b.expiresAt', 'ASC')
    .addOrderBy('b.id', 'ASC')
    .getMany();
}

/** Новая партия (приход или создание товара со сроком). */
export async function addBatch(
  manager: EntityManager,
  data: {
    productId: number;
    shopId: number;
    quantity: number;
    expiresAt?: string | null;
    purchasePrice?: number | null;
  },
): Promise<ProductBatch> {
  return manager.save(
    manager.create(ProductBatch, {
      productId: data.productId,
      shopId: data.shopId,
      quantity: round2(data.quantity),
      initialQuantity: round2(data.quantity),
      expiresAt: data.expiresAt ?? null,
      purchasePrice: data.purchasePrice ?? null,
    }),
  );
}

/**
 * Продажа одной позиции: уменьшает общий остаток товара, списывает
 * количество с партий по FEFO и запоминает, из какой партии сколько взято.
 * Строка товара должна быть уже заблокирована вызывающим кодом.
 */
export async function consumeForSale(
  manager: EntityManager,
  productId: number,
  quantity: number,
  saleItemId: number,
): Promise<void> {
  const qty = Number(quantity);
  if (qty <= EPS) return;

  const product = await manager.findOneOrFail(Product, { where: { id: productId } });
  const batches = await lockedBatches(manager, productId);
  const batchSum = batches.reduce((s, b) => s + Number(b.quantity), 0);
  let unbatched = Math.max(0, round2(Number(product.quantity) - batchSum));

  const today = todayIso();
  const fresh = batches.filter((b) => !isExpired(b, today));
  const expired = batches.filter((b) => isExpired(b, today));

  let remaining = qty;
  const take = async (batch: ProductBatch) => {
    if (remaining <= EPS) return;
    const amount = Math.min(Number(batch.quantity), remaining);
    if (amount <= EPS) return;
    await manager.update(ProductBatch, { id: batch.id }, { quantity: round2(Number(batch.quantity) - amount) });
    await manager.save(manager.create(SaleItemBatch, { saleItemId, batchId: batch.id, quantity: round2(amount) }));
    remaining = round2(remaining - amount);
  };

  // 1) годные партии по сроку (без срока — в конце списка)
  for (const batch of fresh) await take(batch);
  // 2) товар без партии
  if (remaining > EPS && unbatched > EPS) {
    const amount = Math.min(unbatched, remaining);
    unbatched = round2(unbatched - amount);
    remaining = round2(remaining - amount);
  }
  // 3) просроченные партии — только если по учёту больше ничего нет
  for (const batch of expired) await take(batch);

  await manager.decrement(Product, { id: productId }, 'quantity', qty);
}

/**
 * Возврат: товар возвращается в те партии, из которых был продан
 * (сначала в последнюю взятую). Остаток товара увеличивается.
 */
export async function restoreFromSale(
  manager: EntityManager,
  productId: number,
  saleItemId: number,
  quantity: number,
): Promise<void> {
  const qty = Number(quantity);
  if (qty <= EPS) return;

  const allocations = await manager
    .getRepository(SaleItemBatch)
    .createQueryBuilder('a')
    .setLock('pessimistic_write')
    .where('a.saleItemId = :saleItemId', { saleItemId })
    .orderBy('a.id', 'DESC')
    .getMany();

  let remaining = qty;
  for (const a of allocations) {
    if (remaining <= EPS) break;
    const back = Math.min(Number(a.quantity), remaining);
    await manager.increment(ProductBatch, { id: a.batchId }, 'quantity', back);
    const left = round2(Number(a.quantity) - back);
    if (left <= EPS) {
      await manager.softDelete(SaleItemBatch, { id: a.id });
    } else {
      await manager.update(SaleItemBatch, { id: a.id }, { quantity: left });
    }
    remaining = round2(remaining - back);
  }
  // То, что продавалось не из партий, возвращается в остаток без партии
  await manager.increment(Product, { id: productId }, 'quantity', qty);
}

/**
 * Приводит партии в соответствие с новым общим остатком (ручная правка,
 * инвентаризация): если в партиях больше, чем товара, лишнее списывается
 * сначала с просроченных, затем с ближайших по сроку.
 */
export async function reconcileBatches(
  manager: EntityManager,
  productId: number,
  newTotal: number,
): Promise<void> {
  const batches = await lockedBatches(manager, productId);
  const sum = batches.reduce((s, b) => s + Number(b.quantity), 0);
  let excess = round2(sum - Math.max(0, Number(newTotal)));
  for (const batch of batches) {
    if (excess <= EPS) break;
    const amount = Math.min(Number(batch.quantity), excess);
    await manager.update(ProductBatch, { id: batch.id }, { quantity: round2(Number(batch.quantity) - amount) });
    excess = round2(excess - amount);
  }
}
