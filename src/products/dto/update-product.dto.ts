import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateProductDto } from './create-product.dto';

// Срок годности меняется через партии (приход, списание), а не правкой товара
export class UpdateProductDto extends PartialType(OmitType(CreateProductDto, ['expiresAt'] as const)) {}
