import { DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { User, UserRole } from '../src/users/entities/user.entity';
import { Shop, ShopType } from '../src/shops/entities/shop.entity';
import { ShopSettings } from '../src/shop-settings/entities/shop-settings.entity';
import { Product } from '../src/products/entities/product.entity';
import { ProductBatch } from '../src/products/entities/product-batch.entity';
import { config } from 'dotenv';
import { join } from 'path';

config();

const AppDataSource = new DataSource({
  type: 'mysql',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '3306', 10),
  username: process.env.DB_USERNAME || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_DATABASE || 'all_shops',
  entities: [join(__dirname, '..', 'src', '**', '*.entity{.ts,.js}')],
  synchronize: false,
  logging: true,
});

async function seed() {
  try {
    await AppDataSource.initialize();
    console.log('Data Source has been initialized!');

    const userRepository = AppDataSource.getRepository(User);
    const shopRepository = AppDataSource.getRepository(Shop);
    const shopSettingsRepository = AppDataSource.getRepository(ShopSettings);

    // Создаем администратора
    const adminPassword = await bcrypt.hash('admin123', 10);
    let admin = await userRepository.findOne({ where: { username: 'admin' } });
    if (!admin) {
      admin = userRepository.create({
        username: 'admin',
        password: adminPassword,
        role: UserRole.ADMIN,
        fullName: 'Администратор',
        isActive: true,
      });
      admin = await userRepository.save(admin);
      console.log('✅ Администратор создан:');
      console.log('   Логин: admin');
      console.log('   Пароль: admin123');
    } else {
      console.log('ℹ️  Администратор уже существует');
    }

    // Создаем магазин одежды
    let clothingShop = await shopRepository.findOne({
      where: { name: 'Магазин Одежды "Мода"' },
    });
    if (!clothingShop) {
      clothingShop = shopRepository.create({
        name: 'Магазин Одежды "Мода"',
        type: ShopType.CLOTHING,
        description: 'Магазин модной одежды',
        address: 'ул. Примерная, д. 1',
        phone: '+7 (999) 123-45-67',
        isActive: true,
      });
      clothingShop = await shopRepository.save(clothingShop);
      console.log('✅ Магазин одежды создан:', clothingShop.name);

      // Настройки для магазина одежды
      const clothingSettings = shopSettingsRepository.create({
        shopId: clothingShop.id,
        enableSizes: true,
        enableWeight: false,
        enableBarcode: true,
        enableCategories: true,
      });
      await shopSettingsRepository.save(clothingSettings);

      // Создаем владельца магазина одежды
      const owner1Password = await bcrypt.hash('owner123', 10);
      const owner1 = userRepository.create({
        username: 'owner_clothing',
        password: owner1Password,
        role: UserRole.SHOP_OWNER,
        fullName: 'Владелец магазина одежды',
        shopId: clothingShop.id,
        isActive: true,
      });
      await userRepository.save(owner1);
      console.log('✅ Владелец создан:');
      console.log('   Логин: owner_clothing');
      console.log('   Пароль: owner123');
      console.log('   Магазин:', clothingShop.name);

      // Создаем продавца для магазина одежды
      const seller1Password = await bcrypt.hash('seller123', 10);
      const seller1 = userRepository.create({
        username: 'seller_clothing',
        password: seller1Password,
        role: UserRole.SELLER,
        fullName: 'Продавец магазина одежды',
        shopId: clothingShop.id,
        isActive: true,
      });
      await userRepository.save(seller1);
      console.log('✅ Продавец создан:');
      console.log('   Логин: seller_clothing');
      console.log('   Пароль: seller123');
      console.log('   Магазин:', clothingShop.name);
    }

    // Создаем продуктовый магазин
    let groceryShop = await shopRepository.findOne({
      where: { name: 'Продуктовый магазин "Свежесть"' },
    });
    if (!groceryShop) {
      groceryShop = shopRepository.create({
        name: 'Продуктовый магазин "Свежесть"',
        type: ShopType.GROCERY,
        description: 'Продуктовый магазин',
        address: 'ул. Примерная, д. 2',
        phone: '+7 (999) 123-45-68',
        isActive: true,
      });
      groceryShop = await shopRepository.save(groceryShop);
      console.log('✅ Продуктовый магазин создан:', groceryShop.name);

      // Настройки для продуктового магазина
      const grocerySettings = shopSettingsRepository.create({
        shopId: groceryShop.id,
        enableSizes: false,
        enableWeight: true,
        enableBarcode: true,
        enableCategories: true,
      });
      await shopSettingsRepository.save(grocerySettings);

      // Создаем владельца продуктового магазина
      const owner2Password = await bcrypt.hash('owner123', 10);
      const owner2 = userRepository.create({
        username: 'owner_grocery',
        password: owner2Password,
        role: UserRole.SHOP_OWNER,
        fullName: 'Владелец продуктового магазина',
        shopId: groceryShop.id,
        isActive: true,
      });
      await userRepository.save(owner2);
      console.log('✅ Владелец создан:');
      console.log('   Логин: owner_grocery');
      console.log('   Пароль: owner123');
      console.log('   Магазин:', groceryShop.name);

      // Создаем продавца для продуктового магазина
      const seller2Password = await bcrypt.hash('seller123', 10);
      const seller2 = userRepository.create({
        username: 'seller_grocery',
        password: seller2Password,
        role: UserRole.SELLER,
        fullName: 'Продавец продуктового магазина',
        shopId: groceryShop.id,
        isActive: true,
      });
      await userRepository.save(seller2);
      console.log('✅ Продавец создан:');
      console.log('   Логин: seller_grocery');
      console.log('   Пароль: seller123');
      console.log('   Магазин:', groceryShop.name);
    }

    // Создаем обычный магазин
    let generalShop = await shopRepository.findOne({
      where: { name: 'Универсальный магазин' },
    });
    if (!generalShop) {
      generalShop = shopRepository.create({
        name: 'Универсальный магазин',
        type: ShopType.GENERAL,
        description: 'Универсальный магазин',
        address: 'ул. Примерная, д. 3',
        phone: '+7 (999) 123-45-69',
        isActive: true,
      });
      generalShop = await shopRepository.save(generalShop);
      console.log('✅ Универсальный магазин создан:', generalShop.name);

      // Настройки для универсального магазина
      const generalSettings = shopSettingsRepository.create({
        shopId: generalShop.id,
        enableSizes: true,
        enableWeight: true,
        enableBarcode: true,
        enableCategories: true,
      });
      await shopSettingsRepository.save(generalSettings);

      // Создаем продавца для универсального магазина
      const seller3Password = await bcrypt.hash('seller123', 10);
      const seller3 = userRepository.create({
        username: 'seller_general',
        password: seller3Password,
        role: UserRole.SELLER,
        fullName: 'Продавец универсального магазина',
        shopId: generalShop.id,
        isActive: true,
      });
      await userRepository.save(seller3);
      console.log('✅ Продавец создан:');
      console.log('   Логин: seller_general');
      console.log('   Пароль: seller123');
      console.log('   Магазин:', generalShop.name);
    }

    // Аптека: учёт сроков годности по партиям
    let pharmacy = await shopRepository.findOne({ where: { name: 'Аптека «Шифо»' } });
    if (!pharmacy) {
      pharmacy = await shopRepository.save(
        shopRepository.create({
          name: 'Аптека «Шифо»',
          type: ShopType.PHARMACY,
          description: 'Аптека',
          address: 'ул. Примерная, д. 4',
          phone: '+992 90 000 00 04',
          isActive: true,
        }),
      );
      await shopSettingsRepository.save(
        shopSettingsRepository.create({
          shopId: pharmacy.id,
          enableSizes: false,
          enableWeight: false,
          enableBarcode: true,
          enableCategories: true,
          enableExpiry: true,
          expiryWarnDays: 30,
        }),
      );
      await userRepository.save(
        userRepository.create({
          username: 'owner_pharmacy',
          password: await bcrypt.hash('owner123', 10),
          role: UserRole.SHOP_OWNER,
          fullName: 'Владелец аптеки',
          shopId: pharmacy.id,
          isActive: true,
        }),
      );
      await userRepository.save(
        userRepository.create({
          username: 'seller_pharmacy',
          password: await bcrypt.hash('seller123', 10),
          role: UserRole.SELLER,
          fullName: 'Фармацевт',
          shopId: pharmacy.id,
          isActive: true,
        }),
      );

      // Пример из жизни: две партии «Терафлю» с разными сроками
      const day = (offset: number) => {
        const d = new Date();
        d.setDate(d.getDate() + offset);
        // Локальная дата: toISOString() даёт UTC и ночью сдвигает срок на день назад
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      };
      const medicines: Array<{ name: string; barcode: string; price: number; batches: Array<[number, number]> }> = [
        { name: 'Терафлю, порошок', barcode: '4600000000011', price: 35, batches: [[10, 1], [10, 400]] },
        { name: 'Парацетамол 500 мг', barcode: '4600000000028', price: 8, batches: [[20, 12]] },
        { name: 'Ношпа 40 мг', barcode: '4600000000035', price: 22, batches: [[5, -3], [15, 200]] },
        { name: 'Витамин C', barcode: '4600000000042', price: 15, batches: [[30, 540]] },
      ];
      for (const m of medicines) {
        const quantity = m.batches.reduce((s, [q]) => s + q, 0);
        const product = await AppDataSource.getRepository(Product).save(
          AppDataSource.getRepository(Product).create({
            name: m.name,
            barcode: m.barcode,
            category: 'Лекарства',
            purchasePrice: m.price,
            quantity,
            shopId: pharmacy.id,
          }),
        );
        for (const [q, offset] of m.batches) {
          await AppDataSource.getRepository(ProductBatch).save(
            AppDataSource.getRepository(ProductBatch).create({
              productId: product.id,
              shopId: pharmacy.id,
              quantity: q,
              initialQuantity: q,
              expiresAt: day(offset),
              purchasePrice: m.price,
            }),
          );
        }
      }
      console.log('✅ Аптека создана:', pharmacy.name);
    }

    console.log('\n✅ Тестовые данные успешно созданы!');
    console.log('\n📋 Сводка учетных записей:');
    console.log('\n👤 Администратор:');
    console.log('   Логин: admin');
    console.log('   Пароль: admin123');
    console.log('\n👔 Магазин одежды:');
    console.log('   Владелец: owner_clothing / owner123');
    console.log('   Продавец: seller_clothing / seller123');
    console.log('\n🛒 Продуктовый магазин:');
    console.log('   Владелец: owner_grocery / owner123');
    console.log('   Продавец: seller_grocery / seller123');
    console.log('\n🏪 Универсальный магазин:');
    console.log('   Продавец: seller_general / seller123');
    console.log('\n💊 Аптека:');
    console.log('   Владелец: owner_pharmacy / owner123');
    console.log('   Продавец: seller_pharmacy / seller123');

    process.exit(0);
  } catch (error) {
    console.error('Error during seeding:', error);
    process.exit(1);
  }
}

seed();
