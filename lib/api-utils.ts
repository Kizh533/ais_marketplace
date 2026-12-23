/**
 * Серверные вспомогательные функции для API-роутов:
 * - извлечение читаемого сообщения из ошибок MS SQL Server (THROW 500xx);
 * - безопасный парсинг числовых идентификаторов из URL-параметров;
 * - маппинг моделей Prisma в плоские DTO-объекты с преобразованием BigInt и Decimal.
 */

import { formatCellAddress, ProductDTO, OrderDTO } from "./mock-data";

/**
 * Извлекает понятное сообщение об ошибке из исключения Prisma / MS SQL Server.
 * Если ошибка пришла из пользовательского THROW в триггере или хранимой процедуре,
 * очищает технические префиксы драйвера и возвращает текст бизнес-ошибки.
 */
export function extractSqlErrorMessage(
  err: unknown,
  fallback = "Внутренняя ошибка при обращении к базе данных."
): string {
  // Проверка на наличие объекта исключения
  if (!err || typeof err !== "object") return fallback;

  // Извлекаем исходный текст ошибки из поля meta.message (Prisma) либо из стандартного поля message
  const rawMsg =
    "meta" in err &&
    err.meta &&
    typeof err.meta === "object" &&
    "message" in err.meta &&
    typeof (err.meta as { message?: unknown }).message === "string"
      ? (err.meta as { message: string }).message
      : "message" in err && typeof (err as { message?: unknown }).message === "string"
      ? (err as { message: string }).message
      : "";

  // Если текст ошибки пустой — возвращаем сообщение по умолчанию
  if (!rawMsg) return fallback;

  // Извлекаем русскоязычное сообщение из THROW SQL Server (если есть)
  const quotedMatch = rawMsg.match(/Message:\s*`([^`]+)`/i);
  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim();
  }

  // Если сообщение короткое и уже содержит русский текст — отдаем его
  if (/[А-Яа-яЁё]/.test(rawMsg) && rawMsg.length < 300) {
    return rawMsg.trim();
  }

  // Ищем строку с кириллицей внутри многострочной ошибки Prisma
  const cyrillicLine = rawMsg
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /[А-Яа-яЁё]/.test(l) && !l.startsWith("at "));
  if (cyrillicLine) {
    return cyrillicLine.replace(/^.*?:\s*/, "").trim();
  }

  // Если понятное русскоязычное сообщение выделить не удалось — возвращаем запасной текст
  return fallback;
}

/** Безопасно парсит положительный BigInt из строкового параметра маршрута */
export function parseBigIntParam(raw: string): bigint | null {
  // Допускаем только непустую строку, состоящую исключительно из цифр
  if (!/^\d+$/.test(raw)) return null;
  try {
    // Преобразуем в BigInt и убеждаемся, что идентификатор строго положительный
    const val = BigInt(raw);
    return val > BigInt(0) ? val : null;
  } catch {
    return null;
  }
}

/** Преобразует запись Prisma Product (с seller, category, inventory) в ProductDTO */
export function mapProductToDTO(p: {
  product_id: bigint;
  seller_id: bigint;
  category_id: number;
  sku_code: string;
  title: string;
  description: string;
  attributes_json: string;
  image_url: string | null;
  price: unknown;
  moderation_status: string;
  moderation_comment: string | null;
  rating: unknown;
  updated_at: Date;
  seller: { legal_name: string; rating: unknown; is_risky: boolean };
  category: { category_name: string; commission_rate: unknown };
  inventory: {
    quantity: number;
    reserved_quantity: number;
    cell_id: number;
    cell: { zone: string; rack: string; shelf: string; bin: string };
  }[];
}): ProductDTO {
  // Суммируем физические и зарезервированные остатки по всем складским ячейкам товара
  const totalQty = p.inventory.reduce((s, inv) => s + inv.quantity, 0);
  const totalRes = p.inventory.reduce((s, inv) => s + inv.reserved_quantity, 0);
  // Берем первую закрепленную ячейку хранения для отображения основного адреса на складе
  const firstInv = p.inventory[0] ?? null;

  // Формируем плоский DTO с приведением BigInt и Decimal к обычным числам JS
  return {
    product_id: Number(p.product_id),
    seller_id: Number(p.seller_id),
    seller_legal_name: p.seller.legal_name,
    seller_rating: Number(p.seller.rating),
    seller_is_risky: p.seller.is_risky,
    category_id: p.category_id,
    category_name: p.category.category_name,
    commission_rate: Number(p.category.commission_rate),
    sku_code: p.sku_code,
    title: p.title,
    description: p.description,
    attributes_json: p.attributes_json,
    image_url: p.image_url,
    price: Number(p.price),
    moderation_status: p.moderation_status as ProductDTO["moderation_status"],
    moderation_comment: p.moderation_comment,
    rating: Number(p.rating),
    updated_at: p.updated_at.toISOString(),
    quantity: totalQty,
    reserved_quantity: totalRes,
    available_quantity: Math.max(0, totalQty - totalRes),
    cell_id: firstInv?.cell_id ?? null,
    cell_address: firstInv ? formatCellAddress(firstInv.cell) : null,
  };
}

/** Преобразует запись Prisma Order (с buyer, pickup_point, items, payments, shipments) в OrderDTO */
export function mapOrderToDTO(o: {
  order_id: bigint;
  order_number: string;
  buyer_id: bigint;
  pvz_id: number;
  status: string;
  payment_method: string;
  delivery_fee: unknown;
  discount_amount: unknown;
  total_amount: unknown;
  pickup_code: string | null;
  pickup_code_used: boolean;
  created_at: Date;
  issued_at: Date | null;
  buyer: { full_name: string };
  pickup_point: {
    pvz_code: string;
    city: string;
    address: string;
    storage_days: number;
  };
  payments: { operation_type: string; escrow_status: string }[];
  shipments: { direction: string; tracking_number: string | null }[];
  items: {
    order_item_id: bigint;
    order_id: bigint;
    product_id: bigint;
    cell_id: number | null;
    quantity: number;
    unit_price: unknown;
    commission_rate: unknown;
    item_status: string;
    product: { title: string; sku_code: string };
    cell: { zone: string; rack: string; shelf: string; bin: string } | null;
  }[];
}): OrderDTO {
  // Находим основную операцию списания (для статуса эскроу) и прямое отправление (для трек-номера)
  const chargePayment = o.payments.find((p) => p.operation_type === "charge");
  const forwardShipment = o.shipments.find((s) => s.direction === "forward");

  // Формируем плоский DTO заказа и преобразуем все вложенные товарные позиции
  return {
    order_id: Number(o.order_id),
    order_number: o.order_number,
    buyer_id: Number(o.buyer_id),
    buyer_name: o.buyer.full_name,
    pvz_id: o.pvz_id,
    pvz_code: o.pickup_point.pvz_code,
    pvz_city: o.pickup_point.city,
    pvz_address: o.pickup_point.address,
    pvz_storage_days: o.pickup_point.storage_days,
    status: o.status as OrderDTO["status"],
    payment_method: o.payment_method as OrderDTO["payment_method"],
    delivery_fee: Number(o.delivery_fee),
    discount_amount: Number(o.discount_amount),
    total_amount: Number(o.total_amount),
    pickup_code: o.pickup_code,
    pickup_code_used: o.pickup_code_used,
    created_at: o.created_at.toISOString(),
    issued_at: o.issued_at ? o.issued_at.toISOString() : null,
    escrow_status: (chargePayment?.escrow_status ??
      null) as OrderDTO["escrow_status"],
    tracking_number: forwardShipment?.tracking_number ?? null,
    items: o.items.map((it) => ({
      order_item_id: Number(it.order_item_id),
      order_id: Number(it.order_id),
      product_id: Number(it.product_id),
      product_title: it.product.title,
      sku_code: it.product.sku_code,
      cell_id: it.cell_id,
      cell_address: formatCellAddress(it.cell),
      quantity: it.quantity,
      unit_price: Number(it.unit_price),
      commission_rate: Number(it.commission_rate),
      item_status: it.item_status as OrderDTO["items"][number]["item_status"],
    })),
  };
}
