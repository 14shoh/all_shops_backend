import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { SupplierDebt } from './entities/supplier-debt.entity';
import { CreateSupplierDebtDto } from './dto/create-supplier-debt.dto';
import { UpdateSupplierDebtDto } from './dto/update-supplier-debt.dto';
import { AddPaymentDto } from './dto/add-payment.dto';
import { UserRole } from '../users/entities/user.entity';
import { DebtPayment, DebtType, toPaymentView } from '../debt-payments/debt-payment.entity';
import { round2 } from '../common/utils/shop-access';

@Injectable()
export class SupplierDebtsService {
  constructor(
    @InjectRepository(SupplierDebt)
    private supplierDebtRepository: Repository<SupplierDebt>,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
  ) {}

  async create(
    createSupplierDebtDto: CreateSupplierDebtDto,
    userId: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<SupplierDebt> {
    try {
      // Проверка прав доступа
      if (userRole !== UserRole.ADMIN && userShopId !== createSupplierDebtDto.shopId) {
        throw new ForbiddenException('Нет доступа к добавлению долгов для этого магазина');
      }

      const paidAmount = createSupplierDebtDto.paidAmount || 0;
      const remainingAmount = Number(createSupplierDebtDto.totalDebt) - paidAmount;

      const supplierDebt = this.supplierDebtRepository.create({
        ...createSupplierDebtDto,
        paidAmount,
        remainingAmount,
        userId,
      });

      const saved = await this.supplierDebtRepository.save(supplierDebt);
      
      // Инвалидируем кеш
      await this.cacheManager.del(`supplier_debts_shop_${createSupplierDebtDto.shopId}`);
      await this.cacheManager.del(`supplier_debts_summary_shop_${createSupplierDebtDto.shopId}`);

      return saved;
    } catch (error) {
      console.error('❌ Ошибка создания долга фирме:', error);
      throw error;
    }
  }

  async findAll(
    shopId: number,
    userRole?: UserRole,
    userShopId?: number,
  ): Promise<SupplierDebt[]> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к долгам этого магазина');
    }

    const cacheKey = `supplier_debts_shop_${shopId}`;
    const cached = await this.cacheManager.get<SupplierDebt[]>(cacheKey);
    
    if (cached) {
      return cached;
    }

    const debts = await this.supplierDebtRepository.find({
      where: { shopId },
      relations: { user: true, shop: true },
      order: { createdAt: 'DESC' },
    });

    // Кешируем на 60 секунд
    await this.cacheManager.set(cacheKey, debts, 60000);

    return debts;
  }

  async findOne(
    id: number,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<SupplierDebt> {
    const supplierDebt = await this.supplierDebtRepository.findOne({
      where: { id },
      relations: { user: true, shop: true },
    });

    if (!supplierDebt) {
      throw new NotFoundException(`Долг фирме с ID ${id} не найден`);
    }

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && supplierDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к этому долгу');
    }

    return supplierDebt;
  }

  async update(
    id: number,
    updateSupplierDebtDto: UpdateSupplierDebtDto,
    userRole: UserRole,
    userShopId?: number,
  ): Promise<SupplierDebt> {
    const supplierDebt = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && supplierDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к редактированию этого долга');
    }

    Object.assign(supplierDebt, updateSupplierDebtDto);
    
    // Пересчитываем remainingAmount если изменился totalDebt или paidAmount
    if (updateSupplierDebtDto.totalDebt !== undefined || updateSupplierDebtDto.paidAmount !== undefined) {
      const totalDebt = Number(updateSupplierDebtDto.totalDebt ?? supplierDebt.totalDebt);
      const paidAmount = Number(updateSupplierDebtDto.paidAmount ?? supplierDebt.paidAmount);
      supplierDebt.remainingAmount = totalDebt - paidAmount;
    }

    const updated = await this.supplierDebtRepository.save(supplierDebt);

    // Инвалидируем кеш
    await this.cacheManager.del(`supplier_debts_shop_${supplierDebt.shopId}`);
    await this.cacheManager.del(`supplier_debts_summary_shop_${supplierDebt.shopId}`);

    return updated;
  }

  async addPayment(
    id: number,
    addPaymentDto: AddPaymentDto,
    userRole: UserRole,
    userShopId?: number,
    userId?: number,
  ): Promise<SupplierDebt> {
    // Блокировка строки долга + запись в историю в одной транзакции
    const updated = await this.supplierDebtRepository.manager.transaction(async (manager) => {
      const supplierDebt = await manager
        .getRepository(SupplierDebt)
        .createQueryBuilder('d')
        .setLock('pessimistic_write')
        .where('d.id = :id', { id })
        .getOne();

      if (!supplierDebt) {
        throw new NotFoundException(`Долг фирме с ID ${id} не найден`);
      }
      if (userRole !== UserRole.ADMIN && supplierDebt.shopId !== userShopId) {
        throw new ForbiddenException('Нет доступа к добавлению платежа для этого долга');
      }

      const totalDebt = Number(supplierDebt.totalDebt);
      const newPaidAmount = round2(Number(supplierDebt.paidAmount) + Number(addPaymentDto.amount));

      if (newPaidAmount > totalDebt + 0.001) {
        throw new BadRequestException('Сумма платежа не может превышать общий долг');
      }

      supplierDebt.paidAmount = newPaidAmount;
      supplierDebt.remainingAmount = round2(totalDebt - newPaidAmount);
      const saved = await manager.save(supplierDebt);

      await manager.save(
        manager.create(DebtPayment, {
          debtType: DebtType.SUPPLIER,
          debtId: supplierDebt.id,
          shopId: supplierDebt.shopId,
          amount: round2(Number(addPaymentDto.amount)),
          remainingAfter: supplierDebt.remainingAmount,
          note: addPaymentDto.note?.trim() || null,
          userId: userId ?? null,
        }),
      );
      return saved;
    });

    await this.cacheManager.del(`supplier_debts_shop_${updated.shopId}`);
    await this.cacheManager.del(`supplier_debts_summary_shop_${updated.shopId}`);

    return updated;
  }

  /** История платежей по долгу, новые сверху. */
  async getPayments(id: number, userRole: UserRole, userShopId?: number) {
    await this.findOne(id, userRole, userShopId);
    const payments = await this.supplierDebtRepository.manager.find(DebtPayment, {
      where: { debtType: DebtType.SUPPLIER, debtId: id },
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
    const supplierDebt = await this.findOne(id, userRole, userShopId);

    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && supplierDebt.shopId !== userShopId) {
      throw new ForbiddenException('Нет доступа к удалению этого долга');
    }

    await this.supplierDebtRepository.softDelete(id);

    // Инвалидируем кеш
    await this.cacheManager.del(`supplier_debts_shop_${supplierDebt.shopId}`);
    await this.cacheManager.del(`supplier_debts_summary_shop_${supplierDebt.shopId}`);
  }

  async getSummary(
    shopId: number,
    userRole?: UserRole,
    userShopId?: number,
  ): Promise<{
    totalDebt: number;
    totalPaid: number;
    totalRemaining: number;
  }> {
    // Проверка прав доступа
    if (userRole !== UserRole.ADMIN && userShopId !== shopId) {
      throw new ForbiddenException('Нет доступа к долгам этого магазина');
    }

    const cacheKey = `supplier_debts_summary_shop_${shopId}`;
    const cached = await this.cacheManager.get<{
      totalDebt: number;
      totalPaid: number;
      totalRemaining: number;
    }>(cacheKey);
    
    if (cached) {
      return cached;
    }

    const row = await this.supplierDebtRepository
      .createQueryBuilder('d')
      .select('COALESCE(SUM(d.totalDebt), 0)', 'totalDebt')
      .addSelect('COALESCE(SUM(d.paidAmount), 0)', 'totalPaid')
      .addSelect('COALESCE(SUM(d.remainingAmount), 0)', 'totalRemaining')
      .where('d.shopId = :shopId', { shopId })
      .getRawOne<{ totalDebt: string; totalPaid: string; totalRemaining: string }>();

    const summary = {
      totalDebt: Number(Number(row?.totalDebt ?? 0).toFixed(2)),
      totalPaid: Number(Number(row?.totalPaid ?? 0).toFixed(2)),
      totalRemaining: Number(Number(row?.totalRemaining ?? 0).toFixed(2)),
    };

    // Кешируем на 60 секунд
    await this.cacheManager.set(cacheKey, summary, 60000);

    return summary;
  }
}
