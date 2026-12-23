/**
 * API-обработчик GET /api/moderation — сводные данные для АРМ модерации и арбитража.
 *
 * Доступен строго для роли moderator (бизнес-правило BR-C4).
 * Возвращает заявки онбординга продавцов (включая documents_url для просмотра PDF),
 * все карточки товаров (с маркером рискованных продавцов BR-A7) и заявки на возврат
 * со связанными арбитражными спорами.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, mapProductToDTO } from "@/lib/api-utils";
import { formatCellAddress } from "@/lib/mock-data";

/**
 * Обработчик HTTP GET /api/moderation.
 * Выполняет авторизацию модератора и параллельно загружает три рабочие очереди:
 * онбординг продавцов, карточки товаров и возвраты со спорами.
 */
export async function GET() {
  try {
    // 1. Строгий контроль доступа по роли moderator (BR-C4)
    const auth = await requireRole(["moderator"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // 2. Параллельная выборка заявок онбординга, карточек товаров и заявок на возврат из БД
    const [onboardingAppsRaw, productsRaw, returnsRaw] = await Promise.all([
      // Заявки на регистрацию и верификацию продавцов (от новых к старым)
      prisma.onboardingApplication.findMany({
        orderBy: { created_at: "desc" },
      }),
      // Все карточки товаров (включая черновики, на модерации, отклоненные и заблокированные)
      prisma.product.findMany({
        include: {
          seller: { select: { legal_name: true, rating: true, is_risky: true } },
          category: { select: { category_name: true, commission_rate: true } },
          inventory: { include: { cell: true } },
        },
        orderBy: { updated_at: "desc" },
      }),
      // Заявки на возврат с данными заказа, позиции, складской ячейки, покупателя и спора
      prisma.returnRequest.findMany({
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
      }),
    ]);

    // 3. Преобразование заявок онбординга в JSON-совместимый DTO (BigInt -> number, Date -> ISO)
    const onboardingApps = onboardingAppsRaw.map((a) => ({
      application_id: Number(a.application_id),
      user_id: Number(a.user_id),
      moderator_id: a.moderator_id ? Number(a.moderator_id) : null,
      tax_status: a.tax_status,
      inn: a.inn,
      legal_name: a.legal_name,
      payout_requisites: a.payout_requisites,
      documents_url: a.documents_url,
      declarations_json: a.declarations_json,
      gov_checks_json: a.gov_checks_json,
      status: a.status,
      decision_reason: a.decision_reason,
      created_at: a.created_at.toISOString(),
      decided_at: a.decided_at ? a.decided_at.toISOString() : null,
    }));

    // Преобразование заявок на возврат и вложенных споров в плоский формат для UI арбитража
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

    // Возврат агрегированного набора данных панели модерации (HTTP 200)
    return NextResponse.json(
      {
        onboardingApps,
        products: productsRaw.map(mapProductToDTO),
        returnRequests,
      },
      { status: 200 }
    );
  } catch (error) {
    // Логирование ошибки и возврат HTTP 500 с извлечением сообщения SQL Server
    console.error("Ошибка загрузки модерации GET /api/moderation:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить данные модерации.") },
      { status: 500 }
    );
  }
}
