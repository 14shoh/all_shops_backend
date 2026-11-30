import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Product } from './entities/product.entity';
import { ProductBatch } from './entities/product-batch.entity';
import { ShopSettings } from '../shop-settings/entities/shop-settings.entity';
import { UserRole } from '../users/entities/user.entity';
import { LogsService } from '../logs/logs.service';
import { assertShopAccess, round2 } from '../common/utils/shop-access';
import { toIsoDate } from './expiry.util';

export interface ExpiringItem {
  batchId: number;
  productId: number;
  name: string;
  barcode: string | null;
  size: string | null;
  weight: number | null;
  quantity: number;
  expiresAt: string;
  /** Сколько дней осталось: 0 — истекает сегодня, отрицательное — уже просрочено */
  daysLeft: number;
  status: 'expired' | 'today' | 'soon';
  /** Закупочная стоимость остатка партии */
  value: number;
}

@Injectable()
export class ExpiryService {
  constructor(
    @InjectRepository(ProductBatch)
    private batchRepository: Repository<ProductBatch>,
    @InjectRepository(ShopSettings)
    private settingsRepository: Repository<ShopSettings>,
    private logsService: LogsService,
  ) {}

  private async settingsFor(shopId: number) {
    const settings = await this.settingsRepository.findOne({ where: { shopId } });
    return {
      enabled: !!settings?.enableExpiry,
      warnDays: settings?.expiryWarnDays ?? 30,
    };
  }

  /**
   * Партии, у которых срок уже истёк или истекает в ближайшие N дней
   * (по умолчанию — из настроек магазина). Для магазинов без учёта сроков
   * возвращает enabled: false — приложение такой экран не показывает.
   */
  async getExpiring(shopId: number, userRole: UserRole, userShopId?: number, days?: number) {
    assertShopAccess(userRole, userShopId, shopId, 'Нет доступа к товарам этого магазина');
    const { enabled, warnDays } = await this.settingsFor(shopId);
    const horizon = days && days > 0 ? Math.min(days, 3650) : warnDays;

    if (!enabled) {
      return { enabled, warnDays, horizon, expiredCount: 0, soonCount: 0, expiredValue: 0, items: [] as ExpiringItem[] };
    }

    const rows = await this.batchRepository
      .createQueryBuilder('b')
      .innerJoin(Product, 'p', 'p.id = b.productId AND p.deletedAt IS NULL')
      .select('b.id', 'batchId')
      .addSelect('b.productId', 'productId')
      .addSelect('p.name', 'name')
      .addSelect('p.barcode', 'barcode')
      .addSelect('p.size', 'size')
      .addSelect('p.weight', 'weight')
      .addSelect('b.quantity', 'quantity')
      .addSelect('b.expiresAt', 'expiresAt')
      .addSelect('DATEDIFF(b.expiresAt, CURDATE())', 'daysLeft')
      .addSelect('COALESCE(b.purchasePrice, p.purchasePrice)', 'price')
      .where('b.shopId = :shopId', { shopId })
      .andWhere('b.quantity > 0')
      .andWhere('b.expiresAt IS NOT NULL')
      .andWhere('b.expiresAt <= DATE_ADD(CURDATE(), INTERVAL :horizon DAY)', { horizon })
      .orderBy('b.expiresAt', 'ASC')
      .addOrderBy('p.name', 'ASC')
      .getRawMany();

    const items: ExpiringItem[] = rows.map((r) => {
      const daysLeft = Number(r.daysLeft);
      const quantity = Number(r.quantity);
      return {
        batchId: Number(r.batchId),
        productId: Number(r.productId),
        name: r.name,
        barcode: r.barcode ?? null,
        size: r.size ?? null,
        weight: r.weight != null ? Number(r.weight) : null,
        quantity,
        expiresAt: toIsoDate(r.expiresAt)!,
        daysLeft,
        status: daysLeft < 0 ? 'expired' : daysLeft === 0 ? 'today' : 'soon',
        value: round2(quantity * Number(r.price ?? 0)),
      };
    });

    const expired = items.filter((i) => i.status === 'expired');
    return {
      enabled,
      warnDays,
      horizon,
      expiredCount: expired.length,
      soonCount: items.length - expired.length,
      expiredValue: round2(expired.reduce((s, i) => s + i.value, 0)),
      items,
    };
  }

  /** Партии товара с остатком, от ближайшего срока к дальнему. */
  async getBatches(productId: number, userRole: UserRole, userShopId?: number) {
    const product = await this.batchRepository.manager.findOne(Product, { where: { id: productId } });
    if (!product) throw new NotFoundException(`Товар с ID ${productId} не найден`);
    assertShopAccess(userRole, userShopId, product.shopId, 'Нет доступа к этому товару');

    const rows = await this.batchRepository
      .createQueryBuilder('b')
      .select(['b.id AS id', 'b.quantity AS quantity', 'b.initialQuantity AS initialQuantity', 'b.expiresAt AS expiresAt', 'b.createdAt AS receivedAt'])
      .addSelect('DATEDIFF(b.expiresAt, CURDATE())', 'daysLeft')
      .where('b.productId = :productId', { productId })
      .andWhere('b.quantity > 0')
      .orderBy('CASE WHEN b.expiresAt IS NULL THEN 1 ELSE 0 END', 'ASC')
      .addOrderBy('b.expiresAt', 'ASC')
      .getRawMany();

    const batches = rows.map((r) => ({
      id: Number(r.id),
      quantity: Number(r.quantity),
      initialQuantity: Number(r.initialQuantity),
      expiresAt: toIsoDate(r.expiresAt),
      daysLeft: r.daysLeft == null ? null : Number(r.daysLeft),
      receivedAt: r.receivedAt,
    }));
    const inBatches = batches.reduce((s, b) => s + b.quantity, 0);
    return {
      productId,
      name: product.name,
      quantity: Number(product.quantity),
      // Часть остатка без партии: товар, заведённый до учёта сроков или без даты
      withoutBatch: Math.max(0, round2(Number(product.quantity) - inBatches)),
      batches,
    };
  }

  /**
   * Списание партии (просрочка, брак): остаток партии и товара уменьшается.
   * По умолчанию списывается вся партия.
   */
  async writeOff(
    batchId: number,
    dto: { quantity?: number; reason?: string },
    userId: number,
    userRole: UserRole,
    userShopId?: number,
  ) {
    const result = await this.batchRepository.manager.transaction(async (manager) => {
      const batch = await manager
        .getRepository(ProductBatch)
        .createQueryBuilder('b')
        .setLock('pessimistic_write')
        .where('b.id = :batchId', { batchId })
        .getOne();
      if (!batch) throw new NotFoundException(`Партия ${batchId} не найдена`);
      assertShopAccess(userRole, userShopId, batch.shopId, 'Нет доступа к этой партии');

      const available = Number(batch.quantity);
      const quantity = round2(dto.quantity ?? available);
      if (quantity <= 0) throw new BadRequestException('Нечего списывать: партия пуста');
      if (quantity > available + 1e-6) {
        throw new BadRequestException(`В партии осталось ${available}, списать ${quantity} нельзя`);
      }

      await manager.update(ProductBatch, { id: batch.id }, { quantity: round2(available - quantity) });
      await manager.query('UPDATE products SET quantity = GREATEST(quantity - ?, 0) WHERE id = ?', [quantity, batch.productId]);
      const product = await manager.findOneOrFail(Product, { where: { id: batch.productId } });
      return { product, quantity, expiresAt: toIsoDate(batch.expiresAt) };
    });

    this.logsService
      .log(
        userId,
        'product_write_off',
        `Списано «${result.product.name}»: ${result.quantity}` +
          (result.expiresAt ? ` (годен до ${result.expiresAt})` : '') +
          (dto.reason ? ` — ${dto.reason}` : ''),
      )
      .catch(() => {});

    return { productId: result.product.id, quantity: result.product.quantity, writtenOff: result.quantity };
  }
}
