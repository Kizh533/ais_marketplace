/**
 * API-обработчик GET /api/pickup-points — получение списка активных пунктов выдачи заказов (ПВЗ).
 *
 * Используется на странице оформления заказа (/cart) для выбора точки доставки,
 * а также в интерфейсе АРМ работника ПВЗ (/pvz).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { extractSqlErrorMessage } from "@/lib/api-utils";

/**
 * Обработчик HTTP GET /api/pickup-points.
 * Запрашивает из БД все действующие пункты выдачи, отсортированные по коду ПВЗ.
 */
export async function GET() {
  try {
    // Выборка только активных пунктов выдачи (is_active = true) из таблицы pickup_points
    const pickupPoints = await prisma.pickupPoint.findMany({
      where: { is_active: true },
      orderBy: { pvz_code: "asc" },
    });

    // Возврат списка ПВЗ со статусом HTTP 200
    return NextResponse.json({ pickupPoints }, { status: 200 });
  } catch (error) {
    // Логирование сбоя и возврат ошибки HTTP 500 с извлечением текста исключения БД
    console.error("Ошибка загрузки ПВЗ GET /api/pickup-points:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить список ПВЗ.") },
      { status: 500 }
    );
  }
}
