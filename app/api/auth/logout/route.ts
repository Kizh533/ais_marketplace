/**
 * API-обработчик POST /api/auth/logout — завершение пользовательской сессии.
 *
 * Удаляет подписанную httpOnly cookie ais_session и возвращает подтверждение { ok: true }.
 */

import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/auth";

/**
 * Обработчик HTTP POST /api/auth/logout.
 * Очищает сессионную cookie текущего клиента для безопасного выхода из системы.
 */
export async function POST() {
  try {
    // Сброс httpOnly JWT-cookie через вспомогательную функцию модуля аутентификации
    await clearSessionCookie();

    // Возврат успешного ответа HTTP 200 после удаления сессионной cookie
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    // Логирование сбоя очистки сессии и возврат внутренней ошибки сервера HTTP 500
    console.error("Ошибка выхода POST /api/auth/logout:", error);
    return NextResponse.json(
      { error: "Не удалось завершить сессию." },
      { status: 500 }
    );
  }
}
