/**
 * API-обработчик POST /api/auth/register — регистрация нового пользователя.
 *
 * Допускает самостоятельную регистрацию с ролью buyer или seller,
 * хеширует пароль с помощью bcrypt (cost = 12), контролирует уникальность
 * email и телефона (HTTP 409 Conflict) и устанавливает подписанную httpOnly JWT-cookie.
 */

import { NextResponse } from "next/server";
import bcrypt from "bcrypt";
import { prisma } from "@/lib/prisma";
import { validateRegisterInput } from "@/lib/validation";
import { setSessionCookie } from "@/lib/auth";
import { mapUserToDTO } from "@/lib/current-user";

/** Количество раундов хеширования bcrypt (фактор сложности вычисления хеша пароля) */
const BCRYPT_ROUNDS = 12;

/**
 * Обработчик HTTP POST /api/auth/register.
 * Валидирует анкету регистрации, проверяет отсутствие дубликатов, создает запись в БД
 * и автоматически авторизует нового пользователя.
 */
export async function POST(request: Request) {
  try {
    // Безопасный разбор JSON-тела запроса
    const body = await request.json().catch(() => null);

    // 1. Серверная валидация входных данных (email, телефон, ФИО, пароль >= 8 символов, допустимая роль)
    const validation = validateRegisterInput(body);
    if (!validation.valid || !validation.data) {
      return NextResponse.json(
        { error: validation.error ?? "Некорректные данные регистрации." },
        { status: 400 }
      );
    }

    const { email, password, full_name, phone, role_code } = validation.data;

    // 2. Проверка уникальности email в таблице users (возврат HTTP 409 Conflict при дубликате)
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { user_id: true },
    });

    if (existingUser) {
      return NextResponse.json(
        { error: "Пользователь с таким адресом электронной почты уже зарегистрирован." },
        { status: 409 }
      );
    }

    // Проверка уникальности номера телефона (если номер был передан при регистрации)
    if (phone) {
      const existingPhone = await prisma.user.findFirst({
        where: { phone },
        select: { user_id: true },
      });
      if (existingPhone) {
        return NextResponse.json(
          { error: "Пользователь с таким номером телефона уже зарегистрирован." },
          { status: 409 }
        );
      }
    }

    // 3. Поиск выбранной роли в справочнике roles для связывания по внешнему ключу role_id
    const role = await prisma.role.findUnique({
      where: { role_code },
    });

    if (!role) {
      return NextResponse.json(
        { error: "Выбранная роль не найдена в базе данных. Выполните prisma db seed." },
        { status: 500 }
      );
    }

    // 4. Криптографическое хеширование пароля алгоритмом bcrypt
    const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    // Вставка новой учетной записи в таблицу users с подгрузкой связанных сущностей роли и ПВЗ
    const createdUser = await prisma.user.create({
      data: {
        role_id: role.role_id,
        email,
        phone,
        full_name,
        password_hash,
        is_active: true,
      },
      include: {
        role: true,
        assigned_pvz: { select: { pvz_code: true } },
      },
    });

    // 5. Установка подписанной httpOnly JWT-cookie для автоматического входа после регистрации
    await setSessionCookie({
      userId: createdUser.user_id.toString(),
      roleCode: createdUser.role.role_code,
    });

    // Возврат статуса HTTP 201 Created и безопасного UserDTO без поля password_hash
    return NextResponse.json(
      { user: mapUserToDTO(createdUser) },
      { status: 201 }
    );
  } catch (error) {
    // Логирование системной ошибки и возврат статуса HTTP 500
    console.error("Ошибка регистрации POST /api/auth/register:", error);
    return NextResponse.json(
      { error: "Внутренняя ошибка сервера при регистрации." },
      { status: 500 }
    );
  }
}
