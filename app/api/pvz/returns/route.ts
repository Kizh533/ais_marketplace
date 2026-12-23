/**
 * API-обработчик GET / POST /api/pvz/returns — приемка возвратов от покупателей в АРМ ПВЗ.
 *
 * Реализует промежуточный этап обратной логистики:
 *   Одобрено продавцом / арбитражем (approved_for_pvz + 7-значный pvz_return_code)
 *   -> Работник ПВЗ принимает возврат по 7-значному коду
 *   -> Статус warehouse_check + создание обратной отгрузки (direction = 'reverse')
 *   -> Передача логисту на склад для финальной проверки (sp_RestockReturnedItem).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage } from "@/lib/api-utils";
import { formatCellAddress } from "@/lib/mock-data";

/**
 * Вспомогательная функция преобразования Prisma-сущности заявки на возврат
 * в плоский DTO-объект для отображения в АРМ работника ПВЗ (приводит BigInt/Decimal/Date к JSON-типам).
 */
function mapPvzReturn(r: {
  return_id: bigint;
  order_id: bigint;
  order_item_id: bigint;
  buyer_id: bigint;
  reason: string;
  buyer_comment: string | null;
  photo_url: string | null;
  pvz_return_code: string | null;
  status: string;
  seller_decision: string | null;
  seller_reject_reason: string | null;
  inspection_result: string | null;
  refund_amount: unknown;
  created_at: Date;
  order: {
    order_number: string;
    pickup_point: { pvz_code: string };
  };
  order_item: {
    product: { product_id: bigint; title: string };
    cell: { zone: string; rack: string; shelf: string; bin: string } | null;
  };
  buyer: { full_name: string };
}) {
  return {
    return_id: Number(r.return_id),
    order_id: Number(r.order_id),
    order_number: r.order.order_number,
    pvz_code: r.order.pickup_point.pvz_code,
    order_item_id: Number(r.order_item_id),
    product_id: Number(r.order_item.product.product_id),
    product_title: r.order_item.product.title,
    cell_address: formatCellAddress(r.order_item.cell),
    buyer_id: Number(r.buyer_id),
    buyer_name: r.buyer.full_name,
    reason: r.reason,
    buyer_comment: r.buyer_comment,
    photo_url: r.photo_url,
    pvz_return_code: r.pvz_return_code,
    status: r.status,
    seller_decision: r.seller_decision,
    seller_reject_reason: r.seller_reject_reason,
    inspection_result: r.inspection_result,
    refund_amount: Number(r.refund_amount ?? 0),
    created_at: r.created_at.toISOString(),
    dispute: null,
  };
}

/**
 * Обработчик GET /api/pvz/returns — возвращает список заявок на возврат,
 * относящихся к пункту выдачи текущего работника (ожидающих приемки, отправленных на склад и завершенных).
 */
export async function GET() {
  try {
    // 1. Проверка авторизации, роли работника ПВЗ и наличия привязки к пункту выдачи
    const auth = await requireRole(["pvz_worker"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Блокируем доступ, если учетная запись не закреплена за конкретным ПВЗ
    if (!auth.user.assigned_pvz_id) {
      return NextResponse.json(
        { error: "Работник не привязан к пункту выдачи." },
        { status: 403 }
      );
    }

    // 2. Запрашиваем в БД возвраты только по заказам своего ПВЗ в релевантных статусах
    const rows = await prisma.returnRequest.findMany({
      where: {
        order: { pvz_id: auth.user.assigned_pvz_id },
        status: { in: ["approved_for_pvz", "warehouse_check", "completed"] },
      },
      include: {
        order: {
          select: {
            order_number: true,
            pickup_point: { select: { pvz_code: true } },
          },
        },
        order_item: {
          include: {
            product: { select: { product_id: true, title: true } },
            cell: true,
          },
        },
        buyer: { select: { full_name: true } },
      },
      orderBy: { created_at: "desc" },
    });

    // Формируем JSON-ответ со списком преобразованных заявок на возврат
    return NextResponse.json(
      { returnRequests: rows.map(mapPvzReturn) },
      { status: 200 }
    );
  } catch (error) {
    // Логируем сбой выборки и возвращаем клиенту HTTP 500
    console.error("Ошибка загрузки возвратов ПВЗ GET /api/pvz/returns:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить возвраты ПВЗ.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик POST /api/pvz/returns — поиск заявки на возврат по 7-значному коду (action="lookup")
 * либо ее приемка на ПВЗ (action="accept") с запуском обратной отгрузки на склад.
 */
export async function POST(request: Request) {
  try {
    // Проверяем роль работника ПВЗ и наличие закрепленного пункта выдачи
    const auth = await requireRole(["pvz_worker"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    if (!auth.user.assigned_pvz_id) {
      return NextResponse.json(
        { error: "Работник не привязан к пункту выдачи." },
        { status: 403 }
      );
    }

    // Безопасно разбираем тело JSON-запроса и проверяем, что это объект
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    // Определяем режим работы (поиск или приемка) и очищаем введенный код возврата
    const raw = body as Record<string, unknown>;
    const action = raw.action === "accept" ? "accept" : "lookup";
    const code =
      typeof raw.pvz_return_code === "string" ? raw.pvz_return_code.trim() : "";

    // 1. Валидируем 7-значный цифровой формат кода возврата (отличается от 6-значного кода выдачи)
    if (!/^\d{7}$/.test(code)) {
      return NextResponse.json(
        { error: "Введите ровно 7 цифр кода возврата." },
        { status: 400 }
      );
    }

    // Загружаем заявку на возврат по 7-значному коду вместе с данными заказа, товара и покупателя
    const req = await prisma.returnRequest.findFirst({
      where: { pvz_return_code: code },
      include: {
        order: {
          select: {
            pvz_id: true,
            order_number: true,
            pickup_point: { select: { pvz_code: true } },
          },
        },
        order_item: {
          include: {
            product: { select: { product_id: true, title: true } },
            cell: true,
          },
        },
        buyer: { select: { full_name: true } },
      },
    });

    // Если возврат по такому коду не найден, возвращаем HTTP 404
    if (!req) {
      return NextResponse.json(
        { error: `Возврат с 7-значным кодом «${code}» не найден.` },
        { status: 404 }
      );
    }

    // 2. Проверяем принадлежность заказа пункту выдачи текущего работника
    if (req.order.pvz_id !== auth.user.assigned_pvz_id) {
      return NextResponse.json(
        {
          error: `Возврат привязан к другому пункту выдачи (${req.order.pickup_point.pvz_code}). Приемка здесь невозможна.`,
        },
        { status: 403 }
      );
    }

    // Убеждаемся, что заявка находится строго в статусе ожидания сдачи на ПВЗ
    if (req.status !== "approved_for_pvz") {
      return NextResponse.json(
        {
          error: `Возврат с кодом «${code}» уже принят в ПВЗ или закрыт (текущий статус: ${req.status}).`,
        },
        { status: 409 }
      );
    }

    // В режиме предпросмотра (lookup) возвращаем DTO заявки без изменения состояния БД
    if (action === "lookup") {
      return NextResponse.json(
        { returnRequest: mapPvzReturn(req) },
        { status: 200 }
      );
    }

    // 3. Атомарная приемка возврата от покупателя: смена статуса на warehouse_check + создание обратной отгрузки
    await prisma.$transaction(async (tx) => {
      // Переводим заявку на этап складской проверки
      await tx.returnRequest.update({
        where: { return_id: req.return_id },
        data: { status: "warehouse_check" },
      });

      // Регистрируем обратное отправление (direction="reverse") с трек-номером на базе кода возврата
      await tx.shipment.create({
        data: {
          order_id: req.order_id,
          pvz_worker_id: BigInt(auth.user.user_id),
          tracking_number: `RET-${code}`,
          direction: "reverse",
          status: "in_transit",
          shipped_at: new Date(),
        },
      });
    });

    // Возвращаем подтверждение приемки и новый статус заявки
    return NextResponse.json(
      { ok: true, return_id: Number(req.return_id), status: "warehouse_check" },
      { status: 200 }
    );
  } catch (error) {
    // Логируем ошибку транзакции и возвращаем информативный ответ клиенту
    console.error("Ошибка приемки возврата POST /api/pvz/returns:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось принять возврат в ПВЗ.") },
      { status: 400 }
    );
  }
}
