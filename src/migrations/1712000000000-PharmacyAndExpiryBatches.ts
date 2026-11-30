import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Аптеки и сроки годности:
 *  - новый тип магазина «pharmacy»;
 *  - настройки «учитывать сроки годности» и «предупреждать за N дней»
 *    (включены у продуктовых магазинов и аптек);
 *  - партии товара со сроком годности и привязка позиций чека к партиям.
 */
export class PharmacyAndExpiryBatches1712000000000 implements MigrationInterface {
  name = 'PharmacyAndExpiryBatches1712000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TABLE `shops` MODIFY COLUMN `type` enum('clothing','grocery','general','pharmacy') NOT NULL DEFAULT 'general'",
    );

    if (!(await queryRunner.hasColumn('shop_settings', 'enableExpiry'))) {
      await queryRunner.query(
        'ALTER TABLE `shop_settings` ADD COLUMN `enableExpiry` tinyint NOT NULL DEFAULT 0',
      );
    }
    if (!(await queryRunner.hasColumn('shop_settings', 'expiryWarnDays'))) {
      await queryRunner.query(
        'ALTER TABLE `shop_settings` ADD COLUMN `expiryWarnDays` int NOT NULL DEFAULT 30',
      );
    }
    await queryRunner.query(
      "UPDATE `shop_settings` ss JOIN `shops` s ON s.id = ss.shopId SET ss.enableExpiry = 1 WHERE s.type IN ('grocery','pharmacy')",
    );

    if (!(await queryRunner.hasTable('product_batches'))) {
      await queryRunner.query(`
        CREATE TABLE \`product_batches\` (
          \`id\` int NOT NULL AUTO_INCREMENT,
          \`productId\` int NOT NULL,
          \`shopId\` int NOT NULL,
          \`quantity\` decimal(10,2) NOT NULL,
          \`initialQuantity\` decimal(10,2) NOT NULL,
          \`expiresAt\` date NULL,
          \`purchasePrice\` decimal(10,2) NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          \`deletedAt\` datetime(6) NULL,
          PRIMARY KEY (\`id\`),
          INDEX \`IDX_BATCHES_SHOP_EXPIRES\` (\`shopId\`, \`expiresAt\`),
          INDEX \`IDX_BATCHES_PRODUCT\` (\`productId\`),
          CONSTRAINT \`FK_BATCHES_PRODUCT\` FOREIGN KEY (\`productId\`) REFERENCES \`products\`(\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }

    if (!(await queryRunner.hasTable('sale_item_batches'))) {
      await queryRunner.query(`
        CREATE TABLE \`sale_item_batches\` (
          \`id\` int NOT NULL AUTO_INCREMENT,
          \`saleItemId\` int NOT NULL,
          \`batchId\` int NOT NULL,
          \`quantity\` decimal(10,2) NOT NULL,
          \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
          \`deletedAt\` datetime(6) NULL,
          PRIMARY KEY (\`id\`),
          INDEX \`IDX_SALE_ITEM_BATCHES_ITEM\` (\`saleItemId\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `sale_item_batches`');
    await queryRunner.query('DROP TABLE IF EXISTS `product_batches`');
    await queryRunner.query('ALTER TABLE `shop_settings` DROP COLUMN `expiryWarnDays`');
    await queryRunner.query('ALTER TABLE `shop_settings` DROP COLUMN `enableExpiry`');
    await queryRunner.query("UPDATE `shops` SET `type` = 'general' WHERE `type` = 'pharmacy'");
    await queryRunner.query(
      "ALTER TABLE `shops` MODIFY COLUMN `type` enum('clothing','grocery','general') NOT NULL DEFAULT 'general'",
    );
  }
}
