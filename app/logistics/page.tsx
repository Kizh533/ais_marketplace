"use client";

/**
 * Рабочее место оператора логистики и склада (/logistics, ВИ «Комплектовать и отгрузить заказ»).
 *
 * Загружает заказы (GET /api/orders) и возвраты на проверку (GET /api/returns) из MS SQL Server.
 * - Смена статусов выполняется через PATCH /api/orders/[id]/logistics (при переходе в
 *   arrived_pvz триггер trg_order_generate_pickup_code формирует 6-значный код получения).
 * - Приемка возвратов на складе вызывает хранимую процедуру sp_RestockReturnedItem.
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ClipboardList,
  Truck,
  RotateCcw,
  MapPin,
  PackageCheck,
  Undo2,
  CheckCircle2,
  RefreshCw,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import PhotoModal from "@/components/PhotoModal";
import {
  ORDER_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  OrderDTO,
  ReturnRequestDTO,
  formatRub,
} from "@/lib/mock-data";
import styles from "./page.module.css";

// Тип фильтрации заказов в контуре логистики и склада
type LogisticsFilter = "in_work" | "shipped" | "all";

/** Компонент рабочего места оператора логистики и адресного склада (/logistics) */
export default function LogisticsPage() {
  // Контекст маркетплейса: текущий пользователь, роль и всплывающие уведомления
  const { currentUser, activeRole, authLoading, notify } = useMarketplace();

  // Реестр заказов для складской обработки и доставки
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  // Реестр возвратов, поступивших на проверку на склад
  const [returns, setReturns] = useState<ReturnRequestDTO[]>([]);
  // Флаг первичной загрузки данных склада
  const [loading, setLoading] = useState(true);
  // Активный фильтр списка заказов (в работе, отгруженные, все)
  const [filter, setFilter] = useState<LogisticsFilter>("in_work");
  // URL фотографии дефекта для просмотра в модальном окне
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);

  /** Загружает список заказов и возвратов на проверку из API без кеширования */
  const fetchLogisticsData = useCallback(async () => {
    try {
      // Параллельно запрашиваем заказы и заявки на возврат
      const [ordRes, retRes] = await Promise.all([
        fetch("/api/orders", { cache: "no-store" }),
        fetch("/api/returns", { cache: "no-store" }),
      ]);
      if (ordRes.ok) {
        const d = await ordRes.json();
        setOrders(Array.isArray(d.orders) ? d.orders : []);
      }
      if (retRes.ok) {
        const d = await retRes.json();
        setReturns(Array.isArray(d.returnRequests) ? d.returnRequests : []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Загружаем данные склада при подтверждении роли оператора логистики
  useEffect(() => {
    if (activeRole === "logistics_operator") {
      fetchLogisticsData();
    } else {
      setLoading(false);
    }
  }, [activeRole, fetchLogisticsData]);

  /** Переводит заказ на следующий логистический этап через PATCH /api/orders/[id]/logistics */
  const handleAdvanceStage = async (
    orderId: number,
    nextStage: "picking" | "packed" | "shipped" | "arrived_pvz"
  ) => {
    // Отправляем запрос на смену логистического статуса заказа
    const res = await fetch(`/api/orders/${orderId}/logistics`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ next_stage: nextStage }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось изменить статус заказа.", "error");
      return;
    }

    const updated: OrderDTO | null = data.order ?? null;
    if (nextStage === "arrived_pvz" && updated?.pickup_code) {
      notify(
        `Заказ ${updated.order_number} прибыл на ПВЗ. Триггером БД сформирован код получения: ${updated.pickup_code} (BR-A2).`,
        "success"
      );
    } else if (nextStage === "shipped") {
      notify(
        `Заказ ${updated?.order_number ?? ""} отгружен в доставку (трек ${updated?.tracking_number ?? ""}).`,
        "success"
      );
    } else if (nextStage === "packed") {
      notify("Заказ укомплектован и готов к отгрузке.", "success");
    } else {
      notify("Заказ возвращен на комплектацию.", "info");
    }

    await fetchLogisticsData();
  };

  /** Фиксирует результат складской проверки возвращенного товара (приемка, списание или спор) */
  const handleInspectReturn = async (
    returnId: number,
    result: "restocked" | "written_off" | "mismatch"
  ) => {
    // Передаем решение по инспекции возврата на сервер (вызывает sp_RestockReturnedItem при restocked)
    const res = await fetch(`/api/returns/${returnId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "warehouse_inspect", result }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось обработать возврат на складе.", "error");
      return;
    }

    notify(
      result === "restocked"
        ? `Возврат #${returnId} принят в ячейку, остаток пополнен, средства возвращены покупателю.`
        : result === "written_off"
        ? `Возврат #${returnId} списан как брак, средства возвращены покупателю.`
        : `Несоответствие по возврату #${returnId}: открыт спор в арбитраже модератора.`,
      result === "mismatch" ? "warning" : "success"
    );
    await fetchLogisticsData();
  };

  // Заглушка на время проверки авторизационной сессии
  if (authLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>;
  }

  // Проверка прав доступа: раздел открыт только оператору логистики
  if (!currentUser || activeRole !== "logistics_operator") {
    return (
      <div className={styles.orderCard}>
        <h1 className={styles.title}>Доступ только для оператора логистики</h1>
        <p className={styles.subtitle} style={{ marginBottom: 14 }}>
          Войдите под учетной записью оператора логистики (
          <code>logistics@market.ru</code>).
        </p>
        <Link href="/profile" className={styles.btnPrimary}>
          Перейти ко входу
        </Link>
      </div>
    );
  }

  // Фильтрация заказов по текущему режиму просмотра оператора
  const filteredOrders = orders.filter((o) => {
    if (filter === "in_work") {
      return ["paid", "awaiting_payment_pvz", "picking", "packed"].includes(
        o.status
      );
    }
    if (filter === "shipped") {
      return ["shipped", "arrived_pvz"].includes(o.status);
    }
    return true;
  });

  return (
    <div>
      {/* Шапка рабочего места логистики и склада */}
      <div className={styles.header}>
        <h1 className={styles.title}>Логистика и адресный склад</h1>
        <p className={styles.subtitle}>
          ВИ «Комплектовать и отгрузить заказ» • Pick-листы с адресами ячеек{" "}
          <code>зона-стеллаж-полка-ячейка</code> (BR-F3) и приемка возвратов
        </p>
      </div>

      {/* Заголовок и фильтр реестра заказов */}
      <div className={styles.sectionHeader}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h2 className={styles.sectionTitle}>
            <ClipboardList size={19} /> Заказы в контуре склада и доставки (
            {filteredOrders.length})
          </h2>
          <button
            type="button"
            className={styles.filterPill}
            onClick={fetchLogisticsData}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <RefreshCw size={13} /> Обновить
          </button>
        </div>

        <div className={styles.filterPills} role="group" aria-label="Фильтр логистики">
          {(
            [
              ["in_work", "В работе"],
              ["shipped", "Отгруженные"],
              ["all", "Все"],
            ] as [LogisticsFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`${styles.filterPill} ${
                filter === key ? styles.filterPillActive : ""
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Список карточек заказов на комплектацию и отгрузку */}
      {loading ? (
        <p style={{ color: "var(--text-muted)" }}>Загрузка данных склада...</p>
      ) : (
        <div className={styles.cardList}>
          {filteredOrders.length === 0 ? (
            <p style={{ color: "var(--text-muted)" }}>
              Заказов в выбранном фильтре нет.
            </p>
          ) : (
            filteredOrders.map((order) => {
              // Вычисляем допустимые переходы статусов для текущего заказа
              const isPreShipped = [
                "paid",
                "awaiting_payment_pvz",
                "picking",
                "packed",
              ].includes(order.status);
              const isPickingStage = [
                "paid",
                "awaiting_payment_pvz",
                "picking",
              ].includes(order.status);
              const canShip = order.status === "packed";
              const canArrivePvz = order.status === "shipped";
              const displayStatusLabel = isPickingStage
                ? "Комплектация"
                : ORDER_STATUS_LABELS[order.status];

              return (
                <article key={order.order_id} className={styles.orderCard}>
                  {/* Шапка карточки заказа: номер, целевой ПВЗ и статус */}
                  <div className={styles.cardTop}>
                    <div>
                      <div className={styles.orderNum}>{order.order_number}</div>
                      <div className={styles.meta}>
                        <MapPin size={13} style={{ verticalAlign: "-2px" }} />{" "}
                        Назначение: <strong>{order.pvz_code}</strong> (
                        {order.pvz_address}) •{" "}
                        {PAYMENT_METHOD_LABELS[order.payment_method]}
                        {order.tracking_number &&
                          ` • Трек: ${order.tracking_number}`}
                      </div>
                    </div>
                    <span
                      className={`${styles.badge} ${
                        order.status === "arrived_pvz"
                          ? styles.badgeSuccess
                          : isPickingStage || order.status === "packed"
                          ? styles.badgeWarning
                          : ""
                      }`}
                    >
                      {displayStatusLabel}
                    </span>
                  </div>

                  {/* Pick-лист с адресами хранения */}
                  <div className={styles.pickListBox}>
                    <div className={styles.pickListHeader}>
                      Pick-лист комплектации (адресное хранение BR-F3)
                    </div>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Адрес ячейки</th>
                          <th>SKU</th>
                          <th>Наименование товара</th>
                          <th>Кол-во</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.items.map((item) => (
                          <tr key={item.order_item_id}>
                            <td>
                              <span className={styles.cellAddress}>
                                {item.cell_address}
                              </span>
                            </td>
                            <td>
                              <code>{item.sku_code}</code>
                            </td>
                            <td>{item.product_title}</td>
                            <td>
                              <strong>{item.quantity} шт.</strong>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Пошаговое управление статусом с жесткой блокировкой кнопок */}
                  <div className={styles.workflowBar}>
                    <div className={styles.btnGroup}>
                      {isPickingStage && (
                        <button
                          type="button"
                          className={styles.btnPrimary}
                          onClick={() =>
                            handleAdvanceStage(order.order_id, "packed")
                          }
                        >
                          <CheckCircle2 size={14} /> Укомплектован (готовится к
                          отправке)
                        </button>
                      )}

                      {order.status === "packed" && (
                        <button
                          type="button"
                          className={styles.btnSecondary}
                          onClick={() =>
                            handleAdvanceStage(order.order_id, "picking")
                          }
                        >
                          <Undo2 size={14} /> Вернуть на комплектацию
                        </button>
                      )}

                      {isPreShipped && (
                        <button
                          type="button"
                          className={styles.btnPrimary}
                          disabled={!canShip}
                          title={
                            canShip
                              ? "Передать укомплектованный заказ в доставку"
                              : "Сначала переведите заказ в статус «Укомплектован»"
                          }
                          onClick={() =>
                            handleAdvanceStage(order.order_id, "shipped")
                          }
                        >
                          <Truck size={14} /> Отгрузить в доставку
                        </button>
                      )}

                      {order.status !== "arrived_pvz" && (
                        <button
                          type="button"
                          className={styles.btnSuccess}
                          disabled={!canArrivePvz}
                          title={
                            canArrivePvz
                              ? "Зафиксировать прибытие на ПВЗ (триггер БД сгенерирует 6-значный код)"
                              : "Доступно только после статуса «Отгружен»"
                          }
                          onClick={() =>
                            handleAdvanceStage(order.order_id, "arrived_pvz")
                          }
                        >
                          <PackageCheck size={14} /> Отметить прибытие на ПВЗ
                        </button>
                      )}
                    </div>

                    {order.pickup_code && (
                      <div className={styles.codeChip}>
                        Код ПВЗ (BR-A2): {order.pickup_code}
                      </div>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {/* Проверка возвратов на складе */}
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>
          <RotateCcw size={19} /> Приемка и проверка возвратов на складе (
          {returns.length})
        </h2>
      </div>

      {/* Список карточек возвратов, ожидающих складской приемки */}
      <div className={styles.cardList}>
        {returns.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>
            Нет возвратов, ожидающих проверки на складе.
          </p>
        ) : (
          returns.map((req) => (
            <div key={req.return_id} className={styles.orderCard}>
              <div className={styles.cardTop}>
                <div>
                  <div className={styles.orderNum}>
                    Возврат #{req.return_id} — {req.product_title}
                  </div>
                  <div className={styles.meta}>
                    Заказ: <code>{req.order_number}</code> • Ячейка возврата:{" "}
                    <code>{req.cell_address}</code> • Сумма возврата:{" "}
                    <strong>{formatRub(req.refund_amount)}</strong>
                  </div>
                  <div className={styles.meta}>
                    Причина: <strong>{req.reason}</strong>
                    {req.buyer_comment ? ` — «${req.buyer_comment}»` : ""}
                  </div>
                  {req.photo_url && (
                    <img
                      src={req.photo_url}
                      alt="Фото дефекта от покупателя"
                      className={styles.photoThumb}
                      style={{ cursor: "zoom-in" }}
                      title="Нажмите для увеличения и скачивания"
                      onClick={() => setPreviewPhoto(req.photo_url)}
                    />
                  )}
                </div>
                <span
                  className={`${styles.badge} ${
                    req.status === "completed"
                      ? styles.badgeSuccess
                      : styles.badgeWarning
                  }`}
                >
                  {RETURN_STATUS_LABELS[req.status]}
                </span>
              </div>

              {/* Панель действий инспекции возврата на складе */}
              {req.status === "warehouse_check" && (
                <div className={styles.btnGroup}>
                  <button
                    type="button"
                    className={styles.btnSuccess}
                    onClick={() =>
                      handleInspectReturn(req.return_id, "restocked")
                    }
                  >
                    Принять в ячейку (пополнить остаток) + возврат средств
                  </button>
                  <button
                    type="button"
                    className={styles.btnWarning}
                    onClick={() =>
                      handleInspectReturn(req.return_id, "written_off")
                    }
                  >
                    Списать как брак + возврат средств
                  </button>
                  <button
                    type="button"
                    className={styles.btnDanger}
                    onClick={() =>
                      handleInspectReturn(req.return_id, "mismatch")
                    }
                  >
                    Несоответствие товара (передать в арбитраж)
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Модальное окно увеличения фотографии дефекта */}
      <PhotoModal
        src={previewPhoto}
        title="Фотография дефекта (проверка на складе)"
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
