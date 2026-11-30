import { IsNumber, Min, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class AddPaymentDto {
  @IsNumber()
  @Min(0.01)
  @IsNotEmpty()
  amount: number;

  /** Необязательная заметка: «наличными», «перевод» и т.п. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}