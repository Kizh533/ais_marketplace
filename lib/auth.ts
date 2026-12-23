/**
 * Модуль серверной аутентификации и управления подписанными JWT-сессиями в httpOnly cookie.
 *
 * Использует библиотеку jose (алгоритм HS256). В полезной нагрузке токена хранятся
 * только userId и roleCode; чувствительные данные (password_hash) в токен не включаются.
 */

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

/** Имя сессионной httpOnly cookie */
export const SESSION_COOKIE_NAME = "ais_session";

/** Срок жизни сессии (7 суток в секундах) */
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/** Полезная нагрузка JWT-токена пользовательской сессии */
export interface SessionPayload {
  userId: string;
  roleCode: string;
}

/** Возвращает секретный ключ подписи JWT из переменной окружения AUTH_SECRET */
function getAuthSecretKey(): Uint8Array {
  // Считываем и проверяем минимальную криптостойкую длину секрета из .env
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      "Переменная окружения AUTH_SECRET не задана или короче 16 символов. Добавьте AUTH_SECRET в файл .env."
    );
  }
  // Кодируем строковый секрет в массив байтов для библиотеки jose
  return new TextEncoder().encode(secret);
}

/** Подписывает JWT-токен сессии с полезной нагрузкой { userId, roleCode } */
export async function signSessionToken(
  payload: SessionPayload
): Promise<string> {
  // Создаем подписанный JWT (HS256) со временем выдачи и сроком истечения 7 суток
  return new SignJWT({
    userId: payload.userId,
    roleCode: payload.roleCode,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(getAuthSecretKey());
}

/** Проверяет подпись и срок действия JWT-токена, возвращая SessionPayload или null */
export async function verifySessionToken(
  token: string
): Promise<SessionPayload | null> {
  try {
    // Верифицируем подпись токена с жестким ограничением допустимого алгоритма HS256
    const { payload } = await jwtVerify(token, getAuthSecretKey(), {
      algorithms: ["HS256"],
    });
    // Проверяем наличие и строковый тип обязательных полей полезной нагрузки
    if (
      typeof payload.userId === "string" &&
      typeof payload.roleCode === "string"
    ) {
      return {
        userId: payload.userId,
        roleCode: payload.roleCode,
      };
    }
    return null;
  } catch {
    // При невалидной подписи или истекшем сроке действия возвращаем null
    return null;
  }
}

/** Устанавливает подписанную httpOnly cookie с JWT-сессией */
export async function setSessionCookie(payload: SessionPayload): Promise<void> {
  // Генерируем JWT и записываем его в защищенную httpOnly cookie ответа
  const token = await signSessionToken(payload);
  const cookieStore = await cookies();

  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/** Удаляет сессионную cookie при выходе пользователя из аккаунта */
export async function clearSessionCookie(): Promise<void> {
  // Перезаписываем сессионную cookie пустым значением с нулевым временем жизни
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

/** Считывает и валидирует текущую сессию из cookies входящего запроса */
export async function getSessionFromCookies(): Promise<SessionPayload | null> {
  // Извлекаем значение cookie из заголовков запроса и проверяем подпись JWT
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}
