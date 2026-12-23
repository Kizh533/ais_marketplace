/**
 * API-обработчик GET /api/seller — сводные данные для личного кабинета продавца.
 *
 * Возвращает привязанные к текущему продавцу юрлица (seller_profiles),
 * заявки на онбординг (onboarding_applications), его карточки товаров
 * (с датой обновления updated_at и остатками), справочник листовых категорий
 * и активные ячейки адресного хранения.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, mapProductToDTO } from "@/lib/api-utils";

/**
 * Обработчик GET /api/seller — агрегирует все данные, необходимые для работы личного кабинета продавца:
 * профили его юридических лиц, историю заявок на онбординг, карточки товаров,
 * дерево и листовой список категорий, а также закрепленные за продавцом складские ячейки.
 */
export async function GET() {
  try {
    // Проверяем авторизацию и принадлежность пользователя к роли продавца
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const userId = BigInt(auth.user.user_id);

    // Параллельно загружаем независимые справочники и профильные таблицы текущего продавца
    const [
      sellerProfilesRaw,
      onboardingAppsRaw,
      categoriesRaw,
      storageCellsRaw,
    ] = await Promise.all([
      // Профили юридических лиц/ИП, принадлежащих текущему пользователю
      prisma.sellerProfile.findMany({
        where: { user_id: userId },
        orderBy: { created_at: "asc" },
      }),
      // Заявки на онбординг, поданные данным пользователем
      prisma.onboardingApplication.findMany({
        where: { user_id: userId },
        orderBy: { created_at: "desc" },
      }),
      // Полный справочник категорий товаров (родительских и листовых)
      prisma.category.findMany({
        orderBy: [{ parent_id: "asc" }, { category_name: "asc" }],
      }),
      // Активные складские ячейки адресного хранения
      prisma.storageCell.findMany({
        where: { is_active: true },
        orderBy: [{ zone: "asc" }, { rack: "asc" }, { shelf: "asc" }, { bin: "asc" }],
      }),
    ]);

    // Собираем идентификаторы всех верифицированных и неверифицированных юрлиц продавца
    const sellerIds = sellerProfilesRaw.map((s) => s.seller_id);

    // Загружаем только те активные складские ячейки, которые закреплены за юрлицами данного продавца
    const sellerCellsRaw =
      sellerIds.length > 0
        ? await prisma.storageCell.findMany({
            where: { is_active: true, seller_id: { in: sellerIds } },
            orderBy: [
              { zone: "asc" },
              { rack: "asc" },
              { shelf: "asc" },
              { bin: "asc" },
            ],
          })
        : [];

    // Преобразуем складские ячейки в плоский JSON-формат
    const storageCells = sellerCellsRaw.map((c) => ({
      cell_id: c.cell_id,
      seller_id: c.seller_id ? Number(c.seller_id) : null,
      zone: c.zone,
      rack: c.rack,
      shelf: c.shelf,
      bin: c.bin,
      is_active: c.is_active,
    }));

    // Загружаем все карточки товаров по юрлицам продавца с подгрузкой категорий, остатков и ячеек
    const productsRaw =
      sellerIds.length > 0
        ? await prisma.product.findMany({
            where: { seller_id: { in: sellerIds } },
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
            orderBy: { updated_at: "desc" },
          })
        : [];

    // Сериализуем профили юрлиц продавца (конвертируем BigInt, Decimal и Date)
    const sellerProfiles = sellerProfilesRaw.map((s) => ({
      seller_id: Number(s.seller_id),
      user_id: Number(s.user_id),
      tax_status: s.tax_status,
      inn: s.inn,
      legal_name: s.legal_name,
      payout_requisites: s.payout_requisites,
      verification_status: s.verification_status,
      is_risky: s.is_risky,
      rating: Number(s.rating),
      created_at: s.created_at.toISOString(),
    }));

    // Сериализуем историю заявок на онбординг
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

    // Формируем полный список категорий (для фильтров) и отдельно список листовых категорий (для создания товаров по BR-F2)
    const allCategories = categoriesRaw.map((c) => ({
      category_id: c.category_id,
      parent_id: c.parent_id,
      category_name: c.category_name,
      is_leaf: c.is_leaf,
      commission_rate: Number(c.commission_rate),
    }));
    const categories = allCategories.filter((c) => c.is_leaf);

    // Возвращаем сводный объект данных личного кабинета продавца
    return NextResponse.json(
      {
        sellerProfiles,
        onboardingApps,
        products: productsRaw.map(mapProductToDTO),
        categories,
        allCategories,
        storageCells,
      },
      { status: 200 }
    );
  } catch (error) {
    // Логируем сбой загрузки кабинета и возвращаем клиенту HTTP 500
    console.error("Ошибка загрузки кабинета продавца GET /api/seller:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить данные продавца.") },
      { status: 500 }
    );
  }
}
