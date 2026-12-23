/**
 * API-обработчик PATCH /api/moderation/products/[id] — модерация карточки товара (BR-C4).
 *
 * Доступен строго для роли moderator. Переводит карточку товара в один из целевых статусов
 * (published, rejected или blocked) с необязательным комментарием модератора.
 * Обновление выполняется через updateMany (без OUTPUT clause), чтобы обеспечить
 * совместимость с AFTER UPDATE триггером trg_product_update_timestamp в MS SQL Server.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";

/** Перечень допустимых целевых статусов карточки товара при модерации */
const ALLOWED_STATUSES = ["published", "rejected", "blocked"] as const;

/**
 * Обработчик HTTP PATCH /api/moderation/products/[id].
 * Проверяет права модератора, валидирует целевой статус и обновляет запись товара в БД.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Проверка авторизации и роли moderator (BR-C4)
    const auth = await requireRole(["moderator"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлечение и валидация целочисленного идентификатора товара из параметров маршрута
    const { id } = await context.params;
    const productId = parseBigIntParam(id);
    if (!productId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    // Разбор и первичная проверка JSON-тела запроса
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const status = typeof raw.status === "string" ? raw.status : "";
    const comment = typeof raw.comment === "string" ? raw.comment.trim() : null;

    // 2. Проверка допустимости целевого статуса модерации по белому списку ALLOWED_STATUSES
    if (
      !ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])
    ) {
      return NextResponse.json(
        { error: "Недопустимый статус модерации карточки товара." },
        { status: 400 }
      );
    }

    // 3. Обновление статуса и комментария через updateMany (без OUTPUT clause),
    // так как на таблице products действует триггер MS SQL Server trg_product_update_timestamp,
    // автоматически обновляющий поле updated_at и несовместимый с OUTPUT INSERTED.*
    const updated = await prisma.product.updateMany({
      where: { product_id: productId },
      data: {
        moderation_status: status,
        moderation_comment: comment,
      },
    });

    // Если ни одна строка не была затронута — карточка товара отсутствует в БД (HTTP 404)
    if (updated.count === 0) {
      return NextResponse.json(
        { error: "Карточка товара не найдена." },
        { status: 404 }
      );
    }

    // Возврат подтверждения смены статуса со статусом HTTP 200
    return NextResponse.json({ ok: true, status }, { status: 200 });
  } catch (error) {
    // Логирование сбоя и возврат ошибки HTTP 500 с текстом исключения БД
    console.error(
      "Ошибка модерации карточки PATCH /api/moderation/products/[id]:",
      error
    );
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить статус карточки.") },
      { status: 500 }
    );
  }
}
