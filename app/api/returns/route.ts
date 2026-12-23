/**
 * API-обработчик GET / POST /api/returns — управление заявками на возврат
 * (ВИ «Оформить и обработать заявку на возврат»).
 *
 * GET:
 *   - buyer:              собственные заявки покупателя;
 *   - seller:             заявки по товарам, принадлежащим юрлицам текущего продавца;
 *   - logistics_operator: заявки на проверке на складе и завершенные;
 *   - moderator:          все заявки со связанными спорами.
 *
 * POST (только buyer):
 *   - Принимает FormData (order_id, order_item_id, reason, buyer_comment, photo);
 *   - Сохраняет фото дефекта в public/uploads/returns/ и записывает путь в photo_url;
 *   - Создает ReturnRequest и переводит заказ в статус return_in_progress через updateMany.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { saveUploadedFile } from "@/lib/uploads";
import { extractSqlErrorMessage } from "@/lib/api-utils";
import { formatCellAddress } from "@/lib/mock-data";

/**
 * Обработчик GET /api/returns — возвращает список заявок на возврат с учетом ролевой области видимости.
 * Покупатель видит свои заявки, продавец — заявки по своим товарам, логист — складские возвраты,
 * а модератор получает полный реестр со связанными арбитражными спорами.
 */
export async function GET() {
  try {
    // Проверяем авторизацию и вхождение пользователя в перечень ролей, работающих с возвратами
    const auth = await requireRole([
      "buyer",
      "seller",
      "logistics_operator",
      "moderator",
    ]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { user } = auth;
    const userId = BigInt(user.user_id);

    // Формируем условие фильтрации выборки в зависимости от роли текущего пользователя
    let whereClause: Record<string, unknown> = {};

    if (user.role_code === "buyer") {
      // Покупатель получает только созданные им заявки на возврат
      whereClause = { buyer_id: userId };
    } else if (user.role_code === "seller") {
      // Продавец видит возвраты только по товарам своих юридических лиц
      whereClause = {
        order_item: {
          product: {
            seller: { user_id: userId },
          },
        },
      };
    } else if (user.role_code === "logistics_operator") {
      // Оператор логистики работает с возвратами, поступившими на складскую проверку, в арбитраж или завершенными
      whereClause = {
        status: { in: ["warehouse_check", "completed", "in_arbitration"] },
      };
    }

    // Запрашиваем заявки на возврат из БД с подгрузкой заказа, товара, складской ячейки, покупателя и спора
    const returnsRaw = await prisma.returnRequest.findMany({
      where: whereClause,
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
        dispute: true,
      },
      orderBy: { created_at: "desc" },
    });

    // Преобразуем Prisma-записи в JSON-совместимые DTO-объекты для клиентского интерфейса
    const returnRequests = returnsRaw.map((r) => ({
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
      dispute: r.dispute
        ? {
            dispute_id: Number(r.dispute.dispute_id),
            status: r.dispute.status,
            resolution_comment: r.dispute.resolution_comment,
            opened_at: r.dispute.opened_at.toISOString(),
            resolved_at: r.dispute.resolved_at
              ? r.dispute.resolved_at.toISOString()
              : null,
          }
        : null,
    }));

    // Возвращаем сформированный список заявок на возврат
    return NextResponse.json({ returnRequests }, { status: 200 });
  } catch (error) {
    // Логируем ошибку выборки и возвращаем клиенту HTTP 500
    console.error("Ошибка загрузки возвратов GET /api/returns:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить заявки на возврат.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик POST /api/returns — регистрирует новую заявку на возврат от имени покупателя.
 * Принимает multipart/form-data с опциональной фотографией дефекта, проверяет статус выданного заказа
 * и атомарно создает запись ReturnRequest с переводом заказа в статус return_in_progress.
 */
export async function POST(request: Request) {
  try {
    // Проверяем, что инициатором возврата выступает авторизованный покупатель
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлекаем поля формы и прикрепленный файл фотографии из multipart/form-data
    const formData = await request.formData();
    const orderIdNum = Number(formData.get("order_id"));
    const orderItemIdNum = Number(formData.get("order_item_id"));
    const reason = String(formData.get("reason") ?? "").trim();
    const buyerComment = String(formData.get("buyer_comment") ?? "").trim();
    const photoFile = formData.get("photo");

    // Валидируем наличие корректных идентификаторов заказа, позиции и текстовой причины возврата
    if (
      !Number.isInteger(orderIdNum) ||
      !Number.isInteger(orderItemIdNum) ||
      !reason
    ) {
      return NextResponse.json(
        { error: "Укажите заказ, позицию и причину возврата." },
        { status: 400 }
      );
    }

    const buyerId = BigInt(auth.user.user_id);
    const orderId = BigInt(orderIdNum);
    const orderItemId = BigInt(orderItemIdNum);

    // 1. Загружаем заказ с позициями и проверяем, что он принадлежит текущему покупателю
    const order = await prisma.order.findFirst({
      where: { order_id: orderId, buyer_id: buyerId },
      include: { items: true },
    });

    if (!order) {
      return NextResponse.json({ error: "Заказ не найден." }, { status: 404 });
    }

    // Возврат возможен только после фактической выдачи заказа покупателю (статус 'issued')
    if (order.status !== "issued") {
      return NextResponse.json(
        { error: "Оформить возврат можно только по выданному заказу." },
        { status: 409 }
      );
    }

    // Проверяем, что возвращаемая позиция действительно входит в состав указанного заказа
    const item = order.items.find((i) => i.order_item_id === orderItemId);
    if (!item) {
      return NextResponse.json(
        { error: "Указанная позиция не найдена в составе заказа." },
        { status: 404 }
      );
    }

    // 2. Валидируем и сохраняем прикрепленное фото дефекта на диск в public/uploads/returns/
    let photoUrl: string | null = null;
    if (photoFile instanceof File && photoFile.size > 0) {
      const saved = await saveUploadedFile(photoFile, {
        subfolder: "returns",
        allowedExtensions: [".jpg", ".jpeg", ".png", ".webp"],
        allowedMimePrefixes: ["image/"],
        maxBytes: 5 * 1024 * 1024, // до 5 МБ
      });

      if ("error" in saved) {
        return NextResponse.json({ error: saved.error }, { status: 400 });
      }
      photoUrl = saved.url;
    }

    // 3. Рассчитываем сумму к возврату и атомарно создаем заявку вместе со сменой статуса заказа
    const refundAmount = Number(item.unit_price) * item.quantity;

    const created = await prisma.$transaction(async (tx) => {
      // Создаем новую запись заявки на возврат в начальном статусе 'created'
      const req = await tx.returnRequest.create({
        data: {
          order_id: orderId,
          order_item_id: orderItemId,
          buyer_id: buyerId,
          reason,
          buyer_comment: buyerComment || null,
          photo_url: photoUrl,
          status: "created",
          refund_amount: refundAmount,
        },
      });

      // Используем updateMany без OUTPUT clause для совместимости с триггером AFTER UPDATE на таблице orders
      await tx.order.updateMany({
        where: { order_id: orderId },
        data: { status: "return_in_progress" },
      });

      return req;
    });

    // Возвращаем идентификатор созданной заявки и URL загруженной фотографии со статусом 201 Created
    return NextResponse.json(
      { return_id: Number(created.return_id), photo_url: photoUrl },
      { status: 201 }
    );
  } catch (error) {
    // Логируем сбой создания заявки и возвращаем клиенту ответ HTTP 500
    console.error("Ошибка создания возврата POST /api/returns:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось создать заявку на возврат.") },
      { status: 500 }
    );
  }
}
