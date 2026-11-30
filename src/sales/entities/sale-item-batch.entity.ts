import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import { decimalTransformer } from '../../common/transformers/decimal.transformer';

/**
 * Из какой партии сколько взято для позиции чека.
 * Нужна, чтобы при возврате или удалении чека товар вернулся
 * именно в свою партию, с её сроком годности.
 */
@Entity('sale_item_batches')
@Index('IDX_SALE_ITEM_BATCHES_ITEM', ['saleItemId'])
export class SaleItemBatch extends BaseEntity {
  @Column()
  saleItemId: number;

  @Column()
  batchId: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: decimalTransformer })
  quantity: number;
}
