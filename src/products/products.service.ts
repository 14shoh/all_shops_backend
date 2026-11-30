import {
  Inject,
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, LessThan } from 'typeorm';
import { Product } from './entities/product.entity';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { FindProductsDto } from './dto/find-products.dto';
import { Shop } from '../shops/entities/shop.entity';
import { ShopSettings } from '../shop-settings/entities/shop-settings.entity';
import { UserRole } from '../users/entities/user.entity';
import { ReceiveStockDto } from './dto/receive-stock.dto';
import { ProductBatch } from './entities/product-batch.entity';
import { addBatch, reconcileBatches } from './batch-stock';
import { toIsoDate } from './expiry.util';
import { SupplierDebt } from '../supplier-debts/entities/supplier-debt.entity';
import { LogsService } from '../logs/logs.service';
import { assertShopAccess, round2 } from '../common/utils/shop-access';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(Product)
    private productRepository: Repository<Product>,
    @InjectRepository(Shop)
    private shopRepository: Repository<Shop>,
    @InjectRepository(ShopSettings)
    private shopSettingsRepository: Repository<ShopSettings>,
    private logsService: LogsService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  async create(createProductDto: CreateProductDto, userId: number, userRole: UserRole, userShopId?: number): Promise<Product> {
    // Проверка существования магазина
    const shop = await this.shopRepository.findOne({
      where: { id: createProductDto.shopId },
    });

    if (!shop) {
      throw new NotFoundException(`Магазин с ID ${createProductDto.shopId} не найден`);
    }

    // Проверка прав доступа: продавцы могут добавлять товары только в свой магазин
    if (userRole !== UserRole.ADMIN && userShopId !== createProductDto.shopId) {
      throw new ForbiddenException('Нет доступа к добавлению товаров в этот магазин');
    }

    // Проверка на дубликат штрихкода + размера в магазине
    // Для магазинов одежды разрешаем одинаковые штрихкоды для разных размеров
    // Для других магазинов штрихкод должен быть уникальным
    if (createProductDto.barcode) {
      if (shop.type === 'clothing') {
        // Для магазинов одежды проверяем комбинацию штрихкод + размер
        const whereCondition: any = {
          barcode: createProductDto.barcode,
          shopId: createProductDto.shopId,
        };
        
        if (createProductDto.size) {
          whereCondition.size = createProductDto.size;
        } else {
          whereCondition.size = null;
        }
        
        const existingProduct = await this.productRepository.findOne({
          where: whereCondition,
        });

        if (existingProduct) {
          throw new ConflictException(
            'Товар с таким штрихкодом и размером уже существует в этом магазине',
          );
        }
      } else {
        // Для других магазинов штрихкод должен быть уникальным
        const existingProduct = await this.productRepository.findOne({
          where: {
            barcode: createProductDto.barcode,
            shopId: createProductDto.shopId,
          },
        });

        if (existingProduct) {
          throw new ConflictException(
            'Товар с таким штрихкодом уже существует в этом магазине',
          );
        }
      }
    }

    // Получаем настройки магазина для валидации полей
    const shopSettings = await this.shopSettingsRepository.findOne({
      where: { shopId: createProductDto.shopId },
    });

    // Валидация полей в зависимости от типа магазина
    if (shop.type === 'clothing' && shopSettings?.enableSizes && !createProductDto.size) {
      throw new ConflictException('Для магазина одежды необходимо указать размер');
    }

    // Проверка веса для продуктовых магазинов убрана: weight = null означает
    // штучный товар (хлеб, вода в бутылках), и такие товары раньше нельзя было добавить.

    // Срок годности хранится не в товаре, а в его партии
    const { expiresAt, ...data } = createProductDto;
    return this.productRepository.manager.transaction(async (manager) => {
      const product = await manager.save(manager.create(Product, data));
      if (expiresAt && Number(data.quantity) > 0) {
        await addBatch(manager, {
          productId: product.id,
          shopId: product.shopId,
          quantity: Number(data.quantity),
          expiresAt,
          purchasePrice: Number(data.purchasePrice),
        });
      }
      return product;
    });
  }

  async findAll(
    findProductsDto: FindProductsDto,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<{ data: Product[]; total: number; page: number; limit: number; totalPages: number }> {
    const where: any = {};

    // Продавцы и владельцы видят только товары своего магазина
    if (userRole === UserRole.SELLER || userRole === UserRole.SHOP_OWNER) {
      if (!userShopId) {
        throw new ForbiddenException('Магазин не назначен');
      }
      where.shopId = userShopId;
    } else if (findProductsDto.shopId) {
      where.shopId = findProductsDto.shopId;
    }

    if (findProductsDto.category) {
      where.category = findProductsDto.category;
    }

    const page = findProductsDto.page || 1;
    const limit = findProductsDto.limit || 50;
    const skip = (page - 1) * limit;

    let queryBuilder = this.productRepository.createQueryBuilder('product')
      .leftJoinAndSelect('product.shop', 'shop')
      .where(where)
      .andWhere('product.deletedAt IS NULL'); // Явная фильтрация удаленных записей

    if (findProductsDto.search) {
      queryBuilder = queryBuilder.andWhere(
        '(product.name LIKE :search OR product.barcode LIKE :search)',
        { search: `%${findProductsDto.search}%` }
      );
    }

    // Подсчёт и выборка страницы идут параллельно
    const [total, products] = await Promise.all([
      queryBuilder.clone().getCount(),
      queryBuilder
        .orderBy('product.createdAt', 'DESC')
        .addOrderBy('product.id', 'DESC')
        .skip(skip)
        .take(limit)
        .getMany(),
    ]);

    // Ближайший срок годности по партиям с остатком — для пометок в списке
    // и предупреждения при продаже просроченного товара
    if (products.length > 0) {
      const rows = await this.productRepository.manager
        .createQueryBuilder(ProductBatch, 'b')
        .select('b.productId', 'productId')
        .addSelect('MIN(b.expiresAt)', 'nearest')
        .where('b.productId IN (:...ids)', { ids: products.map((p) => p.id) })
        .andWhere('b.quantity > 0')
        .andWhere('b.expiresAt IS NOT NULL')
        .groupBy('b.productId')
        .getRawMany<{ productId: number; nearest: string | Date }>();
      const nearest = new Map(rows.map((r) => [Number(r.productId), toIsoDate(r.nearest)]));
      for (const p of products) {
        (p as Product & { nearestExpiresAt?: string | null }).nearestExpiresAt = nearest.get(p.id) ?? null;
      }
    }
    return {
      data: products,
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
  ): Promise<Product> {
    const product = await this.productRepository.findOne({
      where: { id },
      relations: { shop: true },
    });

    if (!product) {
      throw new NotFoundException(`Товар с ID ${id} не найден`);
    }

    // Проверка прав доступа
    if (
      userRole !== UserRole.ADMIN &&
      product.shopId !== userShopId
    ) {
      throw new ForbiddenException('Нет доступа к этому товару');
    }

    return product;
  }

  async findByBarcode(
    barcode: string,
    shopId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Product> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к товарам этого магазина');
    }

    const product = await this.productRepository.findOne({
      where: { barcode, shopId },
      relations: { shop: true },
    });

    if (!product) {
      throw new NotFoundException(
        `Товар со штрихкодом ${barcode} не найден в магазине`,
      );
    }

    return product;
  }

  async findAllByBarcode(
    barcode: string,
    shopId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Product[]> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к товарам этого магазина');
    }

    const products = await this.productRepository.find({
      where: { barcode, shopId },
      relations: { shop: true },
      order: { size: 'ASC' },
    });

    return products;
  }

  async update(
    id: number,
    updateProductDto: UpdateProductDto,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Product> {
    const product = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (
      userRole !== UserRole.ADMIN &&
      product.shopId !== userShopId
    ) {
      throw new ForbiddenException('Нет доступа к редактированию этого товара');
    }

    // Проверка на дубликат штрихкода при обновлении
    if (updateProductDto.barcode && updateProductDto.barcode !== product.barcode) {
      const existingProduct = await this.productRepository.findOne({
        where: {
          barcode: updateProductDto.barcode,
          shopId: product.shopId,
        },
      });

      if (existingProduct) {
        throw new ConflictException(
          'Товар с таким штрихкодом уже существует в этом магазине',
        );
      }
    }

    Object.assign(product, updateProductDto);
    return this.productRepository.manager.transaction(async (manager) => {
      const saved = await manager.save(product);
      if (updateProductDto.quantity !== undefined) {
        // Остаток задан вручную — партии со сроками приводятся к нему
        await reconcileBatches(manager, id, Number(saved.quantity));
      }
      return saved;
    });
  }

  async updateQuantity(
    id: number,
    quantity: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Product> {
    const product = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (
      userRole !== UserRole.ADMIN &&
      product.shopId !== userShopId
    ) {
      throw new ForbiddenException('Нет доступа к изменению количества этого товара');
    }

    product.quantity = quantity;
    return this.productRepository.manager.transaction(async (manager) => {
      const saved = await manager.save(product);
      await reconcileBatches(manager, id, Number(quantity));
      return saved;
    });
  }

  /**
   * Приёмка товара: остаток увеличивается атомарно, при необходимости
   * обновляется закупочная цена и записывается долг поставщику.
   * Раньше остаток меняли вручную, и приход нигде не фиксировался.
   */
  async receive(
    id: number,
    dto: ReceiveStockDto,
    userId: number,
    userRole: UserRole,
    userShopId?: number,
  ) {
    const result = await this.productRepository.manager.transaction(async (manager) => {
      const product = await manager
        .getRepository(Product)
        .createQueryBuilder('product')
        .setLock('pessimistic_write')
        .where('product.id = :id', { id })
        .getOne();

      if (!product) {
        throw new NotFoundException(`Товар с ID ${id} не найден`);
      }
      assertShopAccess(userRole, userShopId, product.shopId, 'Нет доступа к этому товару');

      const quantity = Number(dto.quantity);
      const price = dto.purchasePrice != null ? Number(dto.purchasePrice) : Number(product.purchasePrice);
      const cost = round2(quantity * price);
      const paidNow = round2(Math.min(Number(dto.paidNow ?? cost), cost));

      await manager.increment(Product, { id }, 'quantity', quantity);
      if (dto.purchasePrice != null) {
        await manager.update(Product, { id }, { purchasePrice: price });
      }
      if (dto.expiresAt) {
        // Каждая поставка со сроком — отдельная партия: свежие не смешиваются со старыми
        await addBatch(manager, { productId: id, shopId: product.shopId, quantity, expiresAt: dto.expiresAt, purchasePrice: price });
      }

      let supplierDebt: SupplierDebt | null = null;
      const supplierName = dto.supplierName?.trim();
      if (supplierName && cost - paidNow > 0.001) {
        supplierDebt = await manager.save(
          manager.create(SupplierDebt, {
            supplierName,
            totalDebt: cost,
            paidAmount: paidNow,
            remainingAmount: round2(cost - paidNow),
            shopId: product.shopId,
            userId,
          }),
        );
      }

      const updated = await manager.findOneOrFail(Product, { where: { id } });
      return { product: updated, cost, supplierDebt, supplierName };
    });

    if (result.supplierDebt) {
      // Сбрасываем закешированный список и итоги долгов поставщикам
      await this.cacheManager.del(`supplier_debts_shop_${result.product.shopId}`);
      await this.cacheManager.del(`supplier_debts_summary_shop_${result.product.shopId}`);
    }

    this.logsService
      .log(
        userId,
        'product_receive',
        `Приход «${result.product.name}»: +${dto.quantity} на ${result.cost}` +
          (result.supplierName ? ` от «${result.supplierName}»` : ''),
      )
      .catch(() => {});

    return {
      product: result.product,
      cost: result.cost,
      supplierDebt: result.supplierDebt
        ? {
            id: result.supplierDebt.id,
            supplierName: result.supplierDebt.supplierName,
            remainingAmount: result.supplierDebt.remainingAmount,
          }
        : null,
    };
  }

  async remove(
    id: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<void> {
    const product = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (
      userRole !== UserRole.ADMIN &&
      product.shopId !== userShopId
    ) {
      throw new ForbiddenException('Нет доступа к удалению этого товара');
    }

    await this.productRepository.softDelete(id);
  }

  async getCategories(shopId: number, userRole: UserRole, userShopId?: number): Promise<string[]> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к категориям этого магазина');
    }

    // DISTINCT в базе вместо загрузки всех товаров магазина в память
    const rows = await this.productRepository
      .createQueryBuilder('product')
      .select('DISTINCT product.category', 'category')
      .where('product.shopId = :shopId', { shopId })
      .andWhere('product.category IS NOT NULL')
      .andWhere("product.category <> ''")
      .orderBy('category', 'ASC')
      .getRawMany<{ category: string }>();

    return rows.map((r) => r.category);
  }

  async getLowStockProducts(
    shopId: number,
    threshold: number = 10,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<Product[]> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к товарам этого магазина');
    }

    return this.productRepository.find({
      where: {
        shopId,
        quantity: LessThan(threshold),
      },
      relations: { shop: true },
      order: { quantity: 'ASC' },
    });
  }

  // Оптимизированная статистика для дашборда админ панели
  async getDashboardStats() {
    const totalProducts = await this.productRepository.count();
    return { totalProducts };
  }
}
