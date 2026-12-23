/**
 * Модуль клиентской и серверной валидации пользовательских данных.
 *
 * Используется в формах профиля, регистрации и серверных API-обработчиках
 * авторизации (/api/auth/register, /api/auth/login).
 */

/** Регулярные выражения для проверки формата email и российского номера телефона */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RU_PHONE_REGEX = /^\+7 \(\d{3}\) \d{3}-\d{2}-\d{2}$/;

/** Допустимые роли при самостоятельной регистрации нового пользователя */
export const SELF_REGISTER_ROLES = ["buyer", "seller"] as const;
/** Тип роли, доступной для самостоятельной регистрации */
export type SelfRegisterRole = (typeof SELF_REGISTER_ROLES)[number];

/** Нормализует адрес электронной почты (удаляет пробелы и переводит в нижний регистр) */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Проверяет корректность формата email (name@domain.ru) */
export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(normalizeEmail(email));
}

/** Проверяет корректность российского номера телефона по маске +7 (XXX) XXX-XX-XX */
export function isValidRuPhone(phone: string): boolean {
  const clean = phone.trim();
  if (!clean) return false;
  return RU_PHONE_REGEX.test(clean);
}

/** Проверяет минимальные требования к длине пароля (>= 8 символов, <= 128 символов) */
export function isValidPassword(password: string): boolean {
  return typeof password === "string" && password.length >= 8 && password.length <= 128;
}

/** Проверяет корректность ФИО пользователя */
export function isValidFullName(fullName: string): boolean {
  const trimmed = fullName.trim();
  return trimmed.length >= 2 && trimmed.length <= 150;
}

/**
 * Применяет маску +7 (XXX) XXX-XX-XX при вводе номера телефона в интерфейсе.
 * Принимает цифры (начиная с 7, 8 или сразу с кода оператора).
 */
export function formatRuPhoneInput(raw: string): string {
  // Оставляем в строке только цифровые символы
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";

  // Убираем ведущий префикс страны (7 или 8) и ограничиваем тело номера 10 цифрами
  let body = digits;
  if (body.startsWith("8") || body.startsWith("7")) {
    body = body.slice(1);
  }
  body = body.slice(0, 10);

  // Поэтапно собираем отформатированную строку по маске +7 (XXX) XXX-XX-XX
  let result = "+7";
  if (body.length > 0) result += ` (${body.slice(0, 3)}`;
  if (body.length >= 3) result += ")";
  if (body.length > 3) result += ` ${body.slice(3, 6)}`;
  if (body.length > 6) result += `-${body.slice(6, 8)}`;
  if (body.length > 8) result += `-${body.slice(8, 10)}`;
  return result;
}

/** Результат серверной валидации данных при регистрации нового пользователя */
export interface RegisterValidationResult {
  valid: boolean;
  error?: string;
  data?: {
    email: string;
    password: string;
    full_name: string;
    phone: string | null;
    role_code: SelfRegisterRole;
  };
}

/**
 * Выполняет полную серверную валидацию тела запроса POST /api/auth/register.
 */
export function validateRegisterInput(body: unknown): RegisterValidationResult {
  // Убеждаемся, что тело запроса является корректным JSON-объектом
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Некорректный формат тела запроса." };
  }

  // Безопасно извлекаем строковые поля из нетипизированного тела запроса
  const raw = body as Record<string, unknown>;
  const emailRaw = typeof raw.email === "string" ? raw.email : "";
  const password = typeof raw.password === "string" ? raw.password : "";
  const fullName = typeof raw.full_name === "string" ? raw.full_name : "";
  const phoneRaw = typeof raw.phone === "string" ? raw.phone.trim() : "";
  const roleCodeRaw =
    typeof raw.role_code === "string" ? raw.role_code.trim() : "buyer";

  // 1. Проверка ФИО
  if (!isValidFullName(fullName)) {
    return {
      valid: false,
      error: "Укажите корректное ФИО (от 2 до 150 символов).",
    };
  }

  // 2. Проверка email
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) {
    return {
      valid: false,
      error: "Некорректный формат электронной почты (ожидается name@domain.ru).",
    };
  }

  // 3. Проверка телефона (если передан — должен строго соответствовать маске)
  if (phoneRaw && !isValidRuPhone(phoneRaw)) {
    return {
      valid: false,
      error: "Телефон должен быть указан в формате +7 (XXX) XXX-XX-XX.",
    };
  }

  // 4. Проверка пароля (не менее 8 символов)
  if (!isValidPassword(password)) {
    return {
      valid: false,
      error: "Пароль должен содержать от 8 до 128 символов.",
    };
  }

  // 5. Проверка допустимости выбранной роли (только buyer или seller)
  if (
    !SELF_REGISTER_ROLES.includes(roleCodeRaw as SelfRegisterRole)
  ) {
    return {
      valid: false,
      error: "Самостоятельная регистрация доступна только для ролей «buyer» и «seller».",
    };
  }

  // Возвращаем нормализованные и проверенные данные для создания записи в БД
  return {
    valid: true,
    data: {
      email,
      password,
      full_name: fullName.trim(),
      phone: phoneRaw || null,
      role_code: roleCodeRaw as SelfRegisterRole,
    },
  };
}

/**
 * Выполняет базовую серверную валидацию тела запроса POST /api/auth/login.
 */
export function validateLoginInput(body: unknown): {
  valid: boolean;
  error?: string;
  data?: { email: string; password: string };
} {
  // Проверяем, что тело запроса передано в виде JSON-объекта
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Некорректный формат тела запроса." };
  }

  // Извлекаем и нормализуем учетные данные пользователя
  const raw = body as Record<string, unknown>;
  const emailRaw = typeof raw.email === "string" ? raw.email : "";
  const password = typeof raw.password === "string" ? raw.password : "";

  const email = normalizeEmail(emailRaw);
  // Проверяем обязательность заполнения email и пароля
  if (!email || !password) {
    return { valid: false, error: "Введите email и пароль." };
  }

  return {
    valid: true,
    data: { email, password },
  };
}
