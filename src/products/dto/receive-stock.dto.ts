import { IsDateString, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

/** Приход товара от поставщика */
export class ReceiveStockDto {
  /** Сколько пришло (шт, кг, л) */
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  quantity: number;

  /** Новая закупочная цена за единицу; если не указана — остаётся прежняя */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  purchasePrice?: number;

  /** Поставщик. Если указан и товар оплачен не полностью — записывается долг фирме */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  supplierName?: string;

  /** Сколько заплачено поставщику сразу */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  paidNow?: number;

  /** Годен до (YYYY-MM-DD): приход заводится отдельной партией со своим сроком */
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
