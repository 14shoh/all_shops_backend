import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Остатки товаров давно хранятся как DECIMAL (весовые товары: кг, л),
 * а позиции инвентаризации оставались INT — дробные количества обрезались.
 */
export class InventoryQuantitiesToDecimal1710000000000
  implements MigrationInterface
{
  name = 'InventoryQuantitiesToDecimal1710000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['expectedQuantity', 'actualQuantity', 'difference']) {
      await queryRunner.query(
        `ALTER TABLE \`inventory_items\` MODIFY COLUMN \`${column}\` decimal(10,2) NOT NULL`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['expectedQuantity', 'actualQuantity', 'difference']) {
      await queryRunner.query(
        `ALTER TABLE \`inventory_items\` MODIFY COLUMN \`${column}\` int NOT NULL`,
      );
    }
  }
}
