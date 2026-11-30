import { ArrayMinSize, IsArray, IsInt, IsNumber, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class ReturnSaleItemDto {
  @IsInt()
  saleItemId: number;

  /** Сколько вернуть (шт, кг, л). Не больше, чем в позиции. */
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  quantity: number;
}

export class ReturnSaleDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReturnSaleItemDto)
  items: ReturnSaleItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}
