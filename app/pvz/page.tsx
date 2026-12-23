"use client";

/**
 * Автоматизированное рабочее место работника ПВЗ (/pvz, ВИ «Выдать заказ покупателю»
 * и приемка возвратов от покупателей в контур обратной логистики).
 *
 * Содержит 2 вкладки (строго для заказов и возвратов своего assigned_pvz_id):
 * 1) Выдача заказов по 6-значному одноразовому коду (BR-C7) и оформление отказов;
 * 2) Приемка возвратов от покупателей по 7-значному коду возврата (approved_for_pvz -> warehouse_check).
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  KeyRound,
  PackageCheck,
  XCircle,
  CheckSquare,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import PhotoModal from "@/components/PhotoModal";
import {
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  RETURN_STATUS_LABELS,
  OrderDTO,
  PickupPointDTO,
  ReturnRequestDTO,
  formatRub,
  formatDateTime,
} from "@/lib/mock-data";
import styles from "./page.module.css";

// Типы активной вкладки АРМ ПВЗ и фильтра реестра посылок
type PvzTab = "issue" | "returns";
type PvzFilter = "ready" | "completed" | "all";

/** Компонент автоматизированного рабочего места работника ПВЗ (/pvz) */
export default function PvzPage() {
  // Контекст маркетплейса: авторизованный работник, роль и система уведомлений
  const { currentUser, activeRole, authLoading, notify } = useMarketplace();

  // Активная вкладка: выдача заказов (6 цифр) или приемка возвратов (7 цифр)
  const [activeTab, setActiveTab] = useState<PvzTab>("issue");
  // Реестр заказов, относящихся к закрепленному за работником ПВЗ
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  // Реестр заявок на возврат, привязанных к данному ПВЗ
  const [pvzReturns, setPvzReturns] = useState<ReturnRequestDTO[]>([]);
  // Сведения о закрепленном за работником пункте выдачи
  const [assignedPvz, setAssignedPvz] = useState<PickupPointDTO | null>(null);
  // Флаг первичной загрузки данных ПВЗ
  const [loading, setLoading] = useState(true);

  // Поле ввода 6-значного кода получения заказа
  const [codeInput, setCodeInput] = useState("");
  // Найденный по коду заказ, открытый для сверки и выдачи
  const [activeOrder, setActiveOrder] = useState<OrderDTO | null>(null);
  // Сообщение об ошибке при проверке 6-значного кода
  const [lookupError, setLookupError] = useState<string | null>(null);
  // Выбранная причина отказа покупателя от получения заказа на ПВЗ
  const [rejectReason, setRejectReason] = useState(
    "Повреждена упаковка / не подошел при осмотре"
  );
  // Фильтр отображения записей в таблице реестра посылок ПВЗ
  const [registryFilter, setRegistryFilter] = useState<PvzFilter>("all");
  // Флаг выполнения операции выдачи или оформления отказа
  const [processing, setProcessing] = useState(false);

  // Поле ввода 7-значного кода возврата товара
  const [returnCodeInput, setReturnCodeInput] = useState("");
  // Найденная заявка на возврат, открытая для приемки от покупателя
  const [activeReturn, setActiveReturn] = useState<ReturnRequestDTO | null>(
    null
  );
  // Сообщение об ошибке при поиске 7-значного кода возврата
  const [returnLookupError, setReturnLookupError] = useState<string | null>(
    null
  );
  // Флаг выполнения запроса на приемку возврата
  const [acceptingReturn, setAcceptingReturn] = useState(false);
  // URL фотографии дефекта для полноразмерного просмотра в модальном окне
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);

  /** Загружает заказы, ожидаемые возвраты и данные ПВЗ из MS SQL Server */
  const fetchPvzData = useCallback(async () => {
    try {
      // Параллельно запрашиваем заказы, возвраты ПВЗ и справочник пунктов выдачи
      const [ordRes, retRes, pvzRes] = await Promise.all([
        fetch("/api/orders", { cache: "no-store" }),
        fetch("/api/pvz/returns", { cache: "no-store" }),
        fetch("/api/pickup-points", { cache: "no-store" }),
      ]);
      if (ordRes.ok) {
        const d = await ordRes.json();
        setOrders(Array.isArray(d.orders) ? d.orders : []);
      }
      if (retRes.ok) {
        const d = await retRes.json();
        setPvzReturns(Array.isArray(d.returnRequests) ? d.returnRequests : []);
      }
      if (pvzRes.ok) {
        const d = await pvzRes.json();
        const list: PickupPointDTO[] = Array.isArray(d.pickupPoints)
          ? d.pickupPoints
          : [];
        const match = list.find(
          (p) => p.pvz_id === currentUser?.assigned_pvz_id
        );
        setAssignedPvz(match ?? list[0] ?? null);
      }
    } finally {
      setLoading(false);
    }
  }, [currentUser?.assigned_pvz_id]);

  // Загружаем данные АРМ при подтверждении роли работника ПВЗ
  useEffect(() => {
    if (activeRole === "pvz_worker") {
      fetchPvzData();
    } else {
      setLoading(false);
    }
  }, [activeRole, fetchPvzData]);

  /** Поиск заказа по 6-значному коду получения (GET /api/pvz/lookup) */
  const handleLookupOrder = async (codeToSearch: string) => {
    const clean = codeToSearch.trim();
    setLookupError(null);
    setActiveOrder(null);

    if (clean.length !== 6) {
      setLookupError("Введите ровно 6 цифр кода получения.");
      return;
    }

    // Проверяем 6-значный код и принадлежность заказа текущему ПВЗ на сервере
    const res = await fetch(
      `/api/pvz/lookup?code=${encodeURIComponent(clean)}`,
      { cache: "no-store" }
    );
    const data = await res.json();
    if (!res.ok) {
      setLookupError(data.error || "Код не найден.");
      return;
    }

    setActiveOrder(data.order as OrderDTO);
  };

  /** Подтверждение выдачи заказа покупателю (POST /api/orders/[id]/pvz) */
  const handleIssueOrder = async () => {
    if (!activeOrder) return;
    setProcessing(true);
    try {
      // Отправляем подтверждение выдачи и погашения одноразового кода получения
      const res = await fetch(`/api/orders/${activeOrder.order_id}/pvz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "issue",
          pickup_code: activeOrder.pickup_code ?? codeInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось выдать заказ.", "error");
        return;
      }
      // Чистое деловое уведомление без технических имен процедур
      notify(
        `Заказ ${activeOrder.order_number} успешно выдан покупателю. Код погашен.`,
        "success"
      );
      setActiveOrder(null);
      setCodeInput("");
      await fetchPvzData();
    } finally {
      setProcessing(false);
    }
  };

  /** Оформление отказа при выдаче (POST /api/orders/[id]/pvz) */
  const handleRejectOrder = async () => {
    if (!activeOrder) return;
    setProcessing(true);
    try {
      // Передаем на сервер отказ покупателя с указанной причиной для запуска обратной логистики
      const res = await fetch(`/api/orders/${activeOrder.order_id}/pvz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reject",
          reason: rejectReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось оформить отказ.", "error");
        return;
      }
      notify(
        `Оформлен отказ при выдаче заказа ${activeOrder.order_number}. Запущена обратная логистика.`,
        "warning"
      );
      setActiveOrder(null);
      setCodeInput("");
      await fetchPvzData();
    } finally {
      setProcessing(false);
    }
  };

  /** Поиск возврата по 7-значному коду возврата (POST /api/pvz/returns, action=lookup) */
  const handleLookupReturn = async (codeToSearch: string) => {
    const clean = codeToSearch.trim();
    setReturnLookupError(null);
    setActiveReturn(null);

    if (clean.length !== 7) {
      setReturnLookupError("Введите ровно 7 цифр кода возврата.");
      return;
    }

    // Ищем одобренную заявку на возврат по 7-значному коду
    const res = await fetch("/api/pvz/returns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "lookup", pvz_return_code: clean }),
    });
    const data = await res.json();
    if (!res.ok) {
      setReturnLookupError(data.error || "Возврат с таким кодом не найден.");
      return;
    }

    setActiveReturn(data.returnRequest as ReturnRequestDTO);
  };

  /** Приемка возврата от покупателя и передача на склад логисту (warehouse_check) */
  const handleAcceptReturn = async () => {
    if (!activeReturn || !activeReturn.pvz_return_code) return;
    setAcceptingReturn(true);
    try {
      // Фиксируем приемку возвращаемого товара на ПВЗ и перевод в статус проверки на складе
      const res = await fetch("/api/pvz/returns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "accept",
          pvz_return_code: activeReturn.pvz_return_code,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось принять возврат.", "error");
        return;
      }
      notify(
        `Возврат #${activeReturn.return_id} принят от покупателя и передан в обратную логистику на склад.`,
        "success"
      );
      setActiveReturn(null);
      setReturnCodeInput("");
      await fetchPvzData();
    } finally {
      setAcceptingReturn(false);
    }
  };

  // Заглушка на время проверки авторизационной сессии
  if (authLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>;
  }

  // Проверка прав доступа: АРМ ПВЗ доступно только работнику ПВЗ
  if (!currentUser || activeRole !== "pvz_worker") {
    return (
      <div className={styles.panel}>
        <h1 className={styles.title}>Доступ только для работника ПВЗ</h1>
        <p className={styles.subtitle} style={{ marginBottom: 14 }}>
          Войдите под учетной записью работника ПВЗ (<code>pvz@market.ru</code>).
        </p>
        <Link href="/profile" className={styles.searchBtn}>
          Перейти ко входу
        </Link>
      </div>
    );
  }

  // Выборка заказов, готовых к выдаче на данном ПВЗ
  const readyOrders = orders.filter(
    (o) => o.status === "arrived_pvz" && o.pickup_code
  );
  // Выборка одобренных возвратов, ожидающих сдачи покупателем
  const expectedReturns = pvzReturns.filter(
    (r) => r.status === "approved_for_pvz" && r.pvz_return_code
  );
  // Фильтрация таблицы реестра посылок по выбранному статусу
  const filteredPvzOrders = orders.filter((o) => {
    if (registryFilter === "ready") return o.status === "arrived_pvz";
    if (registryFilter === "completed")
      return o.status === "issued" || o.status === "rejected_at_pvz";
    return true;
  });

  return (
    <div>
      {/* Шапка АРМ ПВЗ с адресом закрепленного пункта выдачи */}
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>АРМ работника ПВЗ</h1>
          <p className={styles.subtitle}>
            ВИ «Выдать заказ покупателю» (6-значный код) и приемка возвратов от
            покупателей (7-значный код)
          </p>
        </div>
        {assignedPvz && (
          <div className={styles.pvzPill}>
            ПВЗ: {assignedPvz.pvz_code} • {assignedPvz.city},{" "}
            {assignedPvz.address}
          </div>
        )}
      </div>

      {/* Вкладки АРМ ПВЗ */}
      <div className={styles.tabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "issue"}
          onClick={() => setActiveTab("issue")}
          className={`${styles.tab} ${
            activeTab === "issue" ? styles.tabActive : ""
          }`}
        >
          <PackageCheck size={16} /> Выдача заказов (6 цифр)
          <span className={styles.tabBadge}>{readyOrders.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "returns"}
          onClick={() => setActiveTab("returns")}
          className={`${styles.tab} ${
            activeTab === "returns" ? styles.tabActive : ""
          }`}
        >
          <RotateCcw size={16} /> Приемка возвратов от покупателей (7 цифр)
          <span className={styles.tabBadge}>{expectedReturns.length}</span>
        </button>
      </div>

      {/* ВКЛАДКА 1: ВЫДАЧА ЗАКАЗОВ ПО 6-ЗНАЧНОМУ КОДУ */}
      {activeTab === "issue" && (
        <>
          <div className={styles.grid}>
            {/* Левая панель: форма ввода 6-значного кода и быстрые коды готовых заказов */}
            <section className={styles.panel}>
              <h2 className={styles.panelTitle}>
                <KeyRound size={18} /> Проверка 6-значного кода получения
              </h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleLookupOrder(codeInput);
                }}
              >
                <div className={styles.codeInputRow}>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="000000"
                    className={styles.codeInput}
                    value={codeInput}
                    onChange={(e) =>
                      setCodeInput(
                        e.target.value.replace(/\D/g, "").slice(0, 6)
                      )
                    }
                    aria-label="6-значный код получения"
                  />
                  <button type="submit" className={styles.searchBtn}>
                    Найти
                  </button>
                </div>
              </form>

              {lookupError && (
                <div className={styles.errorBox}>{lookupError}</div>
              )}

              <div className={styles.quickCodes}>
                <div className={styles.quickLabel}>
                  Заказы на полке вашего ПВЗ, готовые к выдаче (нажмите для
                  быстрого ввода):
                </div>
                {loading ? (
                  <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Загрузка...
                  </div>
                ) : readyOrders.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Сейчас нет заказов в статусе «Прибыл на ПВЗ» на данном
                    пункте.
                  </div>
                ) : (
                  <div className={styles.quickChips}>
                    {readyOrders.map((o) => (
                      <button
                        key={o.order_id}
                        type="button"
                        className={styles.quickChip}
                        onClick={() => {
                          const code = o.pickup_code ?? "";
                          setCodeInput(code);
                          handleLookupOrder(code);
                        }}
                      >
                        {o.pickup_code} ({o.order_number.slice(-5)})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Правая панель: сверка состава найденного заказа, выдача и отказ */}
            <section className={styles.panel}>
              <h2 className={styles.panelTitle}>
                <CheckSquare size={18} /> Сверка состава заказа и выдача
              </h2>

              {!activeOrder ? (
                <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
                  Введите 6-значный код получения слева, чтобы открыть состав
                  посылки для проверки и выдачи покупателю.
                </p>
              ) : (
                <div className={styles.orderDetail}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 10,
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: 16 }}>
                        {activeOrder.order_number}
                      </strong>
                      <div
                        style={{
                          fontSize: 13,
                          color: "var(--text-secondary)",
                        }}
                      >
                        Покупатель: <strong>{activeOrder.buyer_name}</strong> •
                        ПВЗ: {activeOrder.pvz_code}
                      </div>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800 }}>
                      {formatRub(activeOrder.total_amount)}
                    </div>
                  </div>

                  {/* Индикатор способа оплаты заказа */}
                  <div
                    className={`${styles.payHint} ${
                      activeOrder.payment_method === "online_escrow"
                        ? styles.payHintPaid
                        : ""
                    }`}
                  >
                    Способ оплаты:{" "}
                    {PAYMENT_METHOD_LABELS[activeOrder.payment_method]}
                    {activeOrder.payment_method === "pay_at_pvz"
                      ? " — примите оплату на терминале ПВЗ перед выдачей."
                      : " — заказ уже оплачен онлайн."}
                  </div>

                  {/* Перечень позиций заказа для сверки при выдаче */}
                  <div
                    style={{ display: "flex", flexDirection: "column", gap: 8 }}
                  >
                    {activeOrder.items.map((item) => (
                      <div key={item.order_item_id} className={styles.checkRow}>
                        <div>
                          <strong>{item.product_title}</strong>
                          <div
                            style={{ fontSize: 12, color: "var(--text-muted)" }}
                          >
                            SKU: <code>{item.sku_code}</code> •{" "}
                            {formatRub(item.unit_price)}
                          </div>
                        </div>
                        <strong>× {item.quantity} шт.</strong>
                      </div>
                    ))}
                  </div>

                  {/* Кнопка подтверждения выдачи и блок оформления отказа */}
                  <div className={styles.actionsBox}>
                    <button
                      type="button"
                      className={styles.btnIssue}
                      disabled={processing}
                      onClick={handleIssueOrder}
                    >
                      <PackageCheck size={18} /> Выдать заказ покупателю
                      (погасить код)
                    </button>

                    <div className={styles.rejectRow}>
                      <select
                        className={styles.select}
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                      >
                        <option value="Повреждена упаковка / не подошел при осмотре">
                          Повреждена упаковка / не подошел при осмотре
                        </option>
                        <option value="Некомплект / пересорт при проверке">
                          Некомплект / пересорт при проверке
                        </option>
                        <option value="Покупатель отказался от получения">
                          Покупатель отказался от получения
                        </option>
                      </select>
                      <button
                        type="button"
                        className={styles.btnReject}
                        disabled={processing}
                        onClick={handleRejectOrder}
                      >
                        <XCircle size={14} /> Оформить отказ при выдаче
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Реестр посылок ПВЗ */}
          <section className={`${styles.panel} ${styles.tableWrap}`}>
            <div className={styles.panelHeader}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <h2 className={styles.panelTitle} style={{ marginBottom: 0 }}>
                  Реестр посылок ПВЗ ({filteredPvzOrders.length})
                </h2>
                <button
                  type="button"
                  className={styles.filterPill}
                  onClick={fetchPvzData}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <RefreshCw size={13} /> Обновить
                </button>
              </div>
              <div
                className={styles.filterPills}
                role="group"
                aria-label="Фильтр ПВЗ"
              >
                {(
                  [
                    ["ready", "Ожидают выдачи"],
                    ["completed", "Выданы / Отказ"],
                    ["all", "Все"],
                  ] as [PvzFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRegistryFilter(key)}
                    className={`${styles.filterPill} ${
                      registryFilter === key ? styles.filterPillActive : ""
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Номер заказа</th>
                  <th>ПВЗ</th>
                  <th>Код</th>
                  <th>Сумма</th>
                  <th>Статус</th>
                  <th>ВЫДАН / ОТКАЗ</th>
                </tr>
              </thead>
              <tbody>
                {filteredPvzOrders.map((ord) => (
                  <tr key={ord.order_id}>
                    <td>
                      <code>{ord.order_number}</code>
                    </td>
                    <td>{ord.pvz_code}</td>
                    <td>
                      <code>{ord.pickup_code ?? "—"}</code>{" "}
                      {ord.pickup_code_used ? "(погашен)" : ""}
                    </td>
                    <td>{formatRub(ord.total_amount)}</td>
                    <td>{ORDER_STATUS_LABELS[ord.status]}</td>
                    <td>{formatDateTime(ord.issued_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {/* ВКЛАДКА 2: ПРИЕМКА ВОЗВРАТОВ ОТ ПОКУПАТЕЛЕЙ ПО 7-ЗНАЧНОМУ КОДУ */}
      {activeTab === "returns" && (
        <>
          <div className={styles.grid}>
            {/* Левая панель: ввод 7-значного кода возврата и список ожидаемых возвратов */}
            <section className={styles.panel}>
              <h2 className={styles.panelTitle}>
                <RotateCcw size={18} /> Проверка 7-значного кода возврата
              </h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleLookupReturn(returnCodeInput);
                }}
              >
                <div className={styles.codeInputRow}>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={7}
                    placeholder="0000000"
                    className={styles.codeInput}
                    value={returnCodeInput}
                    onChange={(e) =>
                      setReturnCodeInput(
                        e.target.value.replace(/\D/g, "").slice(0, 7)
                      )
                    }
                    aria-label="7-значный код возврата"
                  />
                  <button type="submit" className={styles.searchBtn}>
                    Найти
                  </button>
                </div>
              </form>

              {returnLookupError && (
                <div className={styles.errorBox}>{returnLookupError}</div>
              )}

              <div className={styles.quickCodes}>
                <div className={styles.quickLabel}>
                  Ожидаемые возвраты на вашем ПВЗ (нажмите для быстрого ввода):
                </div>
                {expectedReturns.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Одобренных возвратов, ожидающих сдачи на данном ПВЗ, пока
                    нет.
                  </div>
                ) : (
                  <div className={styles.quickChips}>
                    {expectedReturns.map((r) => (
                      <button
                        key={r.return_id}
                        type="button"
                        className={styles.quickChip}
                        onClick={() => {
                          const code = r.pvz_return_code ?? "";
                          setReturnCodeInput(code);
                          handleLookupReturn(code);
                        }}
                      >
                        {r.pvz_return_code} (#{r.return_id})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Правая панель: сверка возвращаемого товара и передача на склад */}
            <section className={styles.panel}>
              <h2 className={styles.panelTitle}>
                <CheckSquare size={18} /> Приемка возвращаемого товара
              </h2>

              {!activeReturn ? (
                <p style={{ color: "var(--text-muted)", fontSize: 14 }}>
                  Введите 7-значный код возврата слева, чтобы сверить товар и
                  принять его от покупателя для отправки на склад.
                </p>
              ) : (
                <div className={styles.orderDetail}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 10,
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: 16 }}>
                        Возврат #{activeReturn.return_id} •{" "}
                        {activeReturn.product_title}
                      </strong>
                      <div
                        style={{
                          fontSize: 13,
                          color: "var(--text-secondary)",
                        }}
                      >
                        Заказ: <code>{activeReturn.order_number}</code> •
                        Покупатель: <strong>{activeReturn.buyer_name}</strong>
                      </div>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800 }}>
                      {formatRub(activeReturn.refund_amount)}
                    </div>
                  </div>

                  <div className={styles.checkRow}>
                    <div>
                      <div>
                        <strong>Причина возврата:</strong> {activeReturn.reason}
                      </div>
                      {activeReturn.buyer_comment && (
                        <div
                          style={{
                            fontSize: 13,
                            color: "var(--text-secondary)",
                            marginTop: 4,
                          }}
                        >
                          Комментарий покупателя: «{activeReturn.buyer_comment}»
                        </div>
                      )}
                      {activeReturn.photo_url && (
                        <img
                          src={activeReturn.photo_url}
                          alt="Фото дефекта"
                          className={styles.photoThumb}
                          onClick={() => setPreviewPhoto(activeReturn.photo_url)}
                        />
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    className={styles.btnIssue}
                    disabled={acceptingReturn}
                    onClick={handleAcceptReturn}
                  >
                    <PackageCheck size={18} /> Принять возврат от покупателя
                    (передать на склад)
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* Реестр возвратов по данному ПВЗ */}
          <section className={`${styles.panel} ${styles.tableWrap}`}>
            <div className={styles.panelHeader}>
              <h2 className={styles.panelTitle} style={{ marginBottom: 0 }}>
                Реестр возвратов на ПВЗ ({pvzReturns.length})
              </h2>
              <button
                type="button"
                className={styles.filterPill}
                onClick={fetchPvzData}
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                <RefreshCw size={13} /> Обновить
              </button>
            </div>

            <table className={styles.table}>
              <thead>
                <tr>
                  <th>ID возврата</th>
                  <th>Код возврата (7 цифр)</th>
                  <th>Заказ / Товар</th>
                  <th>Покупатель</th>
                  <th>Сумма</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {pvzReturns.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ color: "var(--text-muted)" }}>
                      Возвратов на данном пункте выдачи нет.
                    </td>
                  </tr>
                ) : (
                  pvzReturns.map((r) => (
                    <tr key={r.return_id}>
                      <td>#{r.return_id}</td>
                      <td>
                        <code>{r.pvz_return_code ?? "—"}</code>
                      </td>
                      <td>
                        <code>{r.order_number}</code> — {r.product_title}
                      </td>
                      <td>{r.buyer_name}</td>
                      <td>{formatRub(r.refund_amount)}</td>
                      <td>{RETURN_STATUS_LABELS[r.status]}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        </>
      )}

      {/* Модальное окно просмотра фотографии дефекта возвращаемого товара */}
      <PhotoModal
        src={previewPhoto}
        title="Фотография дефекта (приемка возврата на ПВЗ)"
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
