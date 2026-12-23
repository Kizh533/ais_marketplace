/**
 * Синглтон-клиент Prisma ORM для подключения к Microsoft SQL Server.
 *
 * В режиме разработки (NODE_ENV !== "production") сохраняет экземпляр PrismaClient
 * в globalThis, чтобы предотвратить исчерпание пула соединений при hot-reload Next.js.
 * Также определяет сериализацию BigInt в JSON для корректного ответа API-роутов.
 */

import { PrismaClient } from "@prisma/client";

// Расширяем прототип BigInt для безопасной сериализации идентификаторов (BigInt -> Number/String) в JSON.stringify
declare global {
  interface BigInt {
    toJSON(): number | string;
  }
}

// Получаем ссылку на прототип BigInt для регистрации полифила сериализации
const bigIntProto = BigInt.prototype as unknown as {
  toJSON?: () => number | string;
};

// Регистрируем метод toJSON на прототипе BigInt однократно при загрузке модуля
if (typeof BigInt !== "undefined" && typeof bigIntProto.toJSON !== "function") {
  bigIntProto.toJSON = function (this: bigint): number | string {
    const asNumber = Number(this);
    // Возвращаем число в пределах безопасного диапазона JS (до 2^53 - 1), иначе строку
    return Number.isSafeInteger(asNumber) ? asNumber : this.toString();
  };
}

// Типизированная обертка над globalThis для кэширования клиента Prisma между перезагрузками модулей
const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Единый экземпляр клиента Prisma для всех серверных маршрутов и сервисов приложения.
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // В разработке логируем предупреждения и ошибки, в продакшене — только ошибки
    log:
      process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"],
  });

// Сохраняем созданный клиент в глобальном объекте вне production-режима (защита от утечки соединений при HMR)
if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
