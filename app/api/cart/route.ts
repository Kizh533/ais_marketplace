/**
 * API-обработчик /api/cart — постоянная корзина покупателя в базе данных (таблица cart_items).
 *
 * Обеспечивает сохранение состава корзины между сеансами и перезагрузками страницы (F5),
 * а также актуализацию складских остатков (quantity - reserved_quantity) при каждом обращении:
 * - GET:    возвращает позиции корзины с флагами is_out_of_stock и is_insufficient;
 * - POST:   добавляет товар в корзину (или увеличивает его количество на 1);
 * - PATCH:  изменяет количество товара (по delta или exact quantity; при <= 0 удаляет);
 * - DELETE: удаляет одну позицию (?product_id=...) или полностью очищает корзину.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, mapProductToDTO } from "@/lib/api-utils";
import { CartItemDTO } from "@/lib/mock-data";

/**
 * Вспомогательная функция загрузки актуального содержимого корзины пользователя из БД.
 * Выполняет выборку позиций вместе с карточками товаров, продавцами, категориями и остатками,
 * после чего вычисляет доступное количество и индикаторы нехватки товара.
 */
async function loadUserCart(userId: bigint): Promise<CartItemDTO[]> {
  // Запрос позиций таблицы cart_items текущего покупателя с необходимыми связями
  const rows = await prisma.cartItem.findMany({
    where: { user_id: userId },
    include: {
      product: {
        include: {
          seller: { select: { legal_name: true, rating: true, is_risky: true } },
          category: { select: { category_name: true, commission_rate: true } },
          inventory: { include: { cell: true } },
        },
      },
    },
    orderBy: { cart_item_id: "asc" },
  });

  // Преобразование записей БД в DTO с расчетом свободного остатка и флагов доступности
  return rows.map((row) => {
    const productDto = mapProductToDTO(row.product);
    // Неопубликованные или снятые с продажи товары считаются недоступными (available = 0)
    const available =
      row.product.moderation_status === "published"
        ? productDto.available_quantity
        : 0;

    return {
      cart_item_id: Number(row.cart_item_id),
      product_id: Number(row.product_id),
      quantity: row.quantity,
      product: productDto,
      available_quantity: available,
      is_out_of_stock: available <= 0,
      is_insufficient: available > 0 && row.quantity > available,
    };
  });
}

/**
 * Обработчик HTTP GET /api/cart.
 * Возвращает текущий состав корзины авторизованного покупателя с проверкой остатков.
 */
export async function GET() {
  try {
    // 1. Проверка авторизации и роли: доступ к корзине разрешен только Покупателю (buyer)
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // 2. Загрузка позиций корзины из БД и возврат результата со статусом HTTP 200
    const items = await loadUserCart(BigInt(auth.user.user_id));
    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    // Логирование сбоя и возврат понятного сообщения об ошибке (включая ошибки SQL Server)
    console.error("Ошибка загрузки корзины GET /api/cart:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить корзину.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик HTTP POST /api/cart.
 * Добавляет указанный товар в корзину покупателя либо увеличивает его количество на 1 ед.
 */
export async function POST(request: Request) {
  try {
    // 1. Серверная проверка роли Покупателя
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Разбор JSON-тела запроса и извлечение идентификатора товара
    const body = await request.json().catch(() => null);
    const productIdNum = Number(
      body && typeof body === "object"
        ? (body as Record<string, unknown>).product_id
        : 0
    );

    // Валидация корректности переданного product_id (положительное целое число)
    if (!Number.isInteger(productIdNum) || productIdNum <= 0) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    const userId = BigInt(auth.user.user_id);
    const productId = BigInt(productIdNum);

    // 2. Запрос карточки товара и его складских остатков для проверки доступности
    const product = await prisma.product.findUnique({
      where: { product_id: productId },
      include: { inventory: true },
    });

    // Запрещаем добавление несуществующих или неопубликованных товаров (HTTP 404)
    if (!product || product.moderation_status !== "published") {
      return NextResponse.json(
        { error: "Товар не найден или снят с публикации." },
        { status: 404 }
      );
    }

    // Подсчет суммарного свободного остатка по всем ячейкам хранения (quantity - reserved_quantity)
    const available = product.inventory.reduce(
      (sum, inv) => sum + Math.max(0, inv.quantity - inv.reserved_quantity),
      0
    );

    // Проверка, присутствует ли уже данный товар в корзине покупателя (по составному уникальному ключу)
    const existing = await prisma.cartItem.findUnique({
      where: { user_id_product_id: { user_id: userId, product_id: productId } },
    });

    // Проверка достаточности складского остатка с учетом уже лежащего в корзине количества (HTTP 409)
    const nextQty = (existing?.quantity ?? 0) + 1;
    if (available <= 0 || nextQty > available) {
      return NextResponse.json(
        {
          error:
            available <= 0
              ? "Товар отсутствует в наличии на складе."
              : `На складе доступно не более ${available} шт. данного товара.`,
        },
        { status: 409 }
      );
    }

    // 3. Обновление существующей позиции либо вставка новой записи в таблицу cart_items
    if (existing) {
      await prisma.cartItem.update({
        where: { cart_item_id: existing.cart_item_id },
        data: { quantity: nextQty, updated_at: new Date() },
      });
    } else {
      await prisma.cartItem.create({
        data: { user_id: userId, product_id: productId, quantity: 1 },
      });
    }

    // Возврат обновленного списка позиций корзины со статусом HTTP 200
    const items = await loadUserCart(userId);
    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    // Логирование ошибки и возврат HTTP 500 с извлеченным текстом ошибки БД
    console.error("Ошибка добавления в корзину POST /api/cart:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось добавить товар в корзину.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик HTTP PATCH /api/cart.
 * Изменяет количество выбранного товара в корзине (через дельту delta или точное значение quantity).
 * Если итоговое количество <= 0, позиция удаляется из корзины.
 */
export async function PATCH(request: Request) {
  try {
    // 1. Проверка авторизации и роли Покупателя
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Разбор и первичная проверка структуры JSON-тела запроса
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const productIdNum = Number(raw.product_id);
    const delta = raw.delta !== undefined ? Number(raw.delta) : undefined;
    const exactQty =
      raw.quantity !== undefined ? Number(raw.quantity) : undefined;

    // Валидация идентификатора товара
    if (!Number.isInteger(productIdNum) || productIdNum <= 0) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    const userId = BigInt(auth.user.user_id);
    const productId = BigInt(productIdNum);

    // 2. Поиск целевой позиции в таблице cart_items по составному ключу (user_id, product_id)
    const existing = await prisma.cartItem.findUnique({
      where: { user_id_product_id: { user_id: userId, product_id: productId } },
    });

    // Если позиции уже нет в корзине, идемпотентно возвращаем текущее состояние корзины
    if (!existing) {
      const items = await loadUserCart(userId);
      return NextResponse.json({ items }, { status: 200 });
    }

    // Вычисление нового целевого количества (приоритет у точного значения quantity над дельтой)
    const targetQty =
      exactQty !== undefined
        ? exactQty
        : delta !== undefined
        ? existing.quantity + delta
        : existing.quantity;

    // 3. При снижении количества до 0 и ниже удаляем запись из таблицы cart_items
    if (targetQty <= 0) {
      await prisma.cartItem.delete({
        where: { cart_item_id: existing.cart_item_id },
      });
    } else {
      // При увеличении количества дополнительно проверяем актуальный свободный остаток на складе
      if (targetQty > existing.quantity) {
        const invRows = await prisma.inventory.findMany({
          where: { product_id: productId },
        });
        const available = invRows.reduce(
          (s, inv) => s + Math.max(0, inv.quantity - inv.reserved_quantity),
          0
        );
        if (targetQty > available) {
          return NextResponse.json(
            { error: `Доступно на складе: ${available} шт.` },
            { status: 409 }
          );
        }
      }

      // Фиксация нового количества позиции в таблице cart_items
      await prisma.cartItem.update({
        where: { cart_item_id: existing.cart_item_id },
        data: { quantity: targetQty, updated_at: new Date() },
      });
    }

    // Возврат актуализированной корзины со статусом HTTP 200
    const items = await loadUserCart(userId);
    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    // Логирование и обработка ошибки обновления позиции корзины
    console.error("Ошибка обновления корзины PATCH /api/cart:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить количество товара.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик HTTP DELETE /api/cart.
 * Удаляет конкретный товар (при наличии query-параметра product_id) либо полностью очищает корзину.
 */
export async function DELETE(request: Request) {
  try {
    // 1. Проверка авторизации и роли Покупателя
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const userId = BigInt(auth.user.user_id);
    const url = new URL(request.url);
    const productIdParam = url.searchParams.get("product_id");

    // 2. Удаление одной указанной позиции или массовая очистка всей корзины через deleteMany
    if (productIdParam && /^\d+$/.test(productIdParam)) {
      await prisma.cartItem.deleteMany({
        where: { user_id: userId, product_id: BigInt(productIdParam) },
      });
    } else {
      await prisma.cartItem.deleteMany({
        where: { user_id: userId },
      });
    }

    // Возврат оставшихся позиций корзины со статусом HTTP 200
    const items = await loadUserCart(userId);
    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    // Логирование ошибки удаления и возврат статуса HTTP 500
    console.error("Ошибка удаления из корзины DELETE /api/cart:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось удалить позицию из корзины.") },
      { status: 500 }
    );
  }
}
