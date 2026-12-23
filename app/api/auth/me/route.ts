/**
 * API-обработчик GET /api/auth/me — получение данных текущего авторизованного пользователя.
 *
 * Возвращает { user: UserDTO } (без password_hash) для авторизованной сессии
 * либо { user: null } для гостевого посетителя.
 */

import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/current-user";

/**
 * Обработчик HTTP GET /api/auth/me.
 * Извлекает и верифицирует текущую сессию из httpOnly cookie, возвращая профиль пользователя.
 */
export async function GET() {
  try {
    // Проверка JWT-токена и загрузка актуальных данных пользователя из БД
    const user = await getCurrentUser();

    // Возврат статуса HTTP 200 с объектом UserDTO или null для неавторизованного клиента
    return NextResponse.json({ user }, { status: 200 });
  } catch (error) {
    // При ошибке чтения сессии возвращаем гостевое состояние { user: null },
    // чтобы не блокировать инициализацию клиентского интерфейса
    console.error("Ошибка получения профиля GET /api/auth/me:", error);
    return NextResponse.json({ user: null }, { status: 200 });
  }
}
