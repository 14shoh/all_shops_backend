import { IsNumber, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateQuantityDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  quantity: number;
}
