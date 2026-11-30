import { IsOptional, IsBoolean, IsString, MaxLength, IsInt, Min, Max } from 'class-validator';

export class UpdateShopSettingsDto {
  @IsOptional()
  @IsBoolean()
  enableSizes?: boolean;

  @IsOptional()
  @IsBoolean()
  enableWeight?: boolean;

  @IsOptional()
  @IsBoolean()
  enableBarcode?: boolean;

  @IsOptional()
  @IsBoolean()
  enableCategories?: boolean;

  /** Учёт сроков годности по партиям */
  @IsOptional()
  @IsBoolean()
  enableExpiry?: boolean;

  /** За сколько дней предупреждать об окончании срока (1–365) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  expiryWarnDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  paymentAccountNumber?: string;
}
