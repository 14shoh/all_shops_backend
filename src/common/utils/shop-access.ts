import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../../users/entities/user.entity';

/**
 * Продавец и владелец работают только со своим магазином.
 * Администратор приложения имеет доступ к любому.
 */
export function canAccessShop(
  userRole: UserRole | undefined,
  userShopId: number | undefined | null,
  shopId: number | undefined | null,
): boolean {
  if (userRole === UserRole.ADMIN) {
    return true;
  }
  return userShopId != null && Number(userShopId) === Number(shopId);
}

export function assertShopAccess(
  userRole: UserRole | undefined,
  userShopId: number | undefined | null,
  shopId: number | undefined | null,
  message = 'Нет доступа к данным этого магазина',
): void {
  if (!canAccessShop(userRole, userShopId, shopId)) {
    throw new ForbiddenException(message);
  }
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
