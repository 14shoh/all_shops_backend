import { ExecutionContext, Injectable } from '@nestjs/common';
import { CacheInterceptor } from '@nestjs/cache-manager';

/**
 * Стандартный CacheInterceptor строит ключ кеша только из URL.
 * Наши эндпоинты (/analytics/financial и т.п.) берут магазин из JWT,
 * поэтому URL у всех магазинов одинаковый — и владелец магазина Б
 * получал закешированный ответ магазина А.
 *
 * Здесь ключ дополняется магазином (или пользователем, если магазина нет),
 * так что кеш никогда не пересекается между магазинами.
 */
@Injectable()
export class ShopCacheInterceptor extends CacheInterceptor {
  protected trackBy(context: ExecutionContext): string | undefined {
    const baseKey = super.trackBy(context);
    if (!baseKey) {
      return undefined;
    }

    const request = context.switchToHttp().getRequest();
    const user = request?.user;
    if (!user) {
      return undefined; // без пользователя не кешируем вовсе
    }

    const scope = user.shopId ? `shop:${user.shopId}` : `user:${user.id}`;
    return `${scope}:${user.role}:${baseKey}`;
  }
}
