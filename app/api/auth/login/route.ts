/**
 * API-обработчик POST /api/auth/login — аутентификация пользователя по email и паролю.
 *
 * При любой ошибке аутентификации (пользователь не найден, неверный пароль,
 * деактивированный аккаунт) возвращает единый статус HTTP 401 с обобщенным
 * сообщением «Неверный email или пароль» для предотвращения перебора учетных записей.
 */

import { NextResponse } from "next/server";
import bcrypt from "bcrypt";
import { prisma } from "@/lib/prisma";
import { validateLoginInput } from "@/lib/validation";
import { setSessionCookie } from "@/lib/auth";
import { mapUserToDTO } from "@/lib/current-user";

/** Единое сообщение об ошибке аутентификации для защиты от перебора email */
const INVALID_CREDENTIALS_MSG = "Неверный email или пароль";

/**
 * Обработчик HTTP POST /api/auth/login.
 * Проверяет учетные данные пользователя, сверяет хеш пароля и выдает httpOnly JWT-сессию.
 */
export async function POST(request: Request) {
  try {
    // Безопасный разбор JSON-тела запроса (при невалидном JSON передаем null в валидатор)
    const body = await request.json().catch(() => null);

    // 1. Базовая серверная валидация входных данных (формат email и наличие пароля)
    const validation = validateLoginInput(body);
    if (!validation.valid || !validation.data) {
      return NextResponse.json(
        { error: validation.error ?? INVALID_CREDENTIALS_MSG },
        { status: 400 }
      );
    }

    const { email, password } = validation.data;

    // 2. Поиск пользователя в таблице users по нормализованному email с подгрузкой роли и ПВЗ
    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        role: true,
        assigned_pvz: { select: { pvz_code: true } },
      },
    });

    // Проверка существования учетной записи и ее активности (is_active = true)
    if (!user || !user.is_active) {
      return NextResponse.json(
        { error: INVALID_CREDENTIALS_MSG },
        { status: 401 }
      );
    }

    // 3. Криптографическая проверка пароля путем сравнения с bcrypt-хешем из БД
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);
    if (!isPasswordValid) {
      return NextResponse.json(
        { error: INVALID_CREDENTIALS_MSG },
        { status: 401 }
      );
    }

    // 4. Формирование и установка подписанной httpOnly JWT-cookie для хранения сессии
    await setSessionCookie({
      userId: user.user_id.toString(),
      roleCode: user.role.role_code,
    });

    // Формирование успешного ответа HTTP 200 с безопасным объектом UserDTO (без password_hash)
    return NextResponse.json({ user: mapUserToDTO(user) }, { status: 200 });
  } catch (error) {
    // Логирование непредвиденной ошибки и возврат статуса HTTP 500
    console.error("Ошибка входа POST /api/auth/login:", error);
    return NextResponse.json(
      { error: "Внутренняя ошибка сервера при входе в систему." },
      { status: 500 }
    );
  }
}
