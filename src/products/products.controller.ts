import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  ParseIntPipe,
  Query,
  ForbiddenException,
} from '@nestjs/common';
import { ProductsService } from './products.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateQuantityDto } from './dto/update-quantity.dto';
import { FindProductsDto } from './dto/find-products.dto';
import { ReceiveStockDto } from './dto/receive-stock.dto';
import { WriteOffDto } from './dto/write-off.dto';
import { ExpiryService } from './expiry.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';

@Controller('products')
@UseGuards(JwtAuthGuard)
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly expiryService: ExpiryService,
  ) {}

  @Post()
  create(
    @Body() createProductDto: CreateProductDto,
    @CurrentUser() user: any,
  ) {
    return this.productsService.create(
      createProductDto,
      user.id,
      user.role,
      user.shopId,
    );
  }

  @Get()
  findAll(
    @Query() query: FindProductsDto,
    @CurrentUser() user: any,
  ) {
    return this.productsService.findAll(
      query,
      user.role,
      user.shopId,
    );
  }

  @Get('dashboard/stats')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  getDashboardStats() {
    return this.productsService.getDashboardStats();
  }

  @Get('categories')
  getCategories(
    @Query('shopId', ParseIntPipe) shopId: number,
    @CurrentUser() user: any,
  ) {
    return this.productsService.getCategories(
      shopId,
      user.role,
      user.shopId,
    );
  }

  @Get('low-stock')
  getLowStockProducts(
    @Query('shopId', ParseIntPipe) shopId: number,
    @Query('threshold') threshold?: string,
    @CurrentUser() user?: any,
  ) {
    const thresholdNumber = threshold ? parseInt(threshold, 10) : 10;
    return this.productsService.getLowStockProducts(
      shopId,
      thresholdNumber,
      user.role,
      user.shopId,
    );
  }

  @Get('barcode/:barcode')
  findByBarcode(
    @Param('barcode') barcode: string,
    @Query('shopId', ParseIntPipe) shopId: number,
    @CurrentUser() user: any,
  ) {
    return this.productsService.findByBarcode(
      barcode,
      shopId,
      user.role,
      user.shopId,
    );
  }

  @Get('barcode/:barcode/all')
  findAllByBarcode(
    @Param('barcode') barcode: string,
    @CurrentUser() user: any,
  ) {
    // Используем shopId из токена для продавцов
    const shopId = user.shopId || user.shop?.id;
    if (!shopId) {
      throw new ForbiddenException('Магазин не назначен');
    }
    
    return this.productsService.findAllByBarcode(
      barcode,
      shopId,
      user.role,
      user.shopId,
    );
  }

  /**
   * Сроки годности: просроченные партии и те, что истекают в ближайшие дни.
   * Для магазинов без учёта сроков (обувь, одежда) — enabled: false.
   */
  @Get('expiring')
  getExpiring(
    @CurrentUser() user: any,
    @Query('days') days?: string,
    @Query('shopId') shopId?: string,
  ) {
    const targetShopId = user.role === UserRole.ADMIN && shopId ? Number(shopId) : user.shopId;
    if (!targetShopId) {
      throw new ForbiddenException('Магазин не назначен');
    }
    return this.expiryService.getExpiring(targetShopId, user.role, user.shopId, days ? Number(days) : undefined);
  }

  /** Списать партию (просрочка, брак) */
  @Post('batches/:batchId/write-off')
  writeOff(
    @Param('batchId', ParseIntPipe) batchId: number,
    @Body() dto: WriteOffDto,
    @CurrentUser() user: any,
  ) {
    return this.expiryService.writeOff(batchId, dto, user.id, user.role, user.shopId);
  }

  /** Партии товара со сроками */
  @Get(':id/batches')
  getBatches(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.expiryService.getBatches(id, user.role, user.shopId);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.productsService.findOne(id, user.role, user.shopId);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateProductDto: UpdateProductDto,
    @CurrentUser() user: any,
  ) {
    return this.productsService.update(
      id,
      updateProductDto,
      user.role,
      user.shopId,
    );
  }

  @Patch(':id/quantity')
  updateQuantity(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateQuantityDto,
    @CurrentUser() user: any,
  ) {
    return this.productsService.updateQuantity(
      id,
      dto.quantity,
      user.role,
      user.shopId,
    );
  }

  /** Приход товара от поставщика */
  @Post(':id/receive')
  receive(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReceiveStockDto,
    @CurrentUser() user: any,
  ) {
    return this.productsService.receive(id, dto, user.id, user.role, user.shopId);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.productsService.remove(id, user.role, user.shopId);
  }
}
