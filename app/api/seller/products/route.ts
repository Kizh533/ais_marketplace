/**
 * API-обработчик POST / PATCH /api/seller/products — создание, доработка
 * отклоненных карточек и гибкое управление остатками/резервом на складе.
 *
 * POST (FormData или JSON):
 *   - Проверяет правило BR-C1 (выбранное юрлицо верифицировано);
 *   - Проверяет принадлежность складской ячейки выбранному юрлицу (storage_cells.seller_id);
 *   - Проверяет уникальность sku_code среди товаров продавца (EXEC dbo.sp_CheckSellerSkuUnique);
 *   - Сохраняет загруженное фото товара в public/uploads/products/ и характеристики attributes_json.
 *
 * PATCH:
 *   - Режим "resubmit" (FormData): доработка отклоненной карточки (rejected -> pending_moderation)
 *     с обновлением цены, описания, фото и характеристик через updateMany (триггер updated_at);
 *   - Режим "inventory" (JSON): гибкое управление складом (add_stock, write_off, reserve, unreserve)
 *     через $executeRaw / updateMany (триггер trg_inventory_prevent_negative_available).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { saveUploadedFile } from "@/lib/uploads";
import { extractSqlErrorMessage, mapProductToDTO } from "@/lib/api-utils";

/**
 * Вспомогательная функция проверки уникальности артикула SKU среди ВСЕХ карточек продавца
 * (включая pending_moderation, published, rejected, draft, blocked).
 * В первую очередь обращается к хранимой процедуре dbo.sp_CheckSellerSkuUnique,
 * а при ее недоступности выполняет резервную проверку через Prisma ORM.
 */
async function checkSellerSkuUnique(
  sellerId: bigint,
  skuCode: string,
  excludeProductId: bigint | null = null
): Promise<{ isUnique: boolean; conflictStatus?: string | null }> {
  const normalizedSku = skuCode.trim().toLowerCase();

  try {
    // Основная проверка уникальности артикула на стороне MS SQL Server через хранимую процедуру
    const rows = await prisma.$queryRaw<
      {
        is_unique: boolean | number;
        duplicate_count: number;
        conflict_status?: string | null;
      }[]
    >`
      EXEC dbo.sp_CheckSellerSkuUnique
        @seller_id = ${sellerId},
        @sku_code = ${skuCode.trim()},
        @exclude_product_id = ${excludeProductId}
    `;
    if (rows.length > 0) {
      return {
        isUnique: Boolean(rows[0].is_unique),
        conflictStatus: rows[0].conflict_status ?? null,
      };
    }
  } catch {
    // Резервная проверка на уровне Prisma ORM, если процедура еще не обновлена в SSMS
  }

  // Находим владельца (user_id) профиля продавца для сквозной проверки по всем его юрлицам
  const profile = await prisma.sellerProfile.findUnique({
    where: { seller_id: sellerId },
    select: { user_id: true },
  });

  // Загружаем все SKU данного продавца во всех статусах модерации и сравниваем без учета регистра
  const sellerProducts = await prisma.product.findMany({
    where: {
      ...(excludeProductId ? { product_id: { not: excludeProductId } } : {}),
      seller: { user_id: profile?.user_id },
      moderation_status: {
        in: ["draft", "pending_moderation", "published", "rejected", "blocked"],
      },
    },
    select: { sku_code: true, moderation_status: true },
  });

  // Ищем совпадение нормализованного артикула и возвращаем результат проверки со статусом конфликта
  const conflict = sellerProducts.find(
    (p) => p.sku_code.trim().toLowerCase() === normalizedSku
  );
  return {
    isUnique: !conflict,
    conflictStatus: conflict?.moderation_status ?? null,
  };
}

/**
 * Вспомогательная функция нормализации и валидации JSON-объекта характеристик товара.
 * Если строка пуста — формирует минимальный объект с артикулом; при некорректном JSON выбрасывает ошибку.
 */
function normalizeAttributesJson(raw: string, skuCode: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return JSON.stringify({ Артикул: skuCode });
  }
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Характеристики должны быть JSON-объектом вида {\"Ключ\": \"Значение\"}.");
  }
  return JSON.stringify(parsed);
}

/**
 * Обработчик POST /api/seller/products — создает новую карточку товара и начальный складской остаток.
 * Поддерживает multipart/form-data (с загрузкой изображения) и JSON, проверяет верификацию продавца (BR-C1),
 * закрепление ячейки, уникальность SKU, листовую категорию (BR-F2) и отправляет товар на модерацию.
 */
export async function POST(request: Request) {
  try {
    // 1. Проверка авторизации и роли продавца на сервере
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const contentType = request.headers.get("content-type") ?? "";
    let sellerIdNum = 0;
    let categoryId = 0;
    let cellId = 0;
    let skuCode = "";
    let title = "";
    let description = "";
    let attributesRaw = "";
    let price = 0;
    let quantity = 0;
    let imageUrl: string | null = null;

    // 2. Извлекаем входные данные карточки из multipart/form-data (с загрузкой фото) либо из JSON-тела
    if (contentType.includes("multipart/form-data")) {
      const fd = await request.formData();
      sellerIdNum = Number(fd.get("seller_id"));
      categoryId = Number(fd.get("category_id"));
      cellId = Number(fd.get("cell_id"));
      skuCode = String(fd.get("sku_code") ?? "").trim();
      title = String(fd.get("title") ?? "").trim();
      description = String(fd.get("description") ?? "").trim();
      attributesRaw = String(fd.get("attributes_json") ?? "");
      price = Number(fd.get("price"));
      quantity = Number(fd.get("quantity"));

      // Если передано изображение товара — валидируем формат/размер и сохраняем в public/uploads/products/
      const photoFile = fd.get("image");
      if (photoFile instanceof File && photoFile.size > 0) {
        const saved = await saveUploadedFile(photoFile, {
          subfolder: "products",
          allowedExtensions: [".jpg", ".jpeg", ".png", ".webp"],
          allowedMimePrefixes: ["image/"],
          maxBytes: 5 * 1024 * 1024,
        });
        if ("error" in saved) {
          return NextResponse.json({ error: saved.error }, { status: 400 });
        }
        imageUrl = saved.url;
      }
    } else {
      // Разбираем JSON-запрос при создании карточки без загрузки бинарного файла
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return NextResponse.json(
          { error: "Некорректное тело запроса." },
          { status: 400 }
        );
      }
      const raw = body as Record<string, unknown>;
      sellerIdNum = Number(raw.seller_id);
      categoryId = Number(raw.category_id);
      cellId = Number(raw.cell_id);
      skuCode = typeof raw.sku_code === "string" ? raw.sku_code.trim() : "";
      title = typeof raw.title === "string" ? raw.title.trim() : "";
      description =
        typeof raw.description === "string" ? raw.description.trim() : "";
      attributesRaw =
        typeof raw.attributes_json === "string" ? raw.attributes_json : "";
      price = Number(raw.price);
      quantity = Number(raw.quantity);
    }

    // Валидируем обязательные поля карточки, положительность цены и целочисленность остатка
    if (
      !Number.isInteger(sellerIdNum) ||
      !Number.isInteger(categoryId) ||
      !Number.isInteger(cellId) ||
      !skuCode ||
      !title ||
      !(price > 0) ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    ) {
      return NextResponse.json(
        { error: "Заполните все обязательные поля карточки корректными значениями." },
        { status: 400 }
      );
    }

    // Проверяем синтаксис и структуру JSON-характеристик товара
    let attributesJson: string;
    try {
      attributesJson = normalizeAttributesJson(attributesRaw, skuCode);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Некорректный JSON характеристик." },
        { status: 400 }
      );
    }

    // 3. Проверяем принадлежность и верификацию выбранного юрлица продавца (BR-C1)
    const sellerProfile = await prisma.sellerProfile.findFirst({
      where: {
        seller_id: BigInt(sellerIdNum),
        user_id: BigInt(auth.user.user_id),
      },
    });

    if (!sellerProfile || sellerProfile.verification_status !== "verified") {
      return NextResponse.json(
        {
          error:
            "Нарушение BR-C1: публиковать карточки может только верифицированное юрлицо/ИП продавца.",
        },
        { status: 403 }
      );
    }

    // 4. Проверяем, что выбранная складская ячейка активна и закреплена за данным юрлицом продавца
    const cell = await prisma.storageCell.findFirst({
      where: {
        cell_id: cellId,
        seller_id: sellerProfile.seller_id,
        is_active: true,
      },
    });

    if (!cell) {
      return NextResponse.json(
        {
          error:
            "Выбранная складская ячейка не закреплена за данным юрлицом продавца.",
        },
        { status: 403 }
      );
    }

    // 5. Проверяем уникальность артикула SKU среди всех карточек продавца (включая pending_moderation)
    const skuCheck = await checkSellerSkuUnique(
      sellerProfile.seller_id,
      skuCode
    );
    if (!skuCheck.isUnique) {
      const statusHint =
        skuCheck.conflictStatus === "pending_moderation"
          ? " (карточка с этим артикулом уже находится на модерации)"
          : skuCheck.conflictStatus === "rejected"
          ? " (артикул занят отклоненной карточкой)"
          : "";
      return NextResponse.json(
        {
          error: `Артикул SKU «${skuCode}» уже используется в другой вашей карточке товара${statusHint}. Укажите уникальный SKU.`,
        },
        { status: 409 }
      );
    }

    // 6. Проверяем, что выбранная категория существует и является листовой (BR-F2)
    const category = await prisma.category.findUnique({
      where: { category_id: categoryId },
    });
    if (!category || !category.is_leaf) {
      return NextResponse.json(
        { error: "Нарушение BR-F2: товар должен относиться к листовой категории." },
        { status: 400 }
      );
    }

    // 7. Атомарно создаем карточку товара (с учетом флага рискованного продавца по BR-A7) и стартовый остаток в ячейке
    const createdProductId = await prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          seller_id: sellerProfile.seller_id,
          category_id: categoryId,
          sku_code: skuCode,
          title,
          description:
            description || "Описание товара предоставлено продавцом.",
          attributes_json: attributesJson,
          image_url: imageUrl,
          price,
          moderation_status: "pending_moderation",
          moderation_comment: sellerProfile.is_risky
            ? "Усиленная модерация по BR-A7 (рискованный продавец)."
            : "Ожидает проверки модератором.",
          rating: 0.0,
        },
      });

      // Создаем начальную запись складского остатка с нулевым резервом
      await tx.inventory.create({
        data: {
          product_id: product.product_id,
          cell_id: cellId,
          quantity,
          reserved_quantity: 0,
        },
      });

      return product.product_id;
    });

    // Перечитываем созданную карточку со связями (продавец, категория, остатки) для формирования DTO
    const fullProduct = await prisma.product.findUnique({
      where: { product_id: createdProductId },
      include: {
        seller: { select: { legal_name: true, rating: true, is_risky: true } },
        category: { select: { category_name: true, commission_rate: true } },
        inventory: { include: { cell: true } },
      },
    });

    // Возвращаем созданную карточку товара со статусом HTTP 201 Created
    return NextResponse.json(
      { product: fullProduct ? mapProductToDTO(fullProduct) : null },
      { status: 201 }
    );
  } catch (error) {
    // Логируем ошибку создания товара и возвращаем клиенту HTTP 500
    console.error("Ошибка создания товара POST /api/seller/products:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось создать карточку товара.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик PATCH /api/seller/products — поддерживает два сценария работы продавца с карточкой:
 * 1) multipart/form-data — доработка отклоненной карточки и повторная отправка на модерацию;
 * 2) application/json — складские операции с остатками и резервом (пополнение, списание, резерв, снятие резерва).
 */
export async function PATCH(request: Request) {
  try {
    // Проверяем авторизацию и принадлежность пользователя к роли продавца
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const contentType = request.headers.get("content-type") ?? "";
    const userId = BigInt(auth.user.user_id);

    // РЕЖИМ 1: Доработка отклоненной карточки (FormData) и повторная отправка на модерацию
    if (contentType.includes("multipart/form-data")) {
      // Извлекаем обновленные поля карточки товара из формы
      const fd = await request.formData();
      const productIdNum = Number(fd.get("product_id"));
      const title = String(fd.get("title") ?? "").trim();
      const skuCode = String(fd.get("sku_code") ?? "").trim();
      const description = String(fd.get("description") ?? "").trim();
      const attributesRaw = String(fd.get("attributes_json") ?? "");
      const price = Number(fd.get("price"));

      // Валидируем обязательные поля редактируемой карточки
      if (
        !Number.isInteger(productIdNum) ||
        !title ||
        !skuCode ||
        !(price > 0)
      ) {
        return NextResponse.json(
          { error: "Заполните название, SKU и положительную цену товара." },
          { status: 400 }
        );
      }

      // Проверяем существование карточки и ее принадлежность текущему продавцу
      const product = await prisma.product.findFirst({
        where: {
          product_id: BigInt(productIdNum),
          seller: { user_id: userId },
        },
      });

      if (!product) {
        return NextResponse.json(
          { error: "Карточка товара не найдена." },
          { status: 404 }
        );
      }

      // Проверяем уникальность нового SKU среди остальных карточек продавца (исключая текущую)
      const skuCheck = await checkSellerSkuUnique(
        product.seller_id,
        skuCode,
        product.product_id
      );
      if (!skuCheck.isUnique) {
        return NextResponse.json(
          {
            error: `Артикул SKU «${skuCode}» уже занят в другой вашей карточке товара (в том числе на модерации).`,
          },
          { status: 409 }
        );
      }

      // Валидируем и нормализуем JSON-объект характеристик товара
      let attributesJson: string;
      try {
        attributesJson = normalizeAttributesJson(attributesRaw, skuCode);
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Некорректный JSON характеристик." },
          { status: 400 }
        );
      }

      // При загрузке нового изображения сохраняем его на диск и заменяем URL, иначе сохраняем прежнее фото
      let nextImageUrl = product.image_url;
      const photoFile = fd.get("image");
      if (photoFile instanceof File && photoFile.size > 0) {
        const saved = await saveUploadedFile(photoFile, {
          subfolder: "products",
          allowedExtensions: [".jpg", ".jpeg", ".png", ".webp"],
          allowedMimePrefixes: ["image/"],
          maxBytes: 5 * 1024 * 1024,
        });
        if ("error" in saved) {
          return NextResponse.json({ error: saved.error }, { status: 400 });
        }
        nextImageUrl = saved.url;
      }

      // Обновляем карточку через updateMany (без OUTPUT clause) для совместимости с триггером trg_product_update_timestamp
      await prisma.product.updateMany({
        where: { product_id: product.product_id },
        data: {
          title,
          sku_code: skuCode,
          description: description || product.description,
          price,
          attributes_json: attributesJson,
          image_url: nextImageUrl,
          moderation_status: "pending_moderation",
          moderation_comment: "Повторно отправлена на модерацию после доработки.",
        },
      });

      // Подтверждаем повторную отправку карточки на проверку модератору
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    // РЕЖИМ 2: Гибкое управление остатками, списанием и резервом (JSON)
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    // Извлекаем идентификатор товара, тип складской операции и величину изменения остатка
    const raw = body as Record<string, unknown>;
    const productIdNum = Number(raw.product_id);
    const inventoryAction =
      typeof raw.inventory_action === "string" ? raw.inventory_action : null;
    const amount = Number(raw.amount ?? raw.quantity_delta ?? 0);

    // Валидируем положительный целочисленный идентификатор товара
    if (!Number.isInteger(productIdNum) || productIdNum <= 0) {
      return NextResponse.json(
        { error: "Некорректный идентификатор товара." },
        { status: 400 }
      );
    }

    // Загружаем товар вместе со складским остатком и проверяем права владения продавца
    const product = await prisma.product.findFirst({
      where: {
        product_id: BigInt(productIdNum),
        seller: { user_id: userId },
      },
      include: { inventory: true },
    });

    if (!product) {
      return NextResponse.json(
        { error: "Карточка товара не найдена или принадлежит другому продавцу." },
        { status: 404 }
      );
    }

    // Проверяем наличие привязанной записи складской ячейки
    const inv = product.inventory[0];
    if (!inv) {
      return NextResponse.json(
        { error: "Для товара не найдена запись складской ячейки." },
        { status: 404 }
      );
    }

    // Проверяем, что количество единиц для складской операции — целое положительное число
    if (!Number.isInteger(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "Укажите целое положительное количество единиц." },
        { status: 400 }
      );
    }

    // Вычисляем целевые значения quantity и reserved_quantity с проверкой доступных остатков
    // (на уровне SQL Server триггер trg_inventory_prevent_negative_available дополнительно страхует от ухода в минус)
    let nextQty = inv.quantity;
    let nextReserved = inv.reserved_quantity;

    if (inventoryAction === "add_stock" || !inventoryAction) {
      // Пополнение общего остатка на складе
      nextQty = inv.quantity + amount;
    } else if (inventoryAction === "write_off") {
      // Списание разрешено только в пределах свободного (незарезервированного) остатка
      if (inv.quantity - inv.reserved_quantity < amount) {
        return NextResponse.json(
          {
            error: `Нельзя списать ${amount} шт.: свободный остаток составляет ${
              inv.quantity - inv.reserved_quantity
            } шт.`,
          },
          { status: 409 }
        );
      }
      nextQty = inv.quantity - amount;
    } else if (inventoryAction === "reserve") {
      // Ручное резервирование также ограничено размером свободного остатка
      if (inv.quantity - inv.reserved_quantity < amount) {
        return NextResponse.json(
          {
            error: `Нельзя зарезервировать ${amount} шт.: свободный остаток составляет ${
              inv.quantity - inv.reserved_quantity
            } шт.`,
          },
          { status: 409 }
        );
      }
      nextReserved = inv.reserved_quantity + amount;
    } else if (inventoryAction === "unreserve") {
      // Снятие с резерва не может превышать текущий объем зарезервированных единиц
      if (inv.reserved_quantity < amount) {
        return NextResponse.json(
          {
            error: `В резерве находится только ${inv.reserved_quantity} шт.`,
          },
          { status: 409 }
        );
      }
      nextReserved = inv.reserved_quantity - amount;
    } else {
      return NextResponse.json(
        { error: "Неизвестная складская операция." },
        { status: 400 }
      );
    }

    // Применяем изменения остатков через updateMany (без OUTPUT clause для совместимости с триггером на inventory)
    await prisma.inventory.updateMany({
      where: { inventory_id: inv.inventory_id },
      data: {
        quantity: nextQty,
        reserved_quantity: nextReserved,
        updated_at: new Date(),
      },
    });

    // Обновляем метку времени карточки через updateMany, активируя триггер trg_product_update_timestamp
    await prisma.product.updateMany({
      where: { product_id: product.product_id },
      data: { title: product.title },
    });

    // Возвращаем актуальные значения общего остатка и резерва
    return NextResponse.json(
      { ok: true, quantity: nextQty, reserved_quantity: nextReserved },
      { status: 200 }
    );
  } catch (error) {
    // Логируем ошибку обновления карточки/остатков и возвращаем сообщение из SQL Server
    console.error("Ошибка обновления товара PATCH /api/seller/products:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить карточку товара.") },
      { status: 400 }
    );
  }
}
