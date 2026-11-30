import { MigrationInterface, QueryRunner } from 'typeorm';

/** История платежей по долгам клиентов и поставщикам. */
export class CreateDebtPayments1711000000000 implements MigrationInterface {
  name = 'CreateDebtPayments1711000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('debt_payments')) return;
    await queryRunner.query(`
      CREATE TABLE \`debt_payments\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`debtType\` enum('customer','supplier') NOT NULL,
        \`debtId\` int NOT NULL,
        \`shopId\` int NOT NULL,
        \`amount\` decimal(10,2) NOT NULL,
        \`remainingAfter\` decimal(10,2) NOT NULL,
        \`note\` varchar(255) NULL,
        \`userId\` int NULL,
        \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        \`deletedAt\` datetime(6) NULL,
        PRIMARY KEY (\`id\`),
        INDEX \`IDX_DEBT_PAYMENTS_DEBT\` (\`debtType\`, \`debtId\`),
        INDEX \`IDX_DEBT_PAYMENTS_SHOP\` (\`shopId\`),
        CONSTRAINT \`FK_DEBT_PAYMENTS_USER\` FOREIGN KEY (\`userId\`) REFERENCES \`users\`(\`id\`) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `debt_payments`');
  }
}
