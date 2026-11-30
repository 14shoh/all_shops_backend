import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import { Product } from './product.entity';
import { decimalTransformer } from '../../common/transformers/decimal.transformer';

/**
 * Партия товара: одна поставка со своим сроком годности.
 * Пример: 10 «Терафлю» до 18.11 и ещё 10 «Терафлю» до 01.12.2027 —
 * это две партии одного товара. Остаток товара (products.quantity)
 * складывается из партий и части без партии (старые товары без срока).
 */
@Entity('product_batches')
@Index('IDX_BATCHES_SHOP_EXPIRES', ['shopId', 'expiresAt'])
export class ProductBatch extends BaseEntity {
  @Column()
  productId: number;

  @ManyToOne(() => Product, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'productId' })
  product: Product;

  @Column()
  shopId: number;

  /** Сколько осталось в партии (шт, кг, л) */
  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: decimalTransformer })
  quantity: number;

  /** Сколько пришло изначально */
  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: decimalTransformer })
  initialQuantity: number;

  /** Годен до (дата без времени, строка YYYY-MM-DD); null — срок не указан */
  @Column({ type: 'date', nullable: true })
  expiresAt: string | null;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true, transformer: decimalTransformer })
  purchasePrice: number | null;
}
