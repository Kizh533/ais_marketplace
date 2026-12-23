/**
 * Типы DTO, справочники статусов и утилиты форматирования предметной области
 * АИС маркетплейса (синхронизированы со схемой БД prisma/schema.prisma).
 *
 * На Этапе 2 все моковые массивы удалены — данные загружаются из MS SQL Server
 * через серверные API-роуты (app/api/**).
 */

// ============================================================================
// Перечисляемые строковые типы предметной области (статусы и роли)
// ============================================================================

/** Коды ролей пользователей системы (RBAC) */
export type RoleCode =
  | "buyer"
  | "seller"
  | "moderator"
  | "logistics_operator"
  | "pvz_worker";

/** Налоговый статус продавца (самозанятый / ИП / ООО) */
export type TaxStatus = "self_employed" | "ie" | "llc";
/** Статус верификации профиля продавца */
export type VerificationStatus = "pending" | "verified" | "blocked";
/** Статус рассмотрения заявки продавца на онбординг */
export type OnboardingStatus = "in_review" | "approved" | "rejected";
/** Статус модерации карточки товара */
export type ModerationStatus =
  | "draft"
  | "pending_moderation"
  | "published"
  | "rejected"
  | "blocked";
/** Направление логистического отправления (прямое к ПВЗ или обратное на склад) */
export type ShipmentDirection = "forward" | "reverse";
/** Этап движения логистического отправления */
export type ShipmentStatus =
  | "picking"
  | "packed"
  | "in_transit"
  | "arrived_pvz"
  | "returned_warehouse";
/** Способ оплаты заказа (предоплата на эскроу или оплата при получении в ПВЗ) */
export type PaymentMethod = "online_escrow" | "pay_at_pvz";
/** Статус жизненного цикла заказа покупателя */
export type OrderStatus =
  | "awaiting_payment"
  | "awaiting_payment_pvz"
  | "paid"
  | "picking"
  | "packed"
  | "shipped"
  | "in_transit"
  | "arrived_pvz"
  | "issued"
  | "rejected_at_pvz"
  | "cancelled"
  | "return_in_progress"
  | "returned";
/** Статус отдельной товарной позиции в составе заказа */
export type OrderItemStatus =
  | "active"
  | "purchased"
  | "rejected_at_pvz"
  | "returned";
/** Статус удержания денежных средств на эскроу-счете */
export type EscrowStatus =
  | "pending"
  | "frozen"
  | "released"
  | "partial_refund"
  | "refunded";
/** Статус заявки на возврат товара после выдачи */
export type ReturnStatus =
  | "created"
  | "approved_for_pvz"
  | "approved"
  | "rejected"
  | "in_arbitration"
  | "warehouse_check"
  | "completed"
  | "closed_rejected";
/** Статус арбитражного спора по отклоненному возврату */
export type DisputeStatus = "open" | "resolved_buyer" | "resolved_seller";

// ============================================================================
// Интерфейсы DTO для обмена данными между API и клиентскими компонентами
// ============================================================================

/** Обязательные декларации и согласия продавца при подаче заявки на онбординг */
export interface OnboardingDeclarations {
  no_criminal_record: boolean;
  no_overdue_debt: boolean;
  no_bankruptcy: boolean;
  pd_consent_152fz: boolean;
}

/** Результаты автоматизированной проверки кандидата по государственным реестрам */
export interface GovCheckResult {
  fssp: "passed" | "failed" | "pending";
  mvd_passport: "passed" | "failed" | "pending";
  rosfinmonitoring: "passed" | "failed" | "pending";
  checked_at: string | null;
  details: string;
}

/** DTO категории товаров со ставкой комиссии маркетплейса */
export interface CategoryDTO {
  category_id: number;
  parent_id: number | null;
  category_name: string;
  is_leaf: boolean;
  commission_rate: number;
}

/** DTO ячейки адресного хранения на складе (зона-стеллаж-полка-ячейка) */
export interface StorageCellDTO {
  cell_id: number;
  seller_id: number | null;
  zone: string;
  rack: string;
  shelf: string;
  bin: string;
  is_active: boolean;
}

/** DTO пункта выдачи заказов (ПВЗ) */
export interface PickupPointDTO {
  pvz_id: number;
  pvz_code: string;
  city: string;
  address: string;
  work_hours: string;
  storage_days: number;
  is_active: boolean;
}

/** DTO верифицированного профиля продавца */
export interface SellerProfileDTO {
  seller_id: number;
  user_id: number;
  tax_status: TaxStatus;
  inn: string;
  legal_name: string;
  payout_requisites: string;
  verification_status: VerificationStatus;
  is_risky: boolean;
  rating: number;
  created_at: string;
}

/** DTO заявки на онбординг и комплаенс-проверку продавца */
export interface OnboardingApplicationDTO {
  application_id: number;
  user_id: number;
  moderator_id: number | null;
  tax_status: TaxStatus;
  inn: string;
  legal_name: string;
  payout_requisites: string;
  documents_url: string | null;
  declarations_json: string;
  gov_checks_json: string | null;
  status: OnboardingStatus;
  decision_reason: string | null;
  created_at: string;
  decided_at: string | null;
}

/** DTO карточки товара с агрегированными складскими остатками и данными продавца */
export interface ProductDTO {
  product_id: number;
  seller_id: number;
  seller_legal_name: string;
  seller_rating: number;
  seller_is_risky: boolean;
  category_id: number;
  category_name: string;
  commission_rate: number;
  sku_code: string;
  title: string;
  description: string;
  attributes_json: string;
  image_url: string | null;
  price: number;
  moderation_status: ModerationStatus;
  moderation_comment: string | null;
  rating: number;
  updated_at: string;
  quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  cell_id: number | null;
  cell_address: string | null;
}

/** DTO отдельной товарной позиции в заказе */
export interface OrderItemDTO {
  order_item_id: number;
  order_id: number;
  product_id: number;
  product_title: string;
  sku_code: string;
  cell_id: number | null;
  cell_address: string;
  quantity: number;
  unit_price: number;
  commission_rate: number;
  item_status: OrderItemStatus;
}

/** DTO заказа покупателя с реквизитами ПВЗ, эскроу-статусом и списком позиций */
export interface OrderDTO {
  order_id: number;
  order_number: string;
  buyer_id: number;
  buyer_name: string;
  pvz_id: number;
  pvz_code: string;
  pvz_city: string;
  pvz_address: string;
  pvz_storage_days: number;
  status: OrderStatus;
  payment_method: PaymentMethod;
  delivery_fee: number;
  discount_amount: number;
  total_amount: number;
  pickup_code: string | null;
  pickup_code_used: boolean;
  created_at: string;
  issued_at: string | null;
  escrow_status: EscrowStatus | null;
  tracking_number: string | null;
  items: OrderItemDTO[];
}

/** DTO заявки на возврат товара и связанного арбитражного спора (если открыт) */
export interface ReturnRequestDTO {
  return_id: number;
  order_id: number;
  order_number: string;
  pvz_code?: string;
  order_item_id: number;
  product_id: number;
  product_title: string;
  cell_address: string;
  buyer_id: number;
  buyer_name: string;
  reason: string;
  buyer_comment: string | null;
  photo_url: string | null;
  pvz_return_code: string | null; // 7-значный код сдачи возврата в ПВЗ
  status: ReturnStatus;
  seller_decision: string | null;
  seller_reject_reason: string | null;
  inspection_result: string | null;
  refund_amount: number;
  created_at: string;
  dispute: {
    dispute_id: number;
    status: DisputeStatus;
    resolution_comment: string | null;
    opened_at: string;
    resolved_at: string | null;
  } | null;
}

/** DTO строки аналитического отчета о продажах продавца (на основе SQL-представления) */
export interface SalesReportRowDTO {
  product_id: number;
  sku_code: string;
  product_title: string;
  category_name: string;
  commission_rate: number;
  last_sale_date: string | null;
  orders_count: number;
  units_sold: number;
  gross_revenue: number;
  marketplace_commission: number;
  net_seller_payout: number;
}

/** Упрощенная позиция корзины для быстрого поиска количества по product_id */
export interface CartItem {
  product_id: number;
  quantity: number;
}

/** Позиция постоянной корзины из БД с контролем актуального складского остатка */
export interface CartItemDTO {
  cart_item_id: number;
  product_id: number;
  quantity: number;
  product: ProductDTO;
  available_quantity: number;
  is_out_of_stock: boolean;
  is_insufficient: boolean;
}

// ============================================================================
// Справочные подписи статусов и утилиты форматирования
// ============================================================================

/** Справочник русскоязычных подписей статусов заказа */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  awaiting_payment: "Оформлен (ожидает оплаты)",
  awaiting_payment_pvz: "Ожидает оплаты при получении",
  paid: "Оплачен (эскроу)",
  picking: "Комплектация",
  packed: "Укомплектован (готовится к отправке)",
  shipped: "Отгружен",
  in_transit: "В пути доставки",
  arrived_pvz: "Прибыл на ПВЗ",
  issued: "Выдан покупателю",
  rejected_at_pvz: "Отказ при выдаче",
  cancelled: "Отменен",
  return_in_progress: "Возврат оформлен",
  returned: "Возвращен на склад",
};

/** Справочник русскоязычных названий способов оплаты */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  online_escrow: "Онлайн-оплата (эскроу)",
  pay_at_pvz: "Оплата при получении на ПВЗ",
};

/** Справочник русскоязычных подписей статусов эскроу-платежа */
export const ESCROW_STATUS_LABELS: Record<EscrowStatus, string> = {
  pending: "Ожидает оплаты на ПВЗ",
  frozen: "Заморожен (эскроу)",
  released: "Разморожен (выплата продавцу)",
  partial_refund: "Частичный возврат",
  refunded: "Возвращен покупателю",
};

/** Справочник русскоязычных подписей статусов модерации товара */
export const MODERATION_STATUS_LABELS: Record<ModerationStatus, string> = {
  draft: "Черновик",
  pending_moderation: "На модерации",
  published: "Опубликован",
  rejected: "Отклонен",
  blocked: "Заблокирован",
};

/** Справочник русскоязычных подписей статусов заявки на возврат */
export const RETURN_STATUS_LABELS: Record<ReturnStatus, string> = {
  created: "Создана (ждет продавца)",
  approved_for_pvz: "Одобрена (передайте товар в ПВЗ)",
  approved: "Согласована продавцом",
  rejected: "Отклонена продавцом (72ч на спор)",
  in_arbitration: "В арбитраже модератора",
  warehouse_check: "Принята на ПВЗ (проверка на складе)",
  completed: "Завершена (средства возвращены)",
  closed_rejected: "Закрыта с отказом",
};

/** Справочник русскоязычных наименований налоговых режимов продавцов */
export const TAX_STATUS_LABELS: Record<TaxStatus, string> = {
  self_employed: "Самозанятый (НПД)",
  ie: "Индивидуальный предприниматель (ИП)",
  llc: "Общество с ограниченной ответственностью (ООО)",
};

/** Форматирует адрес складской ячейки по правилу BR-F3 (зона-стеллаж-полка-ячейка) */
export function formatCellAddress(
  cell: { zone: string; rack: string; shelf: string; bin: string } | null | undefined
): string {
  if (!cell) return "Не назначена";
  return `${cell.zone}-${cell.rack}-${cell.shelf}-${cell.bin}`;
}

/** Форматирует денежную сумму в российских рублях */
export function formatRub(amount: number): string {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(Number(amount) || 0);
}

/** Форматирует ISO-дату в читаемый локальный формат ДД.ММ.ГГГГ, ЧЧ:ММ */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
