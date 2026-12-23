/**
 * API-обработчик POST /api/orders/[id]/cancel — отмена заказа покупателем.
 *
 * Делегирует проверку бизнес-правила BR-C6 (запрет отмены после отгрузки),
 * снятие складского резерва и возврат эскроу хранимой процедуре
 * EXEC dbo.sp_CancelOrderByBuyer.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";

/**
 * Обработчик POST /api/orders/[id]/cancel — инициирует отмену заказа текущим покупателем.
 * Выполняет ролевую авторизацию, валидацию идентификатора заказа и вызывает
 * хранимую процедуру БД для атомарной отмены, возврата средств и освобождения резерва.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // Проверяем авторизацию и принадлежность пользователя к роли покупателя
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлекаем и валидируем динамический параметр маршрута (идентификатор заказа)
    const { id } = await context.params;
    const orderId = parseBigIntParam(id);
    if (!orderId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор заказа." },
        { status: 400 }
      );
    }

    // Приводим идентификатор текущего покупателя к типу BigInt для передачи в SQL-процедуру
    const buyerId = BigInt(auth.user.user_id);

    // Выполняем атомарную отмену заказа через хранимую процедуру MS SQL Server:
    // процедура проверяет статус заказа (BR-C6), снимает резерв со склада и оформляет возврат эскроу
    await prisma.$executeRaw`
      EXEC dbo.sp_CancelOrderByBuyer
        @order_id = ${orderId},
        @buyer_id = ${buyerId}
    `;

    // Возвращаем подтверждение успешной отмены заказа
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    // Логируем сбой и возвращаем клиенту понятное сообщение, извлеченное из ошибки SQL Server
    console.error("Ошибка отмены заказа POST /api/orders/[id]/cancel:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось отменить заказ.") },
      { status: 400 }
    );
  }
}
