import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../common/entities/base.entity';
import { User } from '../users/entities/user.entity';
import { decimalTransformer } from '../common/transformers/decimal.transformer';

export enum DebtType {
  CUSTOMER = 'customer',
  SUPPLIER = 'supplier',
}

/**
 * Отдельный платёж по долгу. Раньше хранилась только общая оплаченная
 * сумма, и было невозможно узнать, когда и сколько вносилось.
 */
@Entity('debt_payments')
@Index('IDX_DEBT_PAYMENTS_DEBT', ['debtType', 'debtId'])
export class DebtPayment extends BaseEntity {
  @Column({ type: 'enum', enum: DebtType })
  debtType: DebtType;

  @Column()
  debtId: number;

  @Column()
  shopId: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: decimalTransformer })
  amount: number;

  /** Остаток долга сразу после этого платежа */
  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: decimalTransformer })
  remainingAfter: number;

  @Column({ type: 'varchar', length: 255, nullable: true })
  note: string | null;

  @Column({ type: 'int', nullable: true })
  userId: number | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'userId' })
  user: User | null;
}

/** Платёж в виде для ответа API (без служебных полей и пароля пользователя) */
export function toPaymentView(p: DebtPayment) {
  return {
    id: p.id,
    amount: p.amount,
    remainingAfter: p.remainingAfter,
    note: p.note,
    createdAt: p.createdAt,
    user: p.user ? { id: p.user.id, username: p.user.username, fullName: p.user.fullName } : null,
  };
}
