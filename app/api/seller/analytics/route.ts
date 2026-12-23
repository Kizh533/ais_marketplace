/**
 * API-обработчик GET /api/seller/analytics — аналитика продаж и комиссий продавца.
 *
 * Вызывает хранимую процедуру EXEC dbo.sp_GetSellerSalesReport, которая строит отчет
 * по данным реплицированной аналитической базы MarketplaceAnalyticsDB
 * (настроенной скриптом 04_replication.sql), разгружая основную OLTP-БД MarketplaceDB.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage } from "@/lib/api-utils";
import { SalesReportRowDTO } from "@/lib/mock-data";

/** Типизация «сырой» строки результата, возвращаемого хранимой процедурой sp_GetSellerSalesReport */
interface RawSalesRow {
  product_id: bigint;
  sku_code: string;
  product_title: string;
  category_name: string;
  commission_rate?: unknown;
  last_sale_date?: Date | string | null;
  orders_count: number;
  units_sold: number;
  gross_revenue: unknown;
  marketplace_commission: unknown;
  net_seller_payout: unknown;
}

/**
 * Обработчик GET /api/seller/analytics — формирует аналитический отчет по продажам и комиссиям продавца.
 * Поддерживает фильтрацию по юрлицу (seller_id), категории (category_id) и диапазону дат (date_from, date_to),
 * обращаясь к реплицированной аналитической базе MarketplaceAnalyticsDB через хранимую процедуру.
 */
export async function GET(request: Request) {
  try {
    // Проверяем авторизацию и принадлежность пользователя к роли продавца
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const userId = BigInt(auth.user.user_id);
    // Получаем список верифицированных профилей юрлиц текущего продавца
    const sellerProfiles = await prisma.sellerProfile.findMany({
      where: { user_id: userId, verification_status: "verified" },
      orderBy: { seller_id: "asc" },
    });

    // Если у продавца пока нет верифицированных юрлиц, возвращаем пустой отчет с нулевыми итогами
    if (sellerProfiles.length === 0) {
      return NextResponse.json(
        {
          rows: [],
          summary: {
            orders_count: 0,
            units_sold: 0,
            gross_revenue: 0,
            marketplace_commission: 0,
            net_seller_payout: 0,
          },
          source: "MarketplaceAnalyticsDB (реплика)",
        },
        { status: 200 }
      );
    }

    // Извлекаем query-параметры фильтрации из URL запроса
    const url = new URL(request.url);
    const sellerIdParam = url.searchParams.get("seller_id");
    const categoryIdParam = url.searchParams.get("category_id");
    const dateFromParam = url.searchParams.get("date_from");
    const dateToParam = url.searchParams.get("date_to");

    // Валидируем необязательный фильтр категории (учитывает и родительские, и листовые категории)
    const categoryId =
      categoryIdParam && /^\d+$/.test(categoryIdParam)
        ? Number(categoryIdParam)
        : null;

    // Определяем целевой список юрлиц продавца: конкретное выбранное либо все доступные
    const targetProfiles =
      sellerIdParam && /^\d+$/.test(sellerIdParam)
        ? sellerProfiles.filter(
            (s) => s.seller_id === BigInt(sellerIdParam)
          )
        : sellerProfiles;

    // Пресекаем попытку запросить аналитику по чужому идентификатору продавца
    if (targetProfiles.length === 0) {
      return NextResponse.json(
        { error: "Указанное юрлицо не принадлежит текущему продавцу." },
        { status: 403 }
      );
    }

    // Задаем границы отчетного периода (по умолчанию — последние 90 календарных дней)
    const dateFrom = dateFromParam
      ? new Date(`${dateFromParam}T00:00:00Z`)
      : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const dateTo = dateToParam
      ? new Date(`${dateToParam}T23:59:59Z`)
      : new Date();

    // Поочередно вызываем хранимую процедуру sp_GetSellerSalesReport (читает данные из реплики MarketplaceAnalyticsDB)
    const allRows: SalesReportRowDTO[] = [];
    for (const sp of targetProfiles) {
      const rawRows = await prisma.$queryRaw<RawSalesRow[]>`
        EXEC dbo.sp_GetSellerSalesReport
          @seller_id = ${sp.seller_id},
          @date_from = ${dateFrom},
          @date_to = ${dateTo},
          @category_id = ${categoryId}
      `;

      // Приводим числовые и строковые поля SQL-выборки к клиентскому формату SalesReportRowDTO
      for (const r of rawRows) {
        allRows.push({
          product_id: Number(r.product_id),
          sku_code: r.sku_code,
          product_title: r.product_title,
          category_name: r.category_name,
          commission_rate: Number(r.commission_rate ?? 0),
          last_sale_date: r.last_sale_date
            ? new Date(r.last_sale_date).toISOString()
            : null,
          orders_count: Number(r.orders_count),
          units_sold: Number(r.units_sold),
          gross_revenue: Number(r.gross_revenue),
          marketplace_commission: Number(r.marketplace_commission),
          net_seller_payout: Number(r.net_seller_payout),
        });
      }
    }

    // Агрегируем суммарные показатели по всем строкам отчета (с округлением денежных сумм до копеек)
    const summary = allRows.reduce(
      (acc, row) => ({
        orders_count: acc.orders_count + row.orders_count,
        units_sold: acc.units_sold + row.units_sold,
        gross_revenue: Number((acc.gross_revenue + row.gross_revenue).toFixed(2)),
        marketplace_commission: Number(
          (acc.marketplace_commission + row.marketplace_commission).toFixed(2)
        ),
        net_seller_payout: Number(
          (acc.net_seller_payout + row.net_seller_payout).toFixed(2)
        ),
      }),
      {
        orders_count: 0,
        units_sold: 0,
        gross_revenue: 0,
        marketplace_commission: 0,
        net_seller_payout: 0,
      }
    );

    // Возвращаем детализацию по товарам, сводные метрики и отметку об источнике данных (транзакционная реплика)
    return NextResponse.json(
      {
        rows: allRows,
        summary,
        source: "MarketplaceAnalyticsDB (транзакционная реплика)",
      },
      { status: 200 }
    );
  } catch (error) {
    // Логируем сбой обращения к реплике и возвращаем клиенту диагностическое сообщение
    console.error("Ошибка аналитики GET /api/seller/analytics:", error);
    return NextResponse.json(
      {
        error: extractSqlErrorMessage(
          error,
          "Не удалось получить отчет из MarketplaceAnalyticsDB. Проверьте, что скрипт 04_replication.sql и sp_GetSellerSalesReport выполнены в SSMS."
        ),
      },
      { status: 500 }
    );
  }
}
