/**
 * API-обработчик GET /api/pvz/lookup?code=XXXXXX — проверка 6-значного кода получения в АРМ ПВЗ.
 *
 * Позволяет безопасно проверить код без раскрытия чужих заказов:
 * - если код не существует -> 404;
 * - если заказ оформлен на другой ПВЗ -> 403 «Заказ оформлен на другой пункт выдачи»;
 * - если код уже погашен или статус != arrived_pvz -> 409 (BR-C7);
 * - иначе возвращает полный OrderDTO для сверки состава и выдачи.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, mapOrderToDTO } from "@/lib/api-utils";

/**
 * Обработчик GET /api/pvz/lookup — ищет заказ по 6-значному одноразовому коду получения.
 * Проверяет права работника ПВЗ, территориальную принадлежность заказа к текущему ПВЗ
 * и актуальность кода (бизнес-правило BR-C7), возвращая полный DTO заказа для выдачи.
 */
export async function GET(request: Request) {
  try {
    // Проверяем авторизацию и принадлежность пользователя к роли работника ПВЗ
    const auth = await requireRole(["pvz_worker"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { user } = auth;

    // Убеждаемся, что учетная запись сотрудника привязана к конкретному пункту выдачи
    if (!user.assigned_pvz_id) {
      return NextResponse.json(
        { error: "Учетная запись работника не привязана к ПВЗ." },
        { status: 403 }
      );
    }

    // Извлекаем query-параметр code из URL и очищаем его от лишних пробелов
    const url = new URL(request.url);
    const code = (url.searchParams.get("code") ?? "").trim();

    // Валидируем строгий 6-значный цифровой формат кода получения
    if (!/^\d{6}$/.test(code)) {
      return NextResponse.json(
        { error: "Введите ровно 6 цифр кода получения." },
        { status: 400 }
      );
    }

    // Ищем заказ в БД по коду получения вместе со сведениями о покупателе, ПВЗ, оплатах, доставке и позициях
    const order = await prisma.order.findFirst({
      where: { pickup_code: code },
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

    // Если заказ с указанным кодом отсутствует, возвращаем HTTP 404
    if (!order) {
      return NextResponse.json(
        {
          error: `Заказ с кодом «${code}» не найден. Попросите покупателя проверить код в личном кабинете.`,
        },
        { status: 404 }
      );
    }

    // Контролируем изоляцию данных: не выдаем информацию о заказах, оформленных на чужой ПВЗ
    if (order.pvz_id !== user.assigned_pvz_id) {
      return NextResponse.json(
        {
          error: `Заказ оформлен на другой пункт выдачи (${order.pickup_point.pvz_code}). Выдача на данном ПВЗ невозможна.`,
        },
        { status: 403 }
      );
    }

    // Проверяем одноразовость кода получения (BR-C7) и готовность заказа к выдаче на ПВЗ
    if (order.pickup_code_used || order.status !== "arrived_pvz") {
      return NextResponse.json(
        {
          error: `Код «${code}» уже был погашен или заказ не готов к выдаче (BR-C7: код одноразовый).`,
        },
        { status: 409 }
      );
    }

    // Преобразуем сущность заказа в безопасный DTO и возвращаем оператору ПВЗ
    return NextResponse.json({ order: mapOrderToDTO(order) }, { status: 200 });
  } catch (error) {
    // Логируем непредвиденный сбой и возвращаем клиенту ответ с кодом HTTP 500
    console.error("Ошибка поиска по коду GET /api/pvz/lookup:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось проверить код получения.") },
      { status: 500 }
    );
  }
}
