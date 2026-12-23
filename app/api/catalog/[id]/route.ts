/**
 * API-обработчик GET /api/catalog/[id] — получение подробной карточки товара.
 *
 * Возвращает полную информацию по опубликованному товару (включая описание,
 * характеристики attributes_json, дату обновления updated_at, сведения о продавце
 * и суммарный доступный остаток на складе).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  extractSqlErrorMessage,
  mapProductToDTO,
  parseBigIntParam,
} from "@/lib/api-utils";

/**
 * Обработчик HTTP GET /api/catalog/[id].
 * Валидирует динамический параметр маршрута id и возвращает карточку товара в формате ProductDTO.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // Извлечение и валидация целочисленного идентификатора товара из параметров маршрута
    const { id } = await context.params;
    const productId = parseBigIntParam(id);
    if (!productId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    // Поиск товара по первичному ключу с подгрузкой профиля продавца, категории и складских ячеек
    const product = await prisma.product.findUnique({
      where: { product_id: productId },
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
    });

    // Скрываем несуществующие, отклоненные, заблокированные и находящиеся на модерации карточки (HTTP 404)
    if (!product || product.moderation_status !== "published") {
      return NextResponse.json(
        { error: "Товар не найден или снят с публикации." },
        { status: 404 }
      );
    }

    // Преобразование модели Prisma в ProductDTO и отправка ответа HTTP 200
    return NextResponse.json(
      { product: mapProductToDTO(product) },
      { status: 200 }
    );
  } catch (error) {
    // Логирование непредвиденной ошибки и возврат статуса HTTP 500
    console.error("Ошибка загрузки карточки товара GET /api/catalog/[id]:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить карточку товара.") },
      { status: 500 }
    );
  }
}
