/**
 * API-обработчик PATCH /api/profile — обновление ФИО и номера телефона текущего пользователя.
 *
 * Выполняет серверную проверку активной JWT-сессии, валидацию ФИО и телефона
 * по российскому формату +7 (XXX) XXX-XX-XX, а также контроль уникальности номера
 * телефона среди остальных учетных записей.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser, mapUserToDTO } from "@/lib/current-user";
import { isValidFullName, isValidRuPhone } from "@/lib/validation";
import { extractSqlErrorMessage } from "@/lib/api-utils";

/**
 * Обработчик HTTP PATCH /api/profile.
 * Обновляет контактные данные авторизованного пользователя и возвращает обновленный UserDTO.
 */
export async function PATCH(request: Request) {
  try {
    // 1. Проверка авторизации на сервере по httpOnly JWT-сессии
    const currentUser = await getCurrentUser();
    if (!currentUser) {
      return NextResponse.json(
        { error: "Требуется авторизация." },
        { status: 401 }
      );
    }

    // Безопасный разбор JSON-тела запроса и проверка его типа
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    // Извлечение и очистка строковых полей от крайних пробелов
    const raw = body as Record<string, unknown>;
    const fullName =
      typeof raw.full_name === "string" ? raw.full_name.trim() : "";
    const phone = typeof raw.phone === "string" ? raw.phone.trim() : "";

    // 2. Серверная валидация длины и корректности ФИО
    if (!isValidFullName(fullName)) {
      return NextResponse.json(
        { error: "Укажите корректное ФИО (от 2 до 150 символов)." },
        { status: 400 }
      );
    }

    // Серверная валидация формата номера телефона (+7 (XXX) XXX-XX-XX)
    if (!isValidRuPhone(phone)) {
      return NextResponse.json(
        { error: "Телефон должен соответствовать формату +7 (XXX) XXX-XX-XX." },
        { status: 400 }
      );
    }

    // 3. Проверка уникальности телефона среди всех прочих пользователей таблицы users (HTTP 409)
    const duplicatePhone = await prisma.user.findFirst({
      where: {
        phone,
        user_id: { not: BigInt(currentUser.user_id) },
      },
      select: { user_id: true },
    });

    if (duplicatePhone) {
      return NextResponse.json(
        { error: "Указанный номер телефона уже используется другим пользователем." },
        { status: 409 }
      );
    }

    // 4. Обновление записи в таблице users с подгрузкой роли и назначенного ПВЗ
    const updated = await prisma.user.update({
      where: { user_id: BigInt(currentUser.user_id) },
      data: {
        full_name: fullName,
        phone,
      },
      include: {
        role: true,
        assigned_pvz: { select: { pvz_code: true } },
      },
    });

    // Возврат обновленного профиля в безопасном формате UserDTO (HTTP 200)
    return NextResponse.json({ user: mapUserToDTO(updated) }, { status: 200 });
  } catch (error) {
    // Логирование сбоя и возврат внутренней ошибки сервера HTTP 500
    console.error("Ошибка обновления профиля PATCH /api/profile:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить профиль.") },
      { status: 500 }
    );
  }
}
