/**
 * API-обработчик DELETE /api/seller/products/[id] — удаление карточки товара продавцом.
 *
 * Проверяет:
 * 1) роль seller и принадлежность карточки одному из юрлиц текущего продавца;
 * 2) отсутствие активных заказов в пути/обработке (и исторических позиций в order_items);
 * 3) при отсутствии заказов атомарно удаляет связанные строки из cart_items,
 *    inventory и саму карточку в products.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";

/** Статусы заказов, считающихся активными (в обработке, комплектации или доставке) */
const ACTIVE_ORDER_STATUSES = [
  "awaiting_payment",
  "awaiting_payment_pvz",
  "paid",
  "picking",
  "packed",
  "shipped",
  "in_transit",
  "arrived_pvz",
  "return_in_progress",
];

/**
 * Обработчик DELETE /api/seller/products/[id] — удаляет карточку товара, принадлежащую текущему продавцу.
 * Запрещает удаление при наличии активных или исторических заказов (сохранение ссылочной целостности БД),
 * а в остальных случаях атомарно очищает корзины, складские остатки и запись товара.
 */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Проверка авторизации и роли продавца на сервере
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлекаем и валидируем числовой идентификатор удаляемой карточки из параметров URL
    const { id } = await context.params;
    const productId = parseBigIntParam(id);
    if (!productId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    const userId = BigInt(auth.user.user_id);

    // 2. Загружаем карточку со связанными позициями заказов и проверяем ее принадлежность текущему продавцу
    const product = await prisma.product.findFirst({
      where: {
        product_id: productId,
        seller: { user_id: userId },
      },
      include: {
        order_items: {
          include: {
            order: { select: { status: true, order_number: true } },
          },
        },
      },
    });

    if (!product) {
      return NextResponse.json(
        { error: "Карточка товара не найдена или принадлежит другому продавцу." },
        { status: 404 }
      );
    }

    // 3. Фильтруем позиции заказов и блокируем удаление, если товар участвует в незавершенных заказах
    const activeOrders = product.order_items.filter((oi) =>
      ACTIVE_ORDER_STATUSES.includes(oi.order.status)
    );

    if (activeOrders.length > 0) {
      // Формируем список до 3 уникальных номеров активных заказов для информативного сообщения об ошибке
      const nums = [...new Set(activeOrders.map((a) => a.order.order_number))]
        .slice(0, 3)
        .join(", ");
      return NextResponse.json(
        {
          error: `Невозможно удалить карточку «${product.title}»: по товару есть активные заказы в обработке или доставке (${nums}).`,
        },
        { status: 409 }
      );
    }

    // 4. Проверяем наличие завершенных заказов в истории (ограничение внешнего ключа FK order_items -> products)
    if (product.order_items.length > 0) {
      return NextResponse.json(
        {
          error: `Невозможно удалить карточку «${product.title}»: товар участвует в истории завершенных заказов (${product.order_items.length} поз.). Вы можете обнулить его остаток на складе.`,
        },
        { status: 409 }
      );
    }

    // 5. Атомарно удаляем позиции из корзин покупателей, складские остатки и саму карточку товара в транзакции
    await prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({ where: { product_id: productId } });
      await tx.inventory.deleteMany({ where: { product_id: productId } });
      await tx.product.delete({ where: { product_id: productId } });
    });

    // Возвращаем подтверждение удаления и идентификатор удаленной карточки
    return NextResponse.json(
      { ok: true, deleted_product_id: Number(productId) },
      { status: 200 }
    );
  } catch (error) {
    // Логируем сбой удаления и возвращаем клиенту HTTP 500
    console.error("Ошибка удаления товара DELETE /api/seller/products/[id]:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось удалить карточку товара.") },
      { status: 500 }
    );
  }
}
