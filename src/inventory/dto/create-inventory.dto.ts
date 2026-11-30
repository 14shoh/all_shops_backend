import { IsInt, IsNumber, ArrayMinSize, IsNotEmpty, IsOptional, IsString, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateInventoryItemDto {
  @IsInt()
  @IsNotEmpty()
  productId: number;

  @IsNumber()
  @IsNotEmpty()
  expectedQuantity: number;

  @IsNumber()
  @IsNotEmpty()
  actualQuantity: number;
}

export class CreateInventoryDto {
  @IsInt()
  @IsNotEmpty()
  shopId: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateInventoryItemDto)
  items: CreateInventoryItemDto[];
}
