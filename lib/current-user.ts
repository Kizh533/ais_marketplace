/**
 * Модуль получения текущего аутентифицированного пользователя из БД по JWT-сессии.
 *
 * Возвращает безопасный объект UserDTO (без password_hash) с данными роли
 * и привязкой работника ПВЗ (если назначена).
 */

import { prisma } from "./prisma";
import { getSessionFromCookies } from "./auth";

/** Безопасная модель пользователя для передачи клиенту (без password_hash) */
export interface UserDTO {
  user_id: number;
  email: string;
  phone: string | null;
  full_name: string;
  role_code: string;
  role_name: string;
  assigned_pvz_id: number | null;
  assigned_pvz_code: string | null;
  is_active: boolean;
  pd_consent_at: string;
  created_at: string;
}

/** Преобразует запись пользователя Prisma (с role и assigned_pvz) в безопасный UserDTO */
export function mapUserToDTO(user: {
  user_id: bigint;
  email: string;
  phone: string | null;
  full_name: string;
  assigned_pvz_id: number | null;
  is_active: boolean;
  pd_consent_at: Date;
  created_at: Date;
  role: { role_code: string; role_name: string };
  assigned_pvz?: { pvz_code: string } | null;
}): UserDTO {
  // Формируем безопасный DTO без хэша пароля, преобразуя BigInt и даты в сериализуемые типы
  return {
    user_id: Number(user.user_id),
    email: user.email,
    phone: user.phone,
    full_name: user.full_name,
    role_code: user.role.role_code,
    role_name: user.role.role_name,
    assigned_pvz_id: user.assigned_pvz_id,
    assigned_pvz_code: user.assigned_pvz?.pvz_code ?? null,
    is_active: user.is_active,
    pd_consent_at: user.pd_consent_at.toISOString(),
    created_at: user.created_at.toISOString(),
  };
}

/**
 * Определяет текущего пользователя на основе httpOnly JWT-cookie.
 * Возвращает UserDTO либо null (для неавторизованного гостя или неактивной учетной записи).
 */
export async function getCurrentUser(): Promise<UserDTO | null> {
  // Извлекаем и верифицируем полезную нагрузку JWT из cookie входящего запроса
  const session = await getSessionFromCookies();
  if (!session) return null;

  // Безопасно преобразуем строковый userId из токена в BigInt для поиска в БД
  let userIdBigInt: bigint;
  try {
    userIdBigInt = BigInt(session.userId);
  } catch {
    return null;
  }

  // Запрос к БД через Prisma: загружаем пользователя с его ролью и назначенным ПВЗ
  const user = await prisma.user.findUnique({
    where: { user_id: userIdBigInt },
    include: {
      role: true,
      assigned_pvz: {
        select: { pvz_code: true },
      },
    },
  });

  // Отклоняем сессию, если учетная запись не найдена или деактивирована
  if (!user || !user.is_active) {
    return null;
  }

  // Возвращаем безопасное представление пользователя
  return mapUserToDTO(user);
}

/**
 * Проверяет наличие активной сессии и соответствие роли пользователя списку разрешенных.
 * Используется для защиты серверных Route Handlers на Этапе 2.
 */
export async function requireRole(
  allowedRoles: string[]
): Promise<{ user: UserDTO } | { error: string; status: 401 | 403 }> {
  // Проверяем наличие валидной пользовательской сессии (401 Unauthorized)
  const user = await getCurrentUser();
  if (!user) {
    return { error: "Требуется авторизация.", status: 401 };
  }
  // Проверяем соответствие роли пользователя списку разрешенных для маршрута (403 Forbidden)
  if (!allowedRoles.includes(user.role_code)) {
    return {
      error: "Недостаточно прав доступа для выполнения операции.",
      status: 403,
    };
  }
  return { user };
}
