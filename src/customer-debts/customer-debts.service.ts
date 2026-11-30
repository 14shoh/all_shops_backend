import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { CustomerDebt } from './entities/customer-debt.entity';
import { CreateCustomerDebtDto } from './dto/create-customer-debt.dto';
import { UpdateCustomerDebtDto } from './dto/update-customer-debt.dto';
import { UserRole } from '../users/entities/user.entity';
import { DebtPayment, DebtType, toPaymentView } from '../debt-payments/debt-payment.entity';
import { round2 } from '../common/utils/shop-access';

@Injectable()
export class CustomerDebtsService {
  constructor(
    @InjectRepository(CustomerDebt)
    private customerDebtRepository: Repository<CustomerDebt>,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  async create(
    createCustomerDebtDto: CreateCustomerDebtDto,
    userId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<CustomerDebt> {
    try {
      // Проверка прав доступа
      if (userRole !== UserRole.ADMIN && userShopId !== createCustomerDebtDto.shopId) {
        throw new ForbiddenException('Нет доступа к добавлению долгов для этого магазина');
      }

      // Не разрешаем создавать 2 клиента с одним именем (в рамках магазина)
      // (требование проекта; сравнение делаем case-insensitive)
      const existing = await this.customerDebtRepository
        .createQueryBuilder('d')
        .where('d.shopId = :shopId', { shopId: createCustomerDebtDto.shopId })
        .andWhere('LOWER(d.customerName) = LOWER(:name)', {
          name: createCustomerDebtDto.customerName.trim(),
        })
        .andWhere('d.deletedAt IS NULL')
        .getOne();

      if (existing) {
        throw new ConflictException('Клиент с таким именем уже существует');
      }

    const amount = Number(createCustomerDebtDto.amount);
    const paidAmount = 0;
    const remainingAmount = amount;

    const customerDebt = this.customerDebtRepository.create({
      ...createCustomerDebtDto,
      debtDate: new Date(createCustomerDebtDto.debtDate),
      paidAmount,
      remainingAmount,
      userId,
    });

      const saved = await this.customerDebtRepository.save(customerDebt);
      
      // Инвалидируем кеш
      await this.cacheManager.del(`customer_debts_shop_${createCustomerDebtDto.shopId}`);
      await this.cacheManager.del(`customer_debts_total_shop_${createCustomerDebtDto.shopId}`);

      return saved;
    } catch (error) {
      console.error('❌ Ошибка создания долга клиента:', error);
      throw error;
    }
  }

  async findAll(
    shopId: number,
    userRole?: UserRole,
    userShopId?: number,
  ): Promise<CustomerDebt[]> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к долгам этого магазина');
    }

    const cacheKey = `customer_debts_shop_${shopId}`;
    const cached = await this.cacheManager.get<CustomerDebt[]>(cacheKey);
    
    if (cached) {
      return cached;
    }

    const debts = await this.customerDebtRepository.find({
      where: { shopId },
      relations: { user: true, shop: true },
      order: { debtDate: 'DESC', createdAt: 'DESC' },
    });

    // Убеждаемся, что у всех долгов есть paidAmount и remainingAmount
    for (const debt of debts) {
      if (debt.paidAmount === undefined || debt.paidAmount === null) {
        debt.paidAmount = 0;
      }
      if (debt.remainingAmount === undefined || debt.remainingAmount === null) {
        const totalAmount = Number(debt.amount);
        const paid = Number(debt.paidAmount || 0);
        debt.remainingAmount = totalAmount - paid;
        // Сохраняем обновленные значения
        await this.customerDebtRepository.save(debt);
      }
    }

    // Кешируем на 60 секунд
    await this.cacheManager.set(cacheKey, debts, 60000);

    return debts;
  }

  async findOne(
    id: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<CustomerDebt> {
    const customerDebt = await this.customerDebtRepository.findOne({
      where: { id },
      relations: { user: true, shop: true },
    });

    if (!customerDebt) {
      throw new NotFoundException(`Долг клиента с ID ${id} не найден`);
    }

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && customerDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к этому долгу');
    }

    return customerDebt;
  }

  async update(
    id: number,
    updateCustomerDebtDto: UpdateCustomerDebtDto,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<CustomerDebt> {
    const customerDebt = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && customerDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к редактированию этого долга');
    }

    if (updateCustomerDebtDto.debtDate) {
      (customerDebt as any).debtDate = new Date(updateCustomerDebtDto.debtDate as string);
    }

    Object.assign(customerDebt, updateCustomerDebtDto);
    const updated = await this.customerDebtRepository.save(customerDebt);

    // Инвалидируем кеш
    await this.cacheManager.del(`customer_debts_shop_${customerDebt.shopId}`);
    await this.cacheManager.del(`customer_debts_total_shop_${customerDebt.shopId}`);

    return updated;
  }

  /**
   * Платёж по долгу: строка долга блокируется, остаток пересчитывается
   * и платёж записывается в историю — всё в одной транзакции.
   */
  async addPayment(
    id: number,
    amount: number,
    userRole: UserRole,
    userShopId?: number,
    userId?: number,
    note?: string,
  ): Promise<CustomerDebt> {
    const updated = await this.customerDebtRepository.manager.transaction(async (manager) => {
      const customerDebt = await manager
        .getRepository(CustomerDebt)
        .createQueryBuilder('d')
        .setLock('pessimistic_write')
        .where('d.id = :id', { id })
        .getOne();

      if (!customerDebt) {
        throw new NotFoundException(`Долг клиента с ID ${id} не найден`);
      }
      if (userRole !== UserRole.ADMIN && customerDebt.shopId !== userShopId) {
        throw new ForbiddenException('Нет доступа к добавлению платежа для этого долга');
      }

      const totalAmount = Number(customerDebt.amount);
      const newPaidAmount = round2(Number(customerDebt.paidAmount || 0) + Number(amount));

      if (newPaidAmount > totalAmount + 0.001) {
        throw new BadRequestException('Сумма платежа не может превышать общий долг');
      }

      customerDebt.paidAmount = newPaidAmount;
      customerDebt.remainingAmount = round2(totalAmount - newPaidAmount);
      const saved = await manager.save(customerDebt);

      await manager.save(
        manager.create(DebtPayment, {
          debtType: DebtType.CUSTOMER,
          debtId: customerDebt.id,
          shopId: customerDebt.shopId,
          amount: round2(Number(amount)),
          remainingAfter: customerDebt.remainingAmount,
          note: note?.trim() || null,
          userId: userId ?? null,
        }),
      );
      return saved;
    });

    await this.cacheManager.del(`customer_debts_shop_${updated.shopId}`);
    await this.cacheManager.del(`customer_debts_total_shop_${updated.shopId}`);

    return updated;
  }

  /** История платежей по долгу, новые сверху. */
  async getPayments(id: number, userRole: UserRole, userShopId?: number) {
    await this.findOne(id, userRole, userShopId);
    const payments = await this.customerDebtRepository.manager.find(DebtPayment, {
      where: { debtType: DebtType.CUSTOMER, debtId: id },
      relations: { user: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return payments.map(toPaymentView);
  }

  async remove(
    id: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<void> {
    const customerDebt = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && customerDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к удалению этого долга');
    }

    await this.customerDebtRepository.softDelete(id);

    // Инвалидируем кеш
    await this.cacheManager.del(`customer_debts_shop_${customerDebt.shopId}`);
    await this.cacheManager.del(`customer_debts_total_shop_${customerDebt.shopId}`);
  }

  async getTotalDebts(
    shopId: number,
    userRole?: UserRole,
    userShopId?: number,
  ): Promise<number> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к долгам этого магазина');
    }

    const cacheKey = `customer_debts_total_shop_${shopId}`;
    const cached = await this.cacheManager.get<number>(cacheKey);
    
    if (cached !== undefined && cached !== null) {
      return cached;
    }

    // Считаем только неоплаченные долги (остаток > 0) одним агрегатным запросом
    const row = await this.customerDebtRepository
      .createQueryBuilder('d')
      .select(
        'COALESCE(SUM(GREATEST(COALESCE(d.remainingAmount, d.amount - COALESCE(d.paidAmount, 0)), 0)), 0)',
        'total',
      )
      .where('d.shopId = :shopId', { shopId })
      .getRawOne<{ total: string }>();
    const total = Number(Number(row?.total ?? 0).toFixed(2));

    // Кешируем на 60 секунд
    await this.cacheManager.set(cacheKey, total, 60000);

    return total;
  }
}
