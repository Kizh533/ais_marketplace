"use client";

/**
 * Личный кабинет покупателя (/cabinet).
 *
 * Реализует:
 * - редактирование ФИО и телефона профиля (PATCH /api/profile) и выход;
 * - загрузку заказов (GET /api/orders) с автообновлением каждые 5 секунд (polling)
 *   и ручной кнопкой «Обновить статусы» для оперативного получения 6-значного кода ПВЗ;
 * - отмену заказа до отгрузки через sp_CancelOrderByBuyer (POST /api/orders/[id]/cancel);
 * - оформление возврата с загрузкой фото дефекта (POST /api/returns, FormData);
 * - открытие спора в арбитраже (PATCH /api/returns/[id]) и просмотр/скачивание фото.
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  RotateCcw,
  AlertTriangle,
  KeyRound,
  Ban,
  Save,
  LogOut,
  User as UserIcon,
  ImagePlus,
  RefreshCw,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import PhotoModal from "@/components/PhotoModal";
import { isValidRuPhone, formatRuPhoneInput } from "@/lib/validation";
import {
  ORDER_STATUS_LABELS,
  ESCROW_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  OrderDTO,
  OrderStatus,
  ReturnRequestDTO,
  formatRub,
  formatDateTime,
} from "@/lib/mock-data";
import styles from "./page.module.css";

// Типы фильтров для списков заказов и заявок на возврат
type OrderFilter = "all" | "active" | "issued" | "cancelled_or_return";
type ReturnFilter =
  | "all"
  | "pending"
  | "approved"
  | "rejected_dispute"
  | "completed";

// Этапы прямого жизненного цикла заказа для визуального степпера
const FORWARD_STEPS: { key: OrderStatus; label: string }[] = [
  { key: "paid", label: "1. Оформлен / Оплачен" },
  { key: "picking", label: "2. Комплектация" },
  { key: "packed", label: "3. Укомплектован" },
  { key: "shipped", label: "4. Отгружен" },
  { key: "arrived_pvz", label: "5. Прибыл на ПВЗ" },
  { key: "issued", label: "6. Выдан" },
];

// Соответствие статусов заказа порядковому индексу шага на шкале выполнения
const STEP_INDEX: Partial<Record<OrderStatus, number>> = {
  awaiting_payment_pvz: 0,
  paid: 0,
  picking: 1,
  packed: 2,
  shipped: 3,
  in_transit: 3,
  arrived_pvz: 4,
  issued: 5,
};

/** Компонент страницы личного кабинета покупателя (/cabinet) */
export default function BuyerCabinetPage() {
  // Хук маршрутизации Next.js для перенаправления после выхода из аккаунта
  const router = useRouter();
  // Контекст приложения: данные авторизации, профиль и уведомления
  const {
    currentUser,
    activeRole,
    authLoading,
    updateProfile,
    logout,
    notify,
  } = useMarketplace();

  // Список заказов покупателя, загруженный из БД
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  // Список заявок на возврат текущего покупателя
  const [returnRequests, setReturnRequests] = useState<ReturnRequestDTO[]>([]);
  // Флаг первичной загрузки данных кабинета
  const [loading, setLoading] = useState(true);
  // Флаг ручного обновления статусов по кнопке
  const [refreshing, setRefreshing] = useState(false);

  // Поле редактирования ФИО в профиле покупателя
  const [fullName, setFullName] = useState(currentUser?.full_name ?? "");
  // Поле редактирования контактного телефона покупателя
  const [phone, setPhone] = useState(currentUser?.phone ?? "");

  // Синхронизация полей формы профиля при обновлении объекта текущего пользователя
  useEffect(() => {
    setFullName(currentUser?.full_name ?? "");
    setPhone(currentUser?.phone ?? "");
  }, [currentUser]);

  // Активный фильтр списка заказов покупателя
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");
  // Активный фильтр списка заявок на возврат
  const [returnFilter, setReturnFilter] = useState<ReturnFilter>("all");
  // URL фотографии дефекта для просмотра в увеличенном модальном окне
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);

  // Идентификатор заказа, для которого открыта форма возврата
  const [returnOrderId, setReturnOrderId] = useState<number | null>(null);
  // Идентификатор выбранной товарной позиции для возврата
  const [selectedItemId, setSelectedItemId] = useState<number>(0);
  // Выбранная причина возврата товара
  const [returnReason, setReturnReason] = useState<string>(
    "Неисправность / брак"
  );
  // Текстовый комментарий покупателя с описанием дефекта или причины возврата
  const [returnComment, setReturnComment] = useState<string>("");
  // Выбранный файл фотографии дефекта для отправки на сервер
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  // Локальный Data URL для предпросмотра прикрепленной фотографии
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  // Флаг отправки формы создания заявки на возврат
  const [submittingReturn, setSubmittingReturn] = useState(false);

  // Валидация корректности телефона и заполненности профиля перед сохранением
  const phoneValid = isValidRuPhone(phone);
  const profileValid = fullName.trim().length >= 2 && phoneValid;

  /** Загружает актуальные заказы и заявки на возврат из MS SQL Server */
  const fetchCabinetData = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      // Параллельно запрашиваем заказы и заявки на возврат без кеширования
      const [ordRes, retRes] = await Promise.all([
        fetch("/api/orders", { cache: "no-store" }),
        fetch("/api/returns", { cache: "no-store" }),
      ]);
      if (ordRes.ok) {
        const ordData = await ordRes.json();
        setOrders(Array.isArray(ordData.orders) ? ordData.orders : []);
      }
      if (retRes.ok) {
        const retData = await retRes.json();
        setReturnRequests(
          Array.isArray(retData.returnRequests) ? retData.returnRequests : []
        );
      }
    } finally {
      setLoading(false);
      if (!silent) setRefreshing(false);
    }
  }, []);

  // Первичная загрузка + автоматический polling раз в 5 секунд при активной вкладке
  useEffect(() => {
    if (activeRole !== "buyer") {
      setLoading(false);
      return;
    }
    fetchCabinetData(true);

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && !document.hidden) {
        fetchCabinetData(true);
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [activeRole, fetchCabinetData]);

  /** Открывает встроенную форму оформления возврата для выбранного выданного заказа */
  const openReturnForm = (order: OrderDTO) => {
    setReturnOrderId(order.order_id);
    setSelectedItemId(order.items[0]?.order_item_id ?? 0);
    setReturnReason("Неисправность / брак");
    setReturnComment("");
    setPhotoFile(null);
    setPhotoPreviewUrl(null);
  };

  /** Обрабатывает выбор файла фотографии дефекта и формирует превью через FileReader */
  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setPhotoFile(file);
    if (!file) {
      setPhotoPreviewUrl(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setPhotoPreviewUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  /** Отправляет заявку на возврат товара с фото дефекта через POST /api/returns */
  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnOrderId || !selectedItemId) return;
    setSubmittingReturn(true);
    try {
      const fd = new FormData();
      fd.append("order_id", String(returnOrderId));
      fd.append("order_item_id", String(selectedItemId));
      fd.append("reason", returnReason);
      fd.append("buyer_comment", returnComment);
      if (photoFile) {
        fd.append("photo", photoFile);
      }

      // Отправляем multipart-форму заявки на возврат на сервер
      const res = await fetch("/api/returns", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось оформить заявку на возврат.", "error");
        return;
      }

      notify(
        `Заявка на возврат #${data.return_id} отправлена продавцу на согласование.`,
        "success"
      );
      setReturnOrderId(null);
      setPhotoFile(null);
      setPhotoPreviewUrl(null);
      await fetchCabinetData(true);
    } finally {
      setSubmittingReturn(false);
    }
  };

  /** Отменяет заказ до момента отгрузки через серверный маршрут POST /api/orders/[id]/cancel */
  const handleCancelOrder = async (orderId: number, orderNumber: string) => {
    // Запрос на отмену заказа и снятие резерва со склада
    const res = await fetch(`/api/orders/${orderId}/cancel`, {
      method: "POST",
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось отменить заказ.", "error");
      return;
    }
    notify(`Заказ ${orderNumber} отменен, резерв снят.`, "warning");
    await fetchCabinetData(true);
  };

  /** Передает отклоненную продавцом заявку на возврат в арбитраж модератора (BR-A6) */
  const handleOpenDispute = async (returnId: number) => {
    // Запрос на перевод статуса возврата в режим арбитражного спора
    const res = await fetch(`/api/returns/${returnId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open_dispute" }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось открыть спор.", "error");
      return;
    }
    notify(
      `Спор по возврату #${returnId} передан менеджеру по модерации (BR-A6).`,
      "warning"
    );
    await fetchCabinetData(true);
  };

  /** Сохраняет измененные ФИО и телефон покупателя через контекст маркетплейса */
  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileValid) return;
    await updateProfile(fullName, phone);
  };

  /** Завершает сессию пользователя и перенаправляет на страницу авторизации */
  const handleLogout = async () => {
    await logout();
    router.push("/profile");
  };

  // Заглушка на время проверки текущей авторизационной сессии
  if (authLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>;
  }

  // Ограничение доступа: кабинет доступен только авторизованным покупателям
  if (!currentUser || activeRole !== "buyer") {
    return (
      <div className={styles.profileCard}>
        <h1 className={styles.title}>Доступ только для покупателей</h1>
        <p className={styles.subtitle} style={{ marginBottom: 14 }}>
          Авторизуйтесь под ролью «Покупатель» для просмотра заказов и возвратов.
        </p>
        <Link href="/profile" className={styles.btnPrimary}>
          Перейти ко входу
        </Link>
      </div>
    );
  }

  // Фильтрация списка заказов по выбранной вкладке статусов
  const filteredOrders = orders.filter((o) => {
    if (orderFilter === "active") {
      return [
        "awaiting_payment",
        "awaiting_payment_pvz",
        "paid",
        "picking",
        "packed",
        "shipped",
        "in_transit",
        "arrived_pvz",
      ].includes(o.status);
    }
    if (orderFilter === "issued") return o.status === "issued";
    if (orderFilter === "cancelled_or_return") {
      return [
        "cancelled",
        "rejected_at_pvz",
        "return_in_progress",
        "returned",
      ].includes(o.status);
    }
    return true;
  });

  // Фильтрация заявок на возврат по выбранному статусу
  const filteredReturns = returnRequests.filter((r) => {
    if (returnFilter === "all") return true;
    if (returnFilter === "pending") return r.status === "created";
    if (returnFilter === "approved")
      return (
        r.status === "approved_for_pvz" ||
        r.status === "approved" ||
        r.status === "warehouse_check"
      );
    if (returnFilter === "rejected_dispute")
      return r.status === "rejected" || r.status === "in_arbitration";
    return r.status === "completed" || r.status === "closed_rejected";
  });

  return (
    <div>
      {/* Заголовок страницы личного кабинета */}
      <div className={styles.header}>
        <h1 className={styles.title}>Личный кабинет покупателя</h1>
        <p className={styles.subtitle}>
          Управление профилем, автообновление статусов заказов (раз в 5 сек) и
          ВИ «Оформить и обработать заявку на возврат»
        </p>
      </div>

      {/* Блок личных данных и выхода из аккаунта */}
      <section className={styles.profileCard}>
        <div className={styles.profileTop}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontWeight: 700,
            }}
          >
            <UserIcon size={18} color="#2563eb" /> Личные данные
          </div>
          <button
            type="button"
            className={styles.btnDanger}
            onClick={handleLogout}
          >
            <LogOut size={14} /> Выйти из аккаунта
          </button>
        </div>
        <form onSubmit={handleProfileSave}>
          <div className={styles.profileGrid}>
            <div>
              <label style={{ fontSize: 12.5, fontWeight: 600 }}>ФИО</label>
              <input
                className={`${styles.input} ${
                  fullName.trim().length < 2 ? styles.inputInvalid : ""
                }`}
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
              {fullName.trim().length < 2 && (
                <span className={styles.errorHint}>Минимум 2 символа</span>
              )}
            </div>
            <div>
              <label style={{ fontSize: 12.5, fontWeight: 600 }}>
                Email (логин)
              </label>
              <input
                type="email"
                readOnly
                className={styles.input}
                style={{ background: "var(--bg-subtle)" }}
                value={currentUser.email}
              />
            </div>
            <div>
              <label style={{ fontSize: 12.5, fontWeight: 600 }}>Телефон</label>
              <input
                type="tel"
                className={`${styles.input} ${
                  !phoneValid ? styles.inputInvalid : ""
                }`}
                required
                placeholder="+7 (900) 000-00-00"
                value={phone}
                onChange={(e) => setPhone(formatRuPhoneInput(e.target.value))}
              />
              {!phoneValid && (
                <span className={styles.errorHint}>
                  Формат: +7 (XXX) XXX-XX-XX
                </span>
              )}
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <button
              type="submit"
              className={styles.btnPrimary}
              disabled={!profileValid}
            >
              <Save size={14} /> Сохранить личные данные
            </button>
          </div>
        </form>
      </section>

      {/* Заголовок, кнопка обновления и фильтры заказов */}
      <div className={styles.sectionHeader}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h2 className={styles.sectionTitle}>
            Мои заказы ({filteredOrders.length})
          </h2>
          <button
            type="button"
            className={styles.filterPill}
            onClick={() => fetchCabinetData(false)}
            disabled={refreshing}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <RefreshCw size={13} />{" "}
            {refreshing ? "Обновление..." : "Обновить статусы"}
          </button>
        </div>

        <div className={styles.filterPills} role="group" aria-label="Фильтр заказов">
          {(
            [
              ["all", "Все"],
              ["active", "Активные"],
              ["issued", "Выданные"],
              ["cancelled_or_return", "Отмененные / Возврат"],
            ] as [OrderFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setOrderFilter(key)}
              className={`${styles.filterPill} ${
                orderFilter === key ? styles.filterPillActive : ""
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Список карточек заказов покупателя */}
      {loading ? (
        <p style={{ color: "var(--text-muted)" }}>Загрузка заказов из БД...</p>
      ) : (
        <div className={styles.orderList}>
          {filteredOrders.length === 0 ? (
            <p style={{ color: "var(--text-muted)" }}>
              Заказов в выбранной категории нет.
            </p>
          ) : (
            filteredOrders.map((order) => {
              // Определяем индекс текущего этапа и доступность отмены/возврата
              const stepIdx = STEP_INDEX[order.status];
              const canCancel = [
                "awaiting_payment",
                "awaiting_payment_pvz",
                "paid",
                "picking",
                "packed",
              ].includes(order.status);
              const canReturn = order.status === "issued";

              // Подбираем стилевой класс бейджа в зависимости от статуса заказа
              const statusClass =
                order.status === "issued"
                  ? styles.statusSuccess
                  : order.status === "cancelled" ||
                    order.status === "rejected_at_pvz"
                  ? styles.statusDanger
                  : order.status === "return_in_progress"
                  ? styles.statusWarning
                  : "";

              return (
                <article key={order.order_id} className={styles.orderCard}>
                  {/* Шапка карточки заказа: номер, метаданные и бейджи статусов */}
                  <div className={styles.orderTop}>
                    <div>
                      <div className={styles.orderNumber}>
                        Заказ {order.order_number}
                      </div>
                      <div className={styles.orderDate}>
                        Оформлен: {formatDateTime(order.created_at)} •{" "}
                        {PAYMENT_METHOD_LABELS[order.payment_method]} • Сумма:{" "}
                        <strong>{formatRub(order.total_amount)}</strong>
                      </div>
                    </div>
                    <div className={styles.statusBadges}>
                      <span className={`${styles.statusPill} ${statusClass}`}>
                        {ORDER_STATUS_LABELS[order.status]}
                      </span>
                      {order.escrow_status && (
                        <span className={styles.escrowPill}>
                          Оплата: {ESCROW_STATUS_LABELS[order.escrow_status]}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* 6-этапный индикатор жизненного цикла */}
                  {stepIdx !== undefined && (
                    <div className={styles.stepper}>
                      {FORWARD_STEPS.map((st, idx) => (
                        <div
                          key={st.key}
                          className={`${styles.step} ${
                            idx < stepIdx
                              ? styles.stepDone
                              : idx === stepIdx
                              ? styles.stepCurrent
                              : ""
                          }`}
                        >
                          {st.label}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 6-значный код получения на ПВЗ (сгенерирован триггером trg_order_generate_pickup_code) */}
                  {order.status === "arrived_pvz" && order.pickup_code && (
                    <div className={styles.pickupBox}>
                      <div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            fontWeight: 700,
                            color: "#047857",
                          }}
                        >
                          <KeyRound size={16} /> Заказ готов к выдаче на ПВЗ
                        </div>
                        <div
                          style={{
                            fontSize: 13,
                            color: "#334155",
                            marginTop: 2,
                          }}
                        >
                          Назовите этот одноразовый 6-значный код работнику ПВЗ
                          (BR-C7). Срок хранения: {order.pvz_storage_days} дн.
                        </div>
                      </div>
                      <div className={styles.pickupCode}>
                        {order.pickup_code}
                      </div>
                    </div>
                  )}

                  {/* Состав заказа */}
                  <table className={styles.itemsTable}>
                    <thead>
                      <tr>
                        <th>Товар</th>
                        <th>Кол-во</th>
                        <th>Цена</th>
                        <th>Сумма</th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.items.map((item) => (
                        <tr key={item.order_item_id}>
                          <td>{item.product_title}</td>
                          <td>{item.quantity} шт.</td>
                          <td>{formatRub(item.unit_price)}</td>
                          <td>
                            <strong>
                              {formatRub(item.unit_price * item.quantity)}
                            </strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Нижняя панель заказа: адрес ПВЗ и кнопки отмены/возврата */}
                  <div className={styles.orderFooter}>
                    <div className={styles.pvzInfo}>
                      ПВЗ: <strong>{order.pvz_code}</strong> — {order.pvz_city},{" "}
                      {order.pvz_address}
                    </div>

                    <div className={styles.actions}>
                      {canCancel && (
                        <button
                          type="button"
                          className={styles.btnDanger}
                          onClick={() =>
                            handleCancelOrder(
                              order.order_id,
                              order.order_number
                            )
                          }
                        >
                          <Ban size={13} /> Отменить заказ
                        </button>
                      )}
                      {canReturn && (
                        <button
                          type="button"
                          className={styles.btnWarning}
                          onClick={() => openReturnForm(order)}
                        >
                          <RotateCcw size={13} /> Оформить заявку на возврат
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Форма возврата с загрузкой фото на сервер (FormData) */}
                  {returnOrderId === order.order_id && (
                    <form
                      className={styles.returnForm}
                      onSubmit={handleCreateReturn}
                    >
                      <strong>
                        Новая заявка на возврат по заказу {order.order_number}
                      </strong>
                      <div className={styles.fieldRow}>
                        <div>
                          <label style={{ fontSize: 12.5, fontWeight: 600 }}>
                            Позиция для возврата
                          </label>
                          <select
                            className={styles.select}
                            value={selectedItemId}
                            onChange={(e) =>
                              setSelectedItemId(Number(e.target.value))
                            }
                          >
                            {order.items.map((it) => (
                              <option
                                key={it.order_item_id}
                                value={it.order_item_id}
                              >
                                {it.product_title} ({formatRub(it.unit_price)})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label style={{ fontSize: 12.5, fontWeight: 600 }}>
                            Причина возврата
                          </label>
                          <select
                            className={styles.select}
                            value={returnReason}
                            onChange={(e) => setReturnReason(e.target.value)}
                          >
                            <option value="Неисправность / брак">
                              Неисправность / брак
                            </option>
                            <option value="Не подошел товар (в течение 7 дней)">
                              Не подошел товар (ЗоЗПП ст. 26.1, 7 дней)
                            </option>
                            <option value="Несоответствие описанию">
                              Несоответствие описанию
                            </option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label style={{ fontSize: 12.5, fontWeight: 600 }}>
                          Комментарий покупателя
                        </label>
                        <textarea
                          className={styles.textarea}
                          rows={2}
                          required
                          placeholder="Опишите дефект или причину возврата..."
                          value={returnComment}
                          onChange={(e) => setReturnComment(e.target.value)}
                        />
                      </div>

                      <div>
                        <label
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            marginBottom: 4,
                          }}
                        >
                          <ImagePlus size={14} /> Фотография дефекта / товара
                          (сохраняется на сервере)
                        </label>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={handlePhotoChange}
                          className={styles.input}
                        />
                        {photoPreviewUrl && (
                          <img
                            src={photoPreviewUrl}
                            alt="Превью дефекта"
                            className={styles.photoPreview}
                          />
                        )}
                      </div>

                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="submit"
                          className={styles.btnPrimary}
                          disabled={submittingReturn}
                        >
                          {submittingReturn
                            ? "Отправка..."
                            : "Отправить заявку продавцу"}
                        </button>
                        <button
                          type="button"
                          className={styles.btnDanger}
                          onClick={() => setReturnOrderId(null)}
                        >
                          Отмена
                        </button>
                      </div>
                    </form>
                  )}
                </article>
              );
            })
          )}
        </div>
      )}

      {/* Заявки на возврат с фильтром по статусам */}
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>
          Мои заявки на возврат ({filteredReturns.length})
        </h2>
        <div
          className={styles.filterPills}
          role="group"
          aria-label="Фильтр заявок на возврат"
        >
          {(
            [
              ["all", "Все"],
              ["pending", "На рассмотрении"],
              ["approved", "Согласованы"],
              ["rejected_dispute", "Отклонены / В споре"],
              ["completed", "Завершены"],
            ] as [ReturnFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setReturnFilter(key)}
              className={`${styles.filterPill} ${
                returnFilter === key ? styles.filterPillActive : ""
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Список карточек заявок покупателя на возврат */}
      <div className={styles.orderList}>
        {filteredReturns.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>
            Заявок на возврат в выбранном статусе нет.
          </p>
        ) : (
          filteredReturns.map((req) => (
            <div key={req.return_id} className={styles.returnCard}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>
                  Возврат #{req.return_id} • {req.product_title}
                </div>
                <div
                  style={{
                    fontSize: 13,
                    color: "var(--text-secondary)",
                    marginTop: 4,
                  }}
                >
                  Заказ: <code>{req.order_number}</code> • Причина:{" "}
                  <strong>{req.reason}</strong> • Сумма возврата:{" "}
                  <strong>{formatRub(req.refund_amount)}</strong>
                </div>
                {req.buyer_comment && (
                  <div
                    style={{
                      fontSize: 13,
                      color: "var(--text-muted)",
                      marginTop: 4,
                    }}
                  >
                    Комментарий: «{req.buyer_comment}»
                  </div>
                )}
                {req.photo_url && (
                  <div style={{ marginTop: 8 }}>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        marginBottom: 4,
                      }}
                    >
                      Прикрепленное фото дефекта (нажмите для увеличения):
                    </div>
                    <img
                      src={req.photo_url}
                      alt="Фото дефекта"
                      className={styles.photoPreview}
                      style={{ cursor: "zoom-in" }}
                      onClick={() => setPreviewPhoto(req.photo_url)}
                    />
                  </div>
                )}
                {req.seller_reject_reason && (
                  <div className={styles.rejectReasonBox}>
                    <strong>Причина отказа продавца:</strong>{" "}
                    {req.seller_reject_reason}
                  </div>
                )}
                {/* 7-значный код возврата для передачи товара в ПВЗ */}
                {req.status === "approved_for_pvz" && req.pvz_return_code && (
                  <div
                    className={styles.pickupBox}
                    style={{ marginTop: 10, marginBottom: 0 }}
                  >
                    <div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          fontWeight: 700,
                          color: "#047857",
                        }}
                      >
                        <KeyRound size={15} /> Передайте товар в ПВЗ по
                        7-значному коду возврата
                      </div>
                      <div
                        style={{
                          fontSize: 12.5,
                          color: "#334155",
                          marginTop: 2,
                        }}
                      >
                        Назовите этот 7-значный код работнику пункта выдачи{" "}
                        {req.pvz_code ? `(${req.pvz_code}) ` : ""}для отправки
                        товара на склад и возврата средств.
                      </div>
                    </div>
                    <div className={styles.pickupCode}>
                      {req.pvz_return_code}
                    </div>
                  </div>
                )}
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-end",
                  gap: 8,
                }}
              >
                <span
                  className={`${styles.statusPill} ${
                    req.status === "completed"
                      ? styles.statusSuccess
                      : req.status === "rejected" ||
                        req.status === "closed_rejected"
                      ? styles.statusDanger
                      : styles.statusWarning
                  }`}
                >
                  {RETURN_STATUS_LABELS[req.status]}
                </span>

                {req.status === "rejected" && (
                  <button
                    type="button"
                    className={styles.btnDanger}
                    onClick={() => handleOpenDispute(req.return_id)}
                  >
                    <AlertTriangle size={13} /> Открыть спор (арбитраж, BR-A6)
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Модальное окно полноразмерного просмотра фотографии дефекта */}
      <PhotoModal
        src={previewPhoto}
        title="Фотография дефекта (заявка на возврат)"
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
