import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductsService } from './products.service';
import { ProductsController } from './products.controller';
import { Product } from './entities/product.entity';
import { Shop } from '../shops/entities/shop.entity';
import { ShopSettings } from '../shop-settings/entities/shop-settings.entity';
import { LogsModule } from '../logs/logs.module';
import { ProductBatch } from './entities/product-batch.entity';
import { ExpiryService } from './expiry.service';

@Module({
  imports: [TypeOrmModule.forFeature([Product, Shop, ShopSettings, ProductBatch]), LogsModule],
  controllers: [ProductsController],
  providers: [ProductsService, ExpiryService],
  exports: [ProductsService],
})
export class ProductsModule {}
