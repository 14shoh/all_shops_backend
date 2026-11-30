import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, SelectQueryBuilder } from 'typeorm';
import { Sale } from './entities/sale.entity';
import { SaleItem } from './entities/sale-item.entity';
import { Product } from '../products/entities/product.entity';
import { CreateSaleDto } from './dto/create-sale.dto';
import { FindSalesDto } from './dto/find-sales.dto';
import { ReturnSaleDto } from './dto/return-sale.dto';
import { LogsService } from '../logs/logs.service';
import { consumeForSale, restoreFromSale } from '../products/batch-stock';
import { UserRole } from '../users/entities/user.entity';
import { assertShopAccess, round2 } from '../common/utils/shop-access';

const QTY_EPSILON = 1e-6;

function dayBounds(date: Date): { start: Date; end: Date } {
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException('Некорректная дата');
  }
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function stripPassword(sale: Sale): Sale {
  if (sale.seller) {
    delete (sale.seller as { password?: string }).password;
  }
  return sale;
}

@Injectable()
export class SalesService {
  constructor(
    @InjectRepository(Sale)
    private saleRepository: Repository<Sale>,
    private dataSource: DataSource,
    private logsService: LogsService,
  ) {}

  /**
   * Чек со связями для истории продаж. Позиции берутся только действующие,
   * а продавец, магазин и товар — даже если их позже удалили: иначе в старых
   * чеках пропадали названия товаров.
   */
  private saleWithRelationsQuery(): SelectQueryBuilder<Sale> {
    return this.saleRepository
      .createQueryBuilder('sale')
      .leftJoinAndSelect('sale.items', 'items', 'items.deletedAt IS NULL')
      .withDeleted()
      .leftJoinAndSelect('sale.seller', 'seller')
      .leftJoinAndSelect('sale.shop', 'shop')
      .leftJoinAndSelect('items.product', 'product');
  }

  /**
   * Продажа оформляется одной транзакцией: строки товаров блокируются
   * (SELECT ... FOR UPDATE), поэтому два одновременных чека не могут
   * продать один и тот же остаток, а при любой ошибке склад не меняется.
   */
  async create(
    createSaleDto: CreateSaleDto,
    sellerId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Sale> {
    assertShopAccess(
      userRole,
      userShopId,
      createSaleDto.shopId,
      'Нет доступа к продажам в этом магазине',
    );

    if (!createSaleDto.items || createSaleDto.items.length === 0) {
      throw new BadRequestException('Чек должен содержать хотя бы один товар');
    }

    const saleId = await this.dataSource.transaction(async (manager) => {
      const productIds = [
        ...new Set(createSaleDto.items.map((item) => item.productId)),
      ];

      // Один запрос вместо запроса на каждую позицию чека
      const products = await manager
        .getRepository(Product)
        .createQueryBuilder('product')
        .setLock('pessimistic_write')
        .where('product.id IN (:...productIds)', { productIds })
        .getMany();
      const productsById = new Map(products.map((p) => [p.id, p]));

      const requiredByProduct = new Map<number, number>();
      const saleItems: SaleItem[] = [];
      let totalAmount = 0;

      for (const item of createSaleDto.items) {
        const product = productsById.get(item.productId);

        if (!product) {
          throw new NotFoundException(
            `Товар с ID ${item.productId} не найден`,
          );
        }

        if (product.shopId !== createSaleDto.shopId) {
          throw new BadRequestException(
            `Товар с ID ${item.productId} не принадлежит этому магазину`,
          );
        }

        requiredByProduct.set(
          product.id,
          (requiredByProduct.get(product.id) ?? 0) + Number(item.quantity),
        );

        const itemTotal = round2(
          item.totalPrice ?? Number(item.salePrice) * Number(item.quantity),
        );
        totalAmount += itemTotal;

        saleItems.push(
          manager.create(SaleItem, {
            productId: item.productId,
            quantity: item.quantity,
            salePrice: item.salePrice,
            totalPrice: itemTotal,
          }),
        );
      }

      // Остаток проверяем по сумме всех позиций одного товара в чеке
      for (const [productId, required] of requiredByProduct) {
        const product = productsById.get(productId)!;
        const available = Number(product.quantity);
        if (available + QTY_EPSILON < required) {
          throw new BadRequestException(
            `Недостаточно товара "${product.name}" на складе. Доступно: ${available}, требуется: ${required}`,
          );
        }
      }

      const sale = await manager.save(
        manager.create(Sale, {
          shopId: createSaleDto.shopId,
          sellerId,
          totalAmount: round2(totalAmount),
          items: saleItems,
        }),
      );

      // Списание по позициям: общий остаток + партии по сроку годности (FEFO).
      // Для магазинов без сроков партий нет, и это обычное уменьшение остатка.
      for (const item of sale.items) {
        await consumeForSale(manager, item.productId, Number(item.quantity), item.id);
      }

      return sale.id;
    });

    const saleWithRelations = await this.saleWithRelationsQuery()
      .where('sale.id = :saleId', { saleId })
      .andWhere('sale.deletedAt IS NULL')
      .getOne();

    if (!saleWithRelations) {
      throw new NotFoundException(`Продажа с ID ${saleId} не найдена`);
    }

    return stripPassword(saleWithRelations);
  }

  async findAll(
    findSalesDto: FindSalesDto,
    userRole: UserRole,
    userShopId?: number,
    sellerId?: number,
  ): Promise<{
    data: Sale[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = findSalesDto.page || 1;
    const limit = findSalesDto.limit || 50;

    const applyFilters = (qb: SelectQueryBuilder<Sale>) => {
      if (userRole === UserRole.SELLER) {
        // Продавец по умолчанию видит только свои продажи,
        // со scope=shop — продажи всего своего магазина.
        if (findSalesDto.scope === 'shop') {
          if (!userShopId) {
            throw new ForbiddenException('Магазин не назначен');
          }
          qb.andWhere('sale.shopId = :shopId', { shopId: userShopId });
        } else {
          if (!sellerId) {
            throw new ForbiddenException('ID продавца не найден');
          }
          qb.andWhere('sale.sellerId = :sellerId', { sellerId });
        }
      } else if (userRole === UserRole.SHOP_OWNER) {
        // Владелец всегда ограничен своим магазином, что бы ни пришло в запросе
        if (!userShopId) {
          throw new ForbiddenException('Магазин не назначен');
        }
        qb.andWhere('sale.shopId = :shopId', { shopId: userShopId });
      } else if (findSalesDto.shopId) {
        qb.andWhere('sale.shopId = :shopId', { shopId: findSalesDto.shopId });
      }

      qb.andWhere('sale.deletedAt IS NULL');

      if (findSalesDto.startDate && findSalesDto.endDate) {
        qb.andWhere('sale.createdAt BETWEEN :startDate AND :endDate', {
          startDate: new Date(findSalesDto.startDate),
          endDate: new Date(findSalesDto.endDate),
        });
      } else if (findSalesDto.startDate) {
        qb.andWhere('sale.createdAt >= :startDate', {
          startDate: new Date(findSalesDto.startDate),
        });
      }
      return qb;
    };

    // Считаем по одной таблице sales — без четырёх JOIN, которые нужны только для выдачи
    const countQuery = applyFilters(
      this.saleRepository.createQueryBuilder('sale'),
    );
    const dataQuery = applyFilters(this.saleWithRelationsQuery())
      .orderBy('sale.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [total, sales] = await Promise.all([
      countQuery.getCount(),
      dataQuery.getMany(),
    ]);

    return {
      data: sales.map(stripPassword),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findOne(
    id: number,
    userRole: UserRole,
    userShopId?: number,
    sellerId?: number,
  ): Promise<Sale> {
    const sale = await this.saleWithRelationsQuery()
      .where('sale.id = :id', { id })
      .andWhere('sale.deletedAt IS NULL')
      .getOne();

    if (!sale) {
      throw new NotFoundException(`Продажа с ID ${id} не найдена`);
    }

    if (userRole === UserRole.SELLER && sale.sellerId !== sellerId) {
      throw new ForbiddenException('Нет доступа к этой продаже');
    }
    assertShopAccess(
      userRole,
      userShopId,
      sale.shopId,
      'Нет доступа к этой продаже',
    );

    return stripPassword(sale);
  }

  async getDailySales(
    shopId: number,
    date: Date,
    userRole: UserRole,
    userShopId?: number,
    sellerId?: number,
  ) {
    assertShopAccess(
      userRole,
      userShopId,
      shopId,
      'Нет доступа к продажам этого магазина',
    );

    const { start, end } = dayBounds(date);

    const qb = this.saleRepository
      .createQueryBuilder('sale')
      .leftJoinAndSelect('sale.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .where('sale.shopId = :shopId', { shopId })
      .andWhere('sale.createdAt BETWEEN :start AND :end', { start, end });

    // Продавцы видят только свои продажи
    if (userRole === UserRole.SELLER && sellerId) {
      qb.andWhere('sale.sellerId = :sellerId', { sellerId });
    }

    const sales = await qb.getMany();

    const totalAmount = sales.reduce(
      (sum, sale) => sum + Number(sale.totalAmount),
      0,
    );

    const items = sales.flatMap((sale) =>
      sale.items.map((item) => ({
        ...item,
        saleId: sale.id,
        saleDate: sale.createdAt,
      })),
    );

    return {
      date: date.toISOString().split('T')[0],
      totalSales: sales.length,
      totalAmount: round2(totalAmount),
      items,
    };
  }

  async getSellerDailyReport(
    sellerId: number,
    date: Date,
    userRole: UserRole,
    currentUserId: number,
    userShopId?: number,
  ) {
    // Раньше здесь ID продавца сравнивался с ID магазина,
    // из-за чего продавец почти никогда не мог открыть собственный отчёт.
    if (userRole === UserRole.SELLER && sellerId !== currentUserId) {
      throw new ForbiddenException('Нет доступа к отчету другого продавца');
    }

    const { start, end } = dayBounds(date);

    const qb = this.saleRepository
      .createQueryBuilder('sale')
      .leftJoinAndSelect('sale.shop', 'shop')
      .leftJoinAndSelect('sale.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .where('sale.sellerId = :sellerId', { sellerId })
      .andWhere('sale.createdAt BETWEEN :start AND :end', { start, end });

    // Владелец видит отчёты только по продажам своего магазина
    if (userRole !== UserRole.ADMIN) {
      if (!userShopId) {
        throw new ForbiddenException('Магазин не назначен');
      }
      qb.andWhere('sale.shopId = :shopId', { shopId: userShopId });
    }

    const sales = await qb.getMany();

    const totalAmount = sales.reduce(
      (sum, sale) => sum + Number(sale.totalAmount),
      0,
    );

    return {
      sellerId,
      date: date.toISOString().split('T')[0],
      totalSales: sales.length,
      totalAmount: round2(totalAmount),
      sales,
    };
  }

  /** Удаление чека: товары возвращаются на склад в той же транзакции. */
  async remove(
    id: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<{ message: string }> {
    await this.dataSource.transaction(async (manager) => {
      const sale = await manager.findOne(Sale, {
        where: { id },
        relations: { items: true },
      });

      if (!sale) {
        throw new NotFoundException(`Продажа с ID ${id} не найдена`);
      }

      assertShopAccess(
        userRole,
        userShopId,
        sale.shopId,
        'Нет доступа к этой продаже',
      );

      // Товар возвращается на склад — в те же партии, из которых был продан
      for (const item of sale.items) {
        await restoreFromSale(manager, item.productId, item.id, Number(item.quantity));
      }

      await manager.softRemove(sale);
    });

    return { message: 'Продажа успешно удалена' };
  }

  /**
   * Возврат части чека: уменьшает позиции и сумму чека, возвращает товар
   * на склад. Если вернули всё — чек помечается удалённым.
   * Раньше чек можно было только удалить целиком.
   */
  async returnItems(
    id: number,
    dto: ReturnSaleDto,
    userRole: UserRole,
    userId: number,
    userShopId?: number,
  ): Promise<{ sale: Sale | null; returnedAmount: number; fullyReturned: boolean }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const sale = await manager
        .getRepository(Sale)
        .createQueryBuilder('sale')
        .setLock('pessimistic_write')
        .where('sale.id = :id', { id })
        .getOne();

      if (!sale) {
        throw new NotFoundException(`Продажа с ID ${id} не найдена`);
      }
      assertShopAccess(userRole, userShopId, sale.shopId, 'Нет доступа к этой продаже');
      if (userRole === UserRole.SELLER && sale.sellerId !== userId) {
        throw new ForbiddenException('Оформить возврат можно только по своему чеку');
      }

      const items = await manager.find(SaleItem, { where: { saleId: sale.id } });
      const itemsById = new Map(items.map((i) => [i.id, i]));

      // Одна позиция может прийти несколько раз — складываем
      const requested = new Map<number, number>();
      for (const r of dto.items) {
        requested.set(r.saleItemId, (requested.get(r.saleItemId) ?? 0) + Number(r.quantity));
      }

      let returnedAmount = 0;

      for (const [saleItemId, qty] of requested) {
        const item = itemsById.get(saleItemId);
        if (!item) {
          throw new BadRequestException(`Позиция ${saleItemId} не найдена в этом чеке`);
        }
        const current = Number(item.quantity);
        if (qty > current + QTY_EPSILON) {
          throw new BadRequestException(
            `Нельзя вернуть ${qty}: в позиции осталось ${current}`,
          );
        }

        // Сумма возврата пропорциональна цене позиции (учитывает скидки и весовые товары)
        const unitTotal = current > 0 ? Number(item.totalPrice) / current : 0;
        const amount = round2(unitTotal * qty);
        returnedAmount += amount;
        // Товар возвращается в свою партию (со своим сроком годности)
        await restoreFromSale(manager, item.productId, item.id, qty);

        const left = round2(current - qty);
        if (left <= QTY_EPSILON) {
          await manager.softRemove(item);
          itemsById.delete(item.id);
        } else {
          item.quantity = left;
          item.totalPrice = round2(Number(item.totalPrice) - amount);
          await manager.save(item);
        }
      }

      const remaining = [...itemsById.values()].reduce((sum, i) => sum + Number(i.totalPrice), 0);
      const fullyReturned = itemsById.size === 0;
      if (fullyReturned) {
        await manager.softRemove(sale);
      } else {
        await manager.update(Sale, { id: sale.id }, { totalAmount: round2(remaining) });
      }

      return { saleId: sale.id, returnedAmount: round2(returnedAmount), fullyReturned };
    });

    this.logsService
      .log(
        userId,
        'sale_return',
        `Возврат по чеку №${id} на ${result.returnedAmount}${dto.reason ? ` — ${dto.reason}` : ''}`,
      )
      .catch(() => {});

    const sale = result.fullyReturned
      ? null
      : await this.saleWithRelationsQuery()
          .where('sale.id = :id', { id: result.saleId })
          .andWhere('sale.deletedAt IS NULL')
          .getOne();

    return {
      sale: sale ? stripPassword(sale) : null,
      returnedAmount: result.returnedAmount,
      fullyReturned: result.fullyReturned,
    };
  }

  async getDeletedStatistics(
    shopId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<{
    totalDeleted: number;
    totalAmount: number;
    deletedToday: number;
    amountToday: number;
    recentDeleted: any[];
  }> {
    assertShopAccess(
      userRole,
      userShopId,
      shopId,
      'Нет доступа к статистике этого магазина',
    );

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const deletedBase = () =>
      this.saleRepository
        .createQueryBuilder('sale')
        .withDeleted()
        .where('sale.shopId = :shopId', { shopId })
        .andWhere('sale.deletedAt IS NOT NULL');

    // Итоги считаются в базе по всем удалённым чекам (раньше — только по последним 50)
    const [totals, recent] = await Promise.all([
      deletedBase()
        .select('COUNT(sale.id)', 'totalDeleted')
        .addSelect('COALESCE(SUM(sale.totalAmount), 0)', 'totalAmount')
        .addSelect(
          'COALESCE(SUM(CASE WHEN sale.deletedAt >= :today THEN 1 ELSE 0 END), 0)',
          'deletedToday',
        )
        .addSelect(
          'COALESCE(SUM(CASE WHEN sale.deletedAt >= :today THEN sale.totalAmount ELSE 0 END), 0)',
          'amountToday',
        )
        .setParameter('today', today)
        .getRawOne<{
          totalDeleted: string;
          totalAmount: string;
          deletedToday: string;
          amountToday: string;
        }>(),
      deletedBase()
        .leftJoinAndSelect('sale.seller', 'seller')
        .orderBy('sale.deletedAt', 'DESC')
        .take(20)
        .getMany(),
    ]);

    return {
      totalDeleted: parseInt(totals?.totalDeleted ?? '0', 10),
      totalAmount: round2(Number(totals?.totalAmount ?? 0)),
      deletedToday: parseInt(totals?.deletedToday ?? '0', 10),
      amountToday: round2(Number(totals?.amountToday ?? 0)),
      recentDeleted: recent.map((sale) => ({
        id: sale.id,
        totalAmount: sale.totalAmount,
        createdAt: sale.createdAt,
        deletedAt: sale.deletedAt,
        seller: {
          id: sale.seller?.id,
          username: sale.seller?.username,
        },
        deleter: null,
      })),
    };
  }
}
