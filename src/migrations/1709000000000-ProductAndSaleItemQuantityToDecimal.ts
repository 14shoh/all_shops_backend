import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductAndSaleItemQuantityToDecimal1709000000000
  implements MigrationInterface
{
  name = 'ProductAndSaleItemQuantityToDecimal1709000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`products\` MODIFY COLUMN \`quantity\` decimal(10,2) NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE \`sale_items\` MODIFY COLUMN \`quantity\` decimal(10,2) NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`products\` MODIFY COLUMN \`quantity\` int NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE \`sale_items\` MODIFY COLUMN \`quantity\` int NOT NULL`,
    );
  }
}
