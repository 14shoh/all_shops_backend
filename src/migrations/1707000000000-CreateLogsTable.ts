import { MigrationInterface, QueryRunner, Table, TableForeignKey } from 'typeorm';

export class CreateLogsTable1707000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'logs',
        columns: [
          {
            name: 'id',
            type: 'int',
            isPrimary: true,
            isGenerated: true,
            generationStrategy: 'increment',
          },
          {
            name: 'userId',
            type: 'int',
            // NULL обязателен: внешний ключ ниже использует ON DELETE SET NULL.
            // С NOT NULL MySQL отклонял миграцию, и таблица logs (а за ней
            // categories и decimal-количества) на чистой базе не создавались.
            isNullable: true,
          },
          {
            name: 'action',
            type: 'varchar',
            length: '64',
            isNullable: false,
          },
          {
            name: 'details',
            type: 'text',
            isNullable: false,
          },
          {
            name: 'ipAddress',
            type: 'varchar',
            length: '45',
            isNullable: true,
          },
          {
            name: 'createdAt',
            type: 'datetime',
            default: 'CURRENT_TIMESTAMP',
          },
          {
            name: 'updatedAt',
            type: 'datetime',
            default: 'CURRENT_TIMESTAMP',
            onUpdate: 'CURRENT_TIMESTAMP',
          },
          {
            name: 'deletedAt',
            type: 'datetime',
            isNullable: true,
          },
        ],
      }),
      true,
    );

    // Чиним базы, где миграция уже упала на полпути (таблица есть, ключа нет)
    await queryRunner.query('ALTER TABLE `logs` MODIFY COLUMN `userId` int NULL');

    const logsTable = await queryRunner.getTable('logs');
    const hasUserFk = logsTable?.foreignKeys.some(
      (k) => k.columnNames.indexOf('userId') !== -1,
    );
    if (!hasUserFk) {
      await queryRunner.createForeignKey(
        'logs',
        new TableForeignKey({
        columnNames: ['userId'],
        referencedTableName: 'users',
        referencedColumnNames: ['id'],
        onDelete: 'SET NULL',
      }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable('logs');
    const fk = table?.foreignKeys.find((k) => k.columnNames.indexOf('userId') !== -1);
    if (fk) await queryRunner.dropForeignKey('logs', fk);
    await queryRunner.dropTable('logs', true);
  }
}
