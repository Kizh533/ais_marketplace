/**
 * API-обработчик PATCH /api/orders/[id]/logistics — пошаговое управление статусом заказа
 * оператором логистики (ВИ «Комплектовать и отгрузить заказ»).
 *
 * Поддерживаемые переходы:
 *   - paid / awaiting_payment_pvz / picking -> packed («Укомплектован»)
 *   - packed -> picking («Вернуть на комплектацию»)
 *   - packed -> shipped («Отгрузить в доставку», генерация трек-номера)
 *   - shipped -> arrived_pvz («Отметить прибытие на ПВЗ»)
 *
 * ВАЖНО ДЛЯ MS SQL SERVER:
 *   Обновление таблицы orders выполняется через updateMany (без OUTPUT clause),
 *   чтобы корректно сработал триггер AFTER UPDATE trg_order_generate_pickup_code,
 *   автоматически формирующий 6-значный код получения при статусе 'arrived_pvz' (BR-A2).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import {
  extractSqlErrorMessage,
  mapOrderToDTO,
  parseBigIntParam,
} from "@/lib/api-utils";

/** Допустимые логистические статусы, устанавливаемые оператором склада и доставки */
type LogisticsStage = "picking" | "packed" | "shipped" | "arrived_pvz";

/** Белый список этапов логистики для серверной валидации входного запроса */
const ALLOWED_STAGES: LogisticsStage[] = [
  "picking",
  "packed",
  "shipped",
  "arrived_pvz",
];

/**
 * Обработчик PATCH /api/orders/[id]/logistics — переводит заказ на следующий логистический этап.
 * Доступен исключительно оператору логистики, проверяет конечный автомат переходов
 * и синхронно обновляет таблицы заказов (orders) и отправлений (shipments).
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Проверка авторизации и роли оператора логистики на сервере
    const auth = await requireRole(["logistics_operator"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлекаем и валидируем идентификатор заказа из параметров URL
    const { id } = await context.params;
    const orderId = parseBigIntParam(id);
    if (!orderId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор заказа." },
        { status: 400 }
      );
    }

    // Безопасно разбираем JSON-тело запроса и извлекаем целевой логистический этап
    const body = await request.json().catch(() => null);
    const nextStage =
      body && typeof body === "object"
        ? (body as Record<string, unknown>).next_stage
        : null;

    // Валидируем целевой этап по списку разрешенных логистических состояний
    if (
      typeof nextStage !== "string" ||
      !ALLOWED_STAGES.includes(nextStage as LogisticsStage)
    ) {
      return NextResponse.json(
        { error: "Указан недопустимый логистический этап." },
        { status: 400 }
      );
    }

    // Загружаем текущую запись заказа из БД для проверки его существования и статуса
    const order = await prisma.order.findUnique({
      where: { order_id: orderId },
    });
    if (!order) {
      return NextResponse.json({ error: "Заказ не найден." }, { status: 404 });
    }

    // Сохраняем идентификатор оператора логистики для фиксации исполнителя в таблице shipments
    const operatorId = BigInt(auth.user.user_id);

    // 2. Валидация допустимости перехода между логистическими этапами и обновление БД
    if (nextStage === "packed") {
      // Перевод в «Укомплектован» допустим только из статусов оплаты или сборки
      if (
        !["paid", "awaiting_payment_pvz", "picking"].includes(order.status)
      ) {
        return NextResponse.json(
          { error: "Перевод в статус «Укомплектован» недоступен из текущего состояния." },
          { status: 409 }
        );
      }

      // Используем updateMany без инструкции OUTPUT для совместимости с триггером AFTER UPDATE на таблице orders
      await prisma.order.updateMany({
        where: { order_id: orderId },
        data: { status: "packed" },
      });
      // Синхронно обновляем статус прямой отгрузки и закрепляем ее за текущим оператором
      await prisma.shipment.updateMany({
        where: { order_id: orderId, direction: "forward" },
        data: { operator_id: operatorId, status: "packed" },
      });
    } else if (nextStage === "picking") {
      // Откат на этап комплектации разрешен только для уже укомплектованного заказа
      if (order.status !== "packed") {
        return NextResponse.json(
          { error: "Вернуть на комплектацию можно только укомплектованный заказ." },
          { status: 409 }
        );
      }

      // Обновляем статус заказа через updateMany для корректной работы триггеров SQL Server
      await prisma.order.updateMany({
        where: { order_id: orderId },
        data: { status: "picking" },
      });
      // Возвращаем связанную прямую отгрузку в статус комплектации
      await prisma.shipment.updateMany({
        where: { order_id: orderId, direction: "forward" },
        data: { operator_id: operatorId, status: "picking" },
      });
    } else if (nextStage === "shipped") {
      // Отгрузить в доставку можно только предварительно укомплектованный заказ
      if (order.status !== "packed") {
        return NextResponse.json(
          {
            error:
              "Отгрузка возможна только для заказов в статусе «Укомплектован (готовится к отправке)».",
          },
          { status: 409 }
        );
      }

      // Формируем трек-номер отправления и фиксируем факт отгрузки в таблице orders через updateMany
      const trackingNumber = `TRK-SPB-${orderId.toString()}`;
      await prisma.order.updateMany({
        where: { order_id: orderId },
        data: { status: "shipped" },
      });
      // Переводим прямую отгрузку в статус «в пути», записываем трек-номер и время отгрузки
      await prisma.shipment.updateMany({
        where: { order_id: orderId, direction: "forward" },
        data: {
          operator_id: operatorId,
          status: "in_transit",
          tracking_number: trackingNumber,
          shipped_at: new Date(),
        },
      });
    } else if (nextStage === "arrived_pvz") {
      // Отметка о прибытии на ПВЗ возможна только для заказа, находящегося в доставке
      if (order.status !== "shipped") {
        return NextResponse.json(
          { error: "Отметить прибытие на ПВЗ можно только после отгрузки заказа." },
          { status: 409 }
        );
      }

      // Используем updateMany без OUTPUT clause: триггер trg_order_generate_pickup_code
      // автоматически сгенерирует 6-значный pickup_code на уровне SQL Server (BR-A2)
      await prisma.order.updateMany({
        where: { order_id: orderId },
        data: { status: "arrived_pvz" },
      });
      // Фиксируем прибытие прямой отгрузки в пункт выдачи и время поступления
      await prisma.shipment.updateMany({
        where: { order_id: orderId, direction: "forward" },
        data: {
          status: "arrived_pvz",
          arrived_pvz_at: new Date(),
        },
      });
    }

    // 3. Перечитываем заказ из БД со всеми связями, чтобы вернуть актуальный DTO и сгенерированный триггером pickup_code
    const updatedOrder = await prisma.order.findUnique({
      where: { order_id: orderId },
      include: {
        buyer: { select: { full_name: true } },
        pickup_point: {
          select: { pvz_code: true, city: true, address: true, storage_days: true },
        },
        payments: { select: { operation_type: true, escrow_status: true } },
        shipments: { select: { direction: true, tracking_number: true } },
        items: {
          include: {
            product: { select: { title: true, sku_code: true } },
            cell: true,
          },
        },
      },
    });

    // Возвращаем клиенту обновленный объект заказа в формате DTO
    return NextResponse.json(
      { order: updatedOrder ? mapOrderToDTO(updatedOrder) : null },
      { status: 200 }
    );
  } catch (error) {
    // Логируем ошибку и возвращаем стандартизированный ответ HTTP 500
    console.error("Ошибка логистики PATCH /api/orders/[id]/logistics:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить статус доставки.") },
      { status: 500 }
    );
  }
}
