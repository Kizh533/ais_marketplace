/**
 * API-обработчик POST /api/orders/[id]/pvz — операции работника ПВЗ по заказу
 * (ВИ «Выдать заказ покупателю» и оформление отказа при выдаче).
 *
 * Проверяет роль pvz_worker и привязку к пункту выдачи assigned_pvz_id,
 * затем вызывает соответствующую хранимую процедуру MS SQL Server:
 *   - action = "issue"  -> EXEC dbo.sp_IssueOrderAtPvz @order_id, @pvz_worker_id, @pickup_code
 *   - action = "reject" -> EXEC dbo.sp_RejectOrderAtPvz @order_id, @pvz_worker_id, @reason
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";

/**
 * Обработчик POST /api/orders/[id]/pvz — выполняет выдачу заказа покупателю
 * либо регистрацию отказа на пункте выдачи заказов (ПВЗ).
 * Контролирует роль сотрудника, привязку заказа к его ПВЗ и делегирует
 * изменение данных атомарным хранимым процедурам MS SQL Server.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Проверка авторизации и роли работника ПВЗ на сервере
    const auth = await requireRole(["pvz_worker"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { user } = auth;

    // Убеждаемся, что сотрудник закреплен за конкретным пунктом выдачи
    if (!user.assigned_pvz_id) {
      return NextResponse.json(
        { error: "Учетная запись работника не привязана к ПВЗ." },
        { status: 403 }
      );
    }

    // Извлекаем и валидируем числовой идентификатор заказа из маршрута
    const { id } = await context.params;
    const orderId = parseBigIntParam(id);
    if (!orderId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор заказа." },
        { status: 400 }
      );
    }

    // Разбираем и проверяем структуру JSON-тела запроса
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const action = raw.action;
    const workerId = BigInt(user.user_id);

    // 2. Запрашиваем минимальные поля заказа для проверки его существования и принадлежности к ПВЗ работника
    const order = await prisma.order.findUnique({
      where: { order_id: orderId },
      select: { pvz_id: true, pickup_code: true },
    });

    if (!order) {
      return NextResponse.json({ error: "Заказ не найден." }, { status: 404 });
    }

    // Запрещаем выполнять операции с заказами, направленными в другой пункт выдачи
    if (order.pvz_id !== user.assigned_pvz_id) {
      return NextResponse.json(
        { error: "Заказ оформлен на другой пункт выдачи." },
        { status: 403 }
      );
    }

    // 3. Вызов атомарных хранимых процедур в MS SQL Server в зависимости от выбранного действия
    if (action === "issue") {
      // Извлекаем 6-значный код получения из тела запроса (или из записи заказа) и валидируем формат
      const pickupCode =
        typeof raw.pickup_code === "string"
          ? raw.pickup_code.trim()
          : order.pickup_code ?? "";

      if (!/^\d{6}$/.test(pickupCode)) {
        return NextResponse.json(
          { error: "Укажите корректный 6-значный код получения." },
          { status: 400 }
        );
      }

      // Вызываем хранимую процедуру выдачи заказа: гасит одноразовый код, списывает резерв и фиксирует выдачу
      await prisma.$executeRaw`
        EXEC dbo.sp_IssueOrderAtPvz
          @order_id = ${orderId},
          @pvz_worker_id = ${workerId},
          @pickup_code = ${pickupCode}
      `;

      // Подтверждаем успешную выдачу заказа покупателю
      return NextResponse.json({ ok: true, status: "issued" }, { status: 200 });
    }

    if (action === "reject") {
      // Определяем текстовую причину отказа при осмотре (с подстановкой значения по умолчанию)
      const reason =
        typeof raw.reason === "string" && raw.reason.trim()
          ? raw.reason.trim()
          : "Отказ покупателя при осмотре на ПВЗ";

      // Вызываем хранимую процедуру отказа на ПВЗ: инициирует обратную логистику и возврат средств
      await prisma.$executeRaw`
        EXEC dbo.sp_RejectOrderAtPvz
          @order_id = ${orderId},
          @pvz_worker_id = ${workerId},
          @reason = ${reason}
      `;

      // Подтверждаем регистрацию отказа на пункте выдачи
      return NextResponse.json(
        { ok: true, status: "rejected_at_pvz" },
        { status: 200 }
      );
    }

    // Возвращаем ошибку 400, если передан неподдерживаемый тип действия
    return NextResponse.json(
      { error: "Недопустимое действие. Ожидается «issue» или «reject»." },
      { status: 400 }
    );
  } catch (error) {
    // Логируем исключение и возвращаем клиентское сообщение об ошибке из SQL Server
    console.error("Ошибка операции ПВЗ POST /api/orders/[id]/pvz:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось выполнить операцию на ПВЗ.") },
      { status: 400 }
    );
  }
}
