import {
  IsDateString,
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  Min,
  IsInt,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateProductDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  purchasePrice: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  quantity: number;

  @IsOptional()
  @IsString()
  size?: string; // Для одежды: S, M, L, XL и т.д.

  @IsOptional()
  @IsNumber()
  @Min(0)
  weight?: number; // Для продуктов: вес в кг

  @IsInt()
  @IsNotEmpty()
  shopId: number;

  /** Годен до (YYYY-MM-DD). Если указан — остаток заводится отдельной партией со сроком */
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
