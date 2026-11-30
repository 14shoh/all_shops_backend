import { ValueTransformer } from 'typeorm';

/**
 * MySQL отдаёт DECIMAL строкой ("10.00"), чтобы не терять точность.
 * Без преобразования выражения вида `product.quantity += item.quantity`
 * склеивают строки ("10.00" + "2.00" = "10.002.00") и портят остатки.
 * Трансформер гарантирует, что в коде и в JSON-ответах это всегда number.
 */
export const decimalTransformer: ValueTransformer = {
  to: (value?: number | string | null) => value,
  from: (value?: string | number | null) =>
    value === null || value === undefined ? value : Number(value),
};
