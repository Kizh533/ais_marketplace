/**
 * API-обработчик GET / POST /api/orders — просмотр и атомарное оформление заказов.
 *
 * GET (разграничение выборки по ролям):
 *   - buyer:              возвращает только заказы текущего покупателя с 6-значным pickup_code;
 *   - logistics_operator: возвращает заказы в складском и логистическом контуре с pick-листами;
 *   - pvz_worker:         возвращает ТОЛЬКО заказы, закрепленные за assigned_pvz_id работника.
 *
 * POST (только buyer):
 *   - Проверяет обязательное согласие с офертой и обработкой ПД (BR-C2);
 *   - В ACID-транзакции резервирует остатки в таблице inventory (через параметризованный
 *     $executeRaw, чтобы корректно отработал триггер trg_inventory_prevent_negative_available
 *     без конфликта с OUTPUT clause в MS SQL Server);
 *   - Создает записи Order, OrderItem, Payment (frozen / pending) и Shipment;
 *   - Вызывает хранимую процедуру EXEC dbo.sp_CalculateOrderTotals (BR-Cal1, BR-Cal2);
 *   - Автоматически очищает постоянную корзину покупателя в таблице cart_items.
 */

import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, mapOrderToDTO } from "@/lib/api-utils";

/**
 * Генерирует уникальный номер заказа в формате MP-YYYY-MM-DD-XXXXX (бизнес-правило BR-F1)
 * с использованием криптографически стойкого генератора случайных чисел.
 */
function generateOrderNumber(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const suffix = String(crypto.randomInt(10000, 99999));
  return `MP-${y}-${m}-${d}-${suffix}`;
}

/**
 * Единая конфигурация подгружаемых связей (Prisma include) для формирования OrderDTO:
 * покупатель, пункт выдачи, платежи, отгрузки и позиции заказа со складскими ячейками.
 */
const ORDER_INCLUDE = {
  buyer: { select: { full_name: true } },
  pickup_point: {
    select: { pvz_code: true, city: true, address: true, storage_days: true },
  },
  payments: {
    select: { operation_type: true, escrow_status: true },
  },
  shipments: {
    select: { direction: true, tracking_number: true },
  },
  items: {
    include: {
      product: { select: { title: true, sku_code: true } },
      cell: true,
    },
  },
} as const;

/**
 * Обработчик HTTP GET /api/orders.
 * Возвращает список заказов с фильтрацией, определяемой ролью авторизованного пользователя.
 */
export async function GET() {
  try {
    // 1. Проверка авторизации и допустимой роли пользователя на сервере
    const auth = await requireRole([
      "buyer",
      "logistics_operator",
      "pvz_worker",
    ]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { user } = auth;

    // 2. Построение условия фильтрации (WHERE) строго в соответствии с полномочиями роли
    let whereClause: Record<string, unknown> = {};

    if (user.role_code === "buyer") {
      // Покупатель видит только собственные заказы
      whereClause = { buyer_id: BigInt(user.user_id) };
    } else if (user.role_code === "logistics_operator") {
      // Оператор склада и логистики видит заказы в активных складских и магистральных статусах
      whereClause = {
        status: {
          in: [
            "paid",
            "awaiting_payment_pvz",
            "picking",
            "packed",
            "shipped",
            "in_transit",
            "arrived_pvz",
          ],
        },
      };
    } else if (user.role_code === "pvz_worker") {
      // Работник ПВЗ обязан быть привязан к конкретному пункту выдачи (assigned_pvz_id)
      if (!user.assigned_pvz_id) {
        return NextResponse.json(
          { error: "Работник ПВЗ не привязан к пункту выдачи." },
          { status: 403 }
        );
      }
      // Ограничиваем выборку заказами, поступившими или обработанными на данном ПВЗ
      whereClause = {
        pvz_id: user.assigned_pvz_id,
        status: { in: ["arrived_pvz", "issued", "rejected_at_pvz"] },
      };
    }

    // 3. Запрос заказов из таблицы orders с необходимыми связями (сортировка от новых к старым)
    const ordersRaw = await prisma.order.findMany({
      where: whereClause,
      include: ORDER_INCLUDE,
      orderBy: { created_at: "desc" },
    });

    // Преобразование результатов в OrderDTO и возврат статуса HTTP 200
    return NextResponse.json(
      { orders: ordersRaw.map(mapOrderToDTO) },
      { status: 200 }
    );
  } catch (error) {
    // Логирование сбоя и возврат ошибки HTTP 500
    console.error("Ошибка загрузки заказов GET /api/orders:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось загрузить список заказов.") },
      { status: 500 }
    );
  }
}

/**
 * Обработчик HTTP POST /api/orders.
 * Оформляет новый заказ покупателя в рамках единой ACID-транзакции: резервирует остатки,
 * создает заказ, позиции, платеж, отгрузку, пересчитывает итоги через хранимую процедуру
 * и очищает корзину.
 */
export async function POST(request: Request) {
  try {
    // 1. Проверка роли: оформлять заказы имеет право только авторизованный Покупатель (buyer)
    const auth = await requireRole(["buyer"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { user } = auth;

    // Безопасный разбор JSON-тела запроса и первичная проверка типа
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const pvzId = Number(raw.pvz_id);
    const paymentMethod =
      raw.payment_method === "pay_at_pvz" ? "pay_at_pvz" : "online_escrow";
    const offerAccepted = raw.offer_accepted === true;
    const rawItems = Array.isArray(raw.items) ? raw.items : [];

    // 2. Валидация бизнес-правила BR-C2 (обязательное согласие с офертой и обработкой ПД)
    if (!offerAccepted) {
      return NextResponse.json(
        {
          error:
            "Нарушение BR-C2: невозможно оформить заказ без согласия с офертой и обработкой персональных данных.",
        },
        { status: 400 }
      );
    }

    // Валидация идентификатора выбранного пункта выдачи заказов
    if (!Number.isInteger(pvzId) || pvzId <= 0) {
      return NextResponse.json(
        { error: "Выберите корректный пункт выдачи заказов (ПВЗ)." },
        { status: 400 }
      );
    }

    // Проверка, что в заказе присутствует как минимум одна товарная позиция
    if (rawItems.length === 0) {
      return NextResponse.json(
        { error: "Корзина пуста. Добавьте хотя бы один товар." },
        { status: 400 }
      );
    }

    // Нормализация и построчная валидация состава и количества товаров в заказе
    const requestedItems: { product_id: bigint; quantity: number }[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const pid = Number(obj.product_id);
      const qty = Number(obj.quantity);
      if (
        !Number.isInteger(pid) ||
        pid <= 0 ||
        !Number.isInteger(qty) ||
        qty <= 0
      ) {
        return NextResponse.json(
          { error: "Некорректный состав или количество товаров в корзине." },
          { status: 400 }
        );
      }
      requestedItems.push({ product_id: BigInt(pid), quantity: qty });
    }

    // Проверка существования и активности выбранного ПВЗ в таблице pickup_points (HTTP 404)
    const pvz = await prisma.pickupPoint.findUnique({
      where: { pvz_id: pvzId },
    });
    if (!pvz || !pvz.is_active) {
      return NextResponse.json(
        { error: "Выбранный пункт выдачи не найден или неактивен." },
        { status: 404 }
      );
    }

    // 3. Атомарное оформление заказа в рамках ACID-транзакции Prisma
    // При любой ошибке (нехватка остатка, сбой триггера или процедуры) все изменения откатываются
    const createdOrderId = await prisma.$transaction(async (tx) => {
      // Загрузка актуальных опубликованных товаров, ставок комиссии категорий и складских ячеек
      const productIds = requestedItems.map((i) => i.product_id);
      const dbProducts = await tx.product.findMany({
        where: {
          product_id: { in: productIds },
          moderation_status: "published",
        },
        include: {
          category: true,
          inventory: { orderBy: { quantity: "desc" } },
        },
      });

      // Убеждаемся, что все запрошенные товары существуют и не сняты с публикации
      if (dbProducts.length !== productIds.length) {
        throw new Error(
          "Один или несколько товаров в корзине больше не доступны к заказу."
        );
      }

      let subtotal = 0;
      const orderItemsToCreate: {
        product_id: bigint;
        cell_id: number;
        quantity: number;
        unit_price: number;
        commission_rate: number;
      }[] = [];

      // Резервирование товарных остатков в таблице inventory по каждой позиции заказа
      for (const reqItem of requestedItems) {
        const prod = dbProducts.find(
          (p) => p.product_id === reqItem.product_id
        );
        if (!prod) {
          throw new Error("Товар не найден.");
        }

        // Выбор адресной ячейки хранения с достаточным свободным остатком (quantity - reserved_quantity)
        const inv = prod.inventory.find(
          (cell) => cell.quantity - cell.reserved_quantity >= reqItem.quantity
        );
        if (!inv) {
          throw new Error(
            `Недостаточно доступного остатка для товара «${prod.title}».`
          );
        }

        // Увеличиваем резерв параметризованным SQL через $executeRaw (без OUTPUT clause),
        // чтобы корректно сработал триггер MS SQL Server trg_inventory_prevent_negative_available,
        // пресекающий гонку (race condition) и отрицательный свободный остаток
        await tx.$executeRaw`
          UPDATE dbo.inventory
          SET reserved_quantity = reserved_quantity + ${reqItem.quantity},
              updated_at = SYSDATETIMEOFFSET()
          WHERE inventory_id = ${inv.inventory_id}
        `;

        // Фиксация актуальной цены и комиссии категории на момент оформления заказа
        const unitPrice = Number(prod.price);
        subtotal += unitPrice * reqItem.quantity;

        orderItemsToCreate.push({
          product_id: prod.product_id,
          cell_id: inv.cell_id,
          quantity: reqItem.quantity,
          unit_price: unitPrice,
          commission_rate: Number(prod.category.commission_rate),
        });
      }

      // Расчет стоимости доставки (бесплатно при сумме от 10 000 руб.) и генерация номера заказа
      const deliveryFee = subtotal >= 10000 ? 0 : 290;
      const initialTotal = subtotal + deliveryFee;
      const isOnline = paymentMethod === "online_escrow";
      const orderNumber = generateOrderNumber();

      // Создание заголовка заказа в таблице orders
      const order = await tx.order.create({
        data: {
          order_number: orderNumber,
          buyer_id: BigInt(user.user_id),
          pvz_id: pvzId,
          status: isOnline ? "paid" : "awaiting_payment_pvz",
          payment_method: paymentMethod,
          delivery_fee: deliveryFee,
          discount_amount: 0,
          total_amount: initialTotal,
          pickup_code: null,
          pickup_code_used: false,
        },
      });

      // Пакетное создание товарных позиций заказа в таблице order_items с привязкой к ячейкам
      await tx.orderItem.createMany({
        data: orderItemsToCreate.map((it) => ({
          order_id: order.order_id,
          product_id: it.product_id,
          cell_id: it.cell_id,
          quantity: it.quantity,
          unit_price: it.unit_price,
          commission_rate: it.commission_rate,
          item_status: "active",
        })),
      });

      // Регистрация платежной транзакции в таблице payments:
      // при онлайн-оплате средства замораживаются на эскроу (frozen), при оплате на ПВЗ — pending
      await tx.payment.create({
        data: {
          order_id: order.order_id,
          gateway_name: isOnline ? "mock_yukassa" : "pvz_terminal",
          external_tx_id: `${isOnline ? "YK" : "PVZ"}-${Date.now()}-${crypto.randomInt(100, 999)}`,
          operation_type: "charge",
          amount: initialTotal,
          commission_amount: 0,
          escrow_status: isOnline ? "frozen" : "pending",
        },
      });

      // Создание задания на прямую отгрузку (forward / picking) для складского контура
      await tx.shipment.create({
        data: {
          order_id: order.order_id,
          direction: "forward",
          status: "picking",
        },
      });

      // Вызов хранимой процедуры MS SQL Server для серверного пересчета итоговой суммы заказа
      // (BR-Cal1) и комиссии площадки (BR-Cal2) непосредственно в рамках транзакции
      await tx.$executeRaw`
        EXEC dbo.sp_CalculateOrderTotals @order_id = ${order.order_id}
      `;

      // Автоматическая очистка постоянной корзины покупателя в таблице cart_items после заказа
      await tx.cartItem.deleteMany({
        where: { user_id: BigInt(user.user_id) },
      });

      return order.order_id;
    });

    // 4. Повторная загрузка сформированного заказа уже с пересчитанными процедурой суммами
    const fullOrder = await prisma.order.findUnique({
      where: { order_id: createdOrderId },
      include: ORDER_INCLUDE,
    });

    // Возврат созданного заказа в формате OrderDTO со статусом HTTP 201 Created
    return NextResponse.json(
      { order: fullOrder ? mapOrderToDTO(fullOrder) : null },
      { status: 201 }
    );
  } catch (error) {
    // Логирование ошибки транзакции/валидации и возврат HTTP 400 с понятным текстом причины
    console.error("Ошибка оформления заказа POST /api/orders:", error);
    const msg = extractSqlErrorMessage(
      error,
      "Не удалось оформить заказ. Проверьте наличие товаров."
    );
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
