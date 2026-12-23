"use client";

/**
 * Экранная форма корзины и оформления заказа (/cart, ВИ «Оформить и оплатить заказ»).
 *
 * Загружает постоянную корзину из БД (GET /api/cart) с актуальным контролем
 * доступных остатков (quantity - reserved_quantity). Если остатка не хватает —
 * позиция выделяется красным бейджем, а оформление заказа блокируется.
 */

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  MapPin,
  Trash2,
  ShieldCheck,
  CreditCard,
  Lock,
  ArrowRight,
  X,
  Wallet,
  Package,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { PaymentMethod, PickupPointDTO, formatRub } from "@/lib/mock-data";
import styles from "./page.module.css";

/**
 * Компонент страницы корзины и оформления заказа (маршрут `/cart`).
 * Обеспечивает проверку остатков, выбор способа оплаты и пункта выдачи заказов (ПВЗ),
 * фиксацию акцепта публичной оферты и отправку транзакционного заказа на сервер.
 */
export default function CartPage() {
  // Хук навигации для перехода в личный кабинет покупателя после оформления заказа
  const router = useRouter();
  // Извлечение сведений о текущем пользователе, корзине и операциях управления из контекста
  const {
    currentUser,
    activeRole,
    cart,
    cartItems,
    cartLoading,
    refreshCart,
    updateCartQty,
    removeFromCart,
    notify,
  } = useMarketplace();

  // Справочник активных пунктов выдачи заказов (ПВЗ), загруженный из БД
  const [pickupPoints, setPickupPoints] = useState<PickupPointDTO[]>([]);
  // Индикатор загрузки списка пунктов выдачи
  const [pvzLoading, setPvzLoading] = useState(true);

  // Идентификатор выбранного покупателем ПВЗ для доставки заказа
  const [selectedPvzId, setSelectedPvzId] = useState<number>(0);
  // Выбранный способ оплаты заказа: онлайн-эскроу или оплата при получении на ПВЗ
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>("online_escrow");
  // Флаг подтверждения согласия с публичной офертой и обработкой ПД (BR-C2)
  const [offerAccepted, setOfferAccepted] = useState<boolean>(false);
  // Флаг видимости модального окна-заглушки платежного шлюза (эскроу)
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState<boolean>(false);
  // Выбранный канал оплаты внутри модального окна платежного шлюза (СБП или банковская карта)
  const [payChannel, setPayChannel] = useState<"sbp" | "card">("sbp");
  // Флаг блокировки повторной отправки формы на время обработки заказа сервером
  const [submitting, setSubmitting] = useState(false);

  // Эффект синхронизации корзины с остатками БД и загрузки списка активных ПВЗ при открытии страницы
  useEffect(() => {
    if (activeRole === "buyer") {
      refreshCart();
    }

    let active = true;
    // Запрос перечня доступных пунктов выдачи заказов без кэширования
    fetch("/api/pickup-points", { cache: "no-store" })
      .then((r) => r.json())
      .then((pvzData) => {
        if (!active) return;
        const pvzs: PickupPointDTO[] = Array.isArray(pvzData.pickupPoints)
          ? pvzData.pickupPoints
          : [];
        setPickupPoints(pvzs);
        if (pvzs.length > 0) setSelectedPvzId(pvzs[0].pvz_id);
      })
      .finally(() => {
        if (active) setPvzLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeRole, refreshCart]);

  // Проверка наличия в корзине позиций с нулевым или недостаточным складским остатком
  const hasStockIssues = cartItems.some(
    (item) => item.is_out_of_stock || item.is_insufficient
  );

  // Расчет итоговой стоимости заказа и стоимости доставки по правилу BR-Cal1
  const itemsSum = cartItems.reduce(
    (sum, item) => sum + item.product.price * item.quantity,
    0
  );
  const deliveryFee = itemsSum >= 10000 || itemsSum === 0 ? 0 : 290;
  const totalAmount = itemsSum + deliveryFee;

  // Объект выбранного ПВЗ для отображения его адреса в окне подтверждения оплаты
  const selectedPvz = pickupPoints.find((p) => p.pvz_id === selectedPvzId);

  /** Отправляет транзакционный запрос оформления заказа POST /api/orders */
  const submitOrderToApi = async (method: PaymentMethod) => {
    if (hasStockIssues) return;
    setSubmitting(true);
    try {
      // Отправка данных заказа на сервер для резервирования остатков и фиксации платежа
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pvz_id: selectedPvzId,
          payment_method: method,
          offer_accepted: offerAccepted,
          items: cart,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось оформить заказ.", "error");
        // Перечитываем корзину, чтобы сразу подсветить актуальные остатки
        await refreshCart();
        return;
      }
      await refreshCart();
      setIsPaymentModalOpen(false);
      notify(
        method === "online_escrow"
          ? `Заказ ${data.order?.order_number ?? ""} оплачен. Средства заморожены на эскроу.`
          : `Заказ ${data.order?.order_number ?? ""} оформлен с оплатой при получении на ПВЗ.`,
        "success"
      );
      router.push("/cabinet");
    } catch {
      notify("Ошибка соединения с сервером при оформлении заказа.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  /** Обработчик нажатия кнопки оформления (открывает окно эскроу либо сразу оформляет заказ на ПВЗ) */
  const handleCheckoutClick = () => {
    if (!offerAccepted || !selectedPvzId || hasStockIssues) return;
    if (paymentMethod === "online_escrow") {
      setIsPaymentModalOpen(true);
    } else {
      submitOrderToApi("pay_at_pvz");
    }
  };

  // Ограничение доступа: оформление заказа доступно только авторизованному пользователю с ролью Покупатель
  if (!currentUser || activeRole !== "buyer") {
    return (
      <div className={styles.empty}>
        <h1 className={styles.title}>Оформление доступно покупателям</h1>
        <p className={styles.subtitle}>
          Войдите под учетной записью Покупателя для оформления заказа.
        </p>
        <Link href="/profile" className={styles.backLink}>
          Перейти ко входу <ArrowRight size={16} />
        </Link>
      </div>
    );
  }

  // Индикатор загрузки корзины и справочника ПВЗ
  if (cartLoading || pvzLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Загрузка корзины и проверка остатков...</p>;
  }

  // Экран пустой корзины с переходом в каталог
  if (cartItems.length === 0) {
    return (
      <div className={styles.empty}>
        <h1 className={styles.title}>Корзина пуста</h1>
        <p className={styles.subtitle}>
          Добавьте товары из каталога, чтобы оформить заказ.
        </p>
        <Link href="/catalog" className={styles.backLink}>
          Перейти в каталог <ArrowRight size={16} />
        </Link>
      </div>
    );
  }

  return (
    <div>
      {/* Заголовок страницы оформления заказа */}
      <div className={styles.header}>
        <h1 className={styles.title}>Корзина и оформление заказа</h1>
        <p className={styles.subtitle}>
          ВИ «Оформить и оплатить заказ» • Постоянная корзина с контролем
          складских остатков и акцептом оферты (BR-C2)
        </p>
      </div>

      {/* Двухколоночная сетка: слева состав заказа, оплата и ПВЗ, справа итоговая сводка */}
      <div className={styles.grid}>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {/* Секция состава корзины с бейджами контроля складских остатков */}
          <section className={styles.panel}>
            <h2 className={styles.panelTitle}>
              Товары в заказе ({cartItems.length})
            </h2>
            <div className={styles.itemList}>
              {cartItems.map((item) => {
                const hasIssue = item.is_out_of_stock || item.is_insufficient;
                return (
                  <div
                    key={item.product_id}
                    className={`${styles.cartRow} ${
                      hasIssue ? styles.cartRowError : ""
                    }`}
                  >
                    {/* Миниатюра изображения товара */}
                    <div className={styles.thumb}>
                      {item.product.image_url ? (
                        <img
                          src={item.product.image_url}
                          alt={item.product.title}
                          className={styles.thumbImg}
                          style={{ objectFit: "contain", background: "#fff" }}
                        />
                      ) : (
                        <Package size={24} color="#94a3b8" />
                      )}
                    </div>

                    {/* Наименование позиции, артикул SKU, цена за штуку и предупреждения об остатках */}
                    <div className={styles.itemInfo}>
                      <div className={styles.itemTitle}>
                        {item.product.title}
                      </div>
                      <div className={styles.itemMeta}>
                        SKU: {item.product.sku_code} •{" "}
                        {formatRub(item.product.price)} / шт. • Доступно на
                        складе: {item.available_quantity} шт.
                      </div>
                      {/* Красный бейдж при отсутствии или нехватке товара */}
                      {item.is_out_of_stock && (
                        <span className={styles.stockErrorBadge}>
                          Нет в наличии
                        </span>
                      )}
                      {item.is_insufficient && (
                        <span className={styles.stockErrorBadge}>
                          Доступно: {item.available_quantity} шт. (уменьшите
                          количество)
                        </span>
                      )}
                    </div>

                    {/* Элементы изменения количества выбранной позиции */}
                    <div className={styles.qtyControls}>
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        onClick={() => updateCartQty(item.product_id, -1)}
                        aria-label="Уменьшить количество"
                      >
                        −
                      </button>
                      <span className={styles.qtyVal}>{item.quantity}</span>
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        disabled={item.quantity >= item.available_quantity}
                        onClick={() => updateCartQty(item.product_id, 1)}
                        aria-label="Увеличить количество"
                      >
                        +
                      </button>
                    </div>

                    {/* Итоговая стоимость по строке позиции */}
                    <div className={styles.lineTotal}>
                      {formatRub(item.product.price * item.quantity)}
                    </div>

                    {/* Кнопка полного удаления позиции из корзины */}
                    <button
                      type="button"
                      className={styles.removeBtn}
                      onClick={() => removeFromCart(item.product_id)}
                      aria-label="Удалить товар"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Секция выбора способа оплаты (онлайн-эскроу или постоплата на ПВЗ) */}
          <section className={styles.panel}>
            <h2 className={styles.panelTitle}>
              <Wallet size={18} /> Способ оплаты
            </h2>
            <div className={styles.optionList}>
              <label
                className={`${styles.optionCard} ${
                  paymentMethod === "online_escrow"
                    ? styles.optionCardSelected
                    : ""
                }`}
              >
                <input
                  type="radio"
                  name="payment_method"
                  checked={paymentMethod === "online_escrow"}
                  onChange={() => setPaymentMethod("online_escrow")}
                  style={{ marginTop: 4 }}
                />
                <div>
                  <div className={styles.pvzAddress}>
                    Онлайн-оплата (эскроу)
                  </div>
                  <div className={styles.pvzMeta}>
                    Средства замораживаются в платежном шлюзе до получения
                    заказа. Статус заказа: «Оплачен (эскроу)».
                  </div>
                </div>
              </label>

              <label
                className={`${styles.optionCard} ${
                  paymentMethod === "pay_at_pvz"
                    ? styles.optionCardSelected
                    : ""
                }`}
              >
                <input
                  type="radio"
                  name="payment_method"
                  checked={paymentMethod === "pay_at_pvz"}
                  onChange={() => setPaymentMethod("pay_at_pvz")}
                  style={{ marginTop: 4 }}
                />
                <div>
                  <div className={styles.pvzAddress}>
                    Оплата при получении на ПВЗ
                  </div>
                  <div className={styles.pvzMeta}>
                    Оплата картой или наличными после осмотра заказа на ПВЗ.
                    Статус заказа: «Ожидает оплаты при получении».
                  </div>
                </div>
              </label>
            </div>
          </section>

          {/* Секция выбора пункта выдачи заказов (ПВЗ) по правилу BR-F4 */}
          <section className={styles.panel}>
            <h2 className={styles.panelTitle}>
              <MapPin size={18} /> Пункт выдачи заказов (ПВЗ)
            </h2>
            <div className={styles.optionList}>
              {pickupPoints.map((pvz) => (
                <label
                  key={pvz.pvz_id}
                  className={`${styles.optionCard} ${
                    selectedPvzId === pvz.pvz_id
                      ? styles.optionCardSelected
                      : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="pvz"
                    checked={selectedPvzId === pvz.pvz_id}
                    onChange={() => setSelectedPvzId(pvz.pvz_id)}
                    style={{ marginTop: 4 }}
                  />
                  <div>
                    <div className={styles.pvzCode}>{pvz.pvz_code}</div>
                    <div className={styles.pvzAddress}>
                      {pvz.city}, {pvz.address}
                    </div>
                    <div className={styles.pvzMeta}>
                      {pvz.work_hours} • Срок хранения: {pvz.storage_days} дн.
                      (BR-F4)
                    </div>
                  </div>
                </label>
              ))}
            </div>
          </section>
        </div>

        {/* Боковая панель итогового расчета, акцепта оферты и подтверждения заказа */}
        <aside className={styles.panel}>
          <h2 className={styles.panelTitle}>Итог по заказу (BR-Cal1)</h2>
          <div className={styles.summaryRow}>
            <span>Товары</span>
            <span>{formatRub(itemsSum)}</span>
          </div>
          <div className={styles.summaryRow}>
            <span>Доставка до ПВЗ</span>
            <span>
              {deliveryFee === 0 ? "Бесплатно" : formatRub(deliveryFee)}
            </span>
          </div>
          <div className={styles.summaryRow}>
            <span>Скидка</span>
            <span>0 ₽</span>
          </div>
          <div className={styles.summaryTotal}>
            <span>К оплате</span>
            <span>{formatRub(totalAmount)}</span>
          </div>

          {/* Предупреждение и блокировка оформления при нехватке остатков */}
          {hasStockIssues && (
            <div className={styles.stockAlertBanner}>
              Некоторые товары в корзине закончились или их осталось меньше
              выбранного количества. Удалите или уменьшите недоступные позиции,
              чтобы оформить заказ.
            </div>
          )}

          {/* Чекбокс обязательного акцепта публичной оферты и согласия на обработку ПД (BR-C2) */}
          <label
            className={`${styles.consentBox} ${
              offerAccepted ? styles.consentBoxChecked : ""
            }`}
          >
            <input
              type="checkbox"
              checked={offerAccepted}
              onChange={(e) => setOfferAccepted(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span>
              <strong>Согласие с офертой (BR-C2):</strong> подтверждаю согласие
              с условиями публичной оферты, порядком возврата (ЗоЗПП ст. 26.1) и
              обработкой персональных данных (152-ФЗ).
            </span>
          </label>

          {/* Кнопка перехода к оплате или создания заказа с постоплатой */}
          <button
            type="button"
            className={styles.payBtn}
            disabled={
              !offerAccepted || submitting || !selectedPvzId || hasStockIssues
            }
            onClick={handleCheckoutClick}
          >
            <CreditCard size={18} />
            {submitting
              ? "Оформление..."
              : paymentMethod === "online_escrow"
              ? "Перейти к оплате (эскроу)"
              : "Оформить с оплатой на ПВЗ"}
          </button>

          {/* Пояснение механизма расчетов в зависимости от выбранного способа оплаты */}
          <div className={styles.escrowHint}>
            <ShieldCheck size={16} style={{ flexShrink: 0, color: "#059669" }} />
            <span>
              {paymentMethod === "online_escrow"
                ? "Средства будут заморожены на эскроу-счете и переведены продавцу после выдачи заказа и истечения срока возврата (BR-A4)."
                : "Заказ сразу поступит на склад в комплектацию; оплата выполняется на ПВЗ при выдаче."}
            </span>
          </div>
        </aside>
      </div>

      {/* Модальное окно-заглушка платежного шлюза для имитации эскроу-холдирования */}
      {isPaymentModalOpen && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="pay-modal-title"
        >
          <div className={styles.modal}>
            {/* Заголовок модального окна и кнопка закрытия */}
            <div className={styles.modalHeader}>
              <h3 id="pay-modal-title" className={styles.modalTitle}>
                <Lock size={18} color="#2563eb" /> Платежный шлюз (Заглушка)
              </h3>
              <button
                type="button"
                onClick={() => setIsPaymentModalOpen(false)}
                style={{ background: "transparent", border: "none" }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>

            <span className={styles.gatewayBadge}>
              gateway: mock_yukassa • Эскроу-холдирование
            </span>

            {/* Уведомление о соблюдении стандарта безопасности PCI DSS v4.0.1 */}
            <div className={styles.pciNotice}>
              <strong>PCI DSS v4.0.1 (BR-C5):</strong> реквизиты банковских карт
              (PAN, CVC, 3DS) не передаются и не хранятся на серверах
              маркетплейса.
            </div>

            {/* Сводные реквизиты транзакции: ПВЗ доставки и замораживаемая сумма */}
            <div style={{ marginBottom: 14, fontSize: 14 }}>
              <div>
                ПВЗ доставки: <strong>{selectedPvz?.pvz_code}</strong> (
                {selectedPvz?.address})
              </div>
              <div style={{ marginTop: 4 }}>
                Сумма заморозки на эскроу:{" "}
                <strong style={{ fontSize: 17 }}>{formatRub(totalAmount)}</strong>
              </div>
            </div>

            {/* Выбор платежного инструмента внутри шлюза (СБП или банковская карта) */}
            <div style={{ display: "flex", gap: 10 }}>
              <label
                style={{
                  flex: 1,
                  padding: 10,
                  borderRadius: 6,
                  border:
                    payChannel === "sbp"
                      ? "2px solid #2563eb"
                      : "1px solid #cbd5e1",
                  cursor: "pointer",
                  fontSize: 13.5,
                }}
              >
                <input
                  type="radio"
                  checked={payChannel === "sbp"}
                  onChange={() => setPayChannel("sbp")}
                />{" "}
                СБП (QR-код)
              </label>
              <label
                style={{
                  flex: 1,
                  padding: 10,
                  borderRadius: 6,
                  border:
                    payChannel === "card"
                      ? "2px solid #2563eb"
                      : "1px solid #cbd5e1",
                  cursor: "pointer",
                  fontSize: 13.5,
                }}
              >
                <input
                  type="radio"
                  checked={payChannel === "card"}
                  onChange={() => setPayChannel("card")}
                />{" "}
                Банковская карта
              </label>
            </div>

            {/* Кнопки отмены и подтверждения эскроу-оплаты */}
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.cancelModalBtn}
                onClick={() => setIsPaymentModalOpen(false)}
              >
                Отмена
              </button>
              <button
                type="button"
                className={styles.confirmPayBtn}
                disabled={submitting}
                onClick={() => submitOrderToApi("online_escrow")}
              >
                {submitting
                  ? "Обработка..."
                  : "Подтвердить оплату (заморозить эскроу)"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
