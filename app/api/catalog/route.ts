/**
 * API-обработчик GET /api/catalog — получение публичного каталога товаров.
 *
 * Возвращает исключительно опубликованные карточки (moderation_status = 'published'),
 * иерархический справочник категорий и актуальные складские остатки (quantity - reserved_quantity).
 * Доступен гостям и всем авторизованным пользователям (ВИ «Поиск и выбор товаров»).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { extractSqlErrorMessage, mapProductToDTO } from "@/lib/api-utils";

/**
 * Обработчик HTTP GET /api/catalog.
 * Параллельно запрашивает витринные товары и категории, преобразует их в клиентские DTO.
 */
export async function GET() {
  try {
    // Параллельная загрузка опубликованных товаров (с продавцом, категорией и остатками)
    // и полного дерева категорий для минимизации времени отклика БД
    const [productsRaw, categoriesRaw] = await Promise.all([
      prisma.product.findMany({
        where: { moderation_status: "published" },
        include: {
          seller: {
            select: { legal_name: true, rating: true, is_risky: true },
          },
          category: {
            select: { category_name: true, commission_rate: true },
          },
          inventory: {
            include: { cell: true },
          },
        },
        orderBy: [{ rating: "desc" }, { product_id: "asc" }],
      }),
      prisma.category.findMany({
        orderBy: [{ parent_id: "asc" }, { category_name: "asc" }],
      }),
    ]);

    // Сериализация записей товаров и категорий в безопасные JSON-совместимые DTO (Decimal -> number)
    const products = productsRaw.map(mapProductToDTO);
    const categories = categoriesRaw.map((c) => ({
      category_id: c.category_id,
      parent_id: c.parent_id,
      category_name: c.category_name,
      is_leaf: c.is_leaf,
      commission_rate: Number(c.commission_rate),
    }));

    // Возврат витрины товаров и справочника категорий со статусом HTTP 200
    return NextResponse.json({ products, categories }, { status: 200 });
  } catch (error) {
    // Логирование сбоя и возврат ошибки HTTP 500 с текстом исключения БД
    console.error("Ошибка загрузки каталога GET /api/catalog:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить каталог товаров.") },
      { status: 500 }
    );
  }
}
