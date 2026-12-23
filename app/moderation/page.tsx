"use client";

/**
 * Панель менеджера по модерации и арбитража (/moderation, ВИ «Верифицировать продавца»).
 *
 * - Загружает данные через GET /api/moderation (защищено ролью moderator, BR-C4).
 * - Верификация продавцов: просмотр PDF-документов (CON-4), запуск 50/50 проверки ФССП/МВД
 *   и одобрение/отклонение заявки (при одобрении триггер trg_onboarding_sync_seller_profile
 *   синхронизирует seller_profiles).
 * - Модерация карточек товаров: публикация / отклонение / блокировка (триггер updated_at).
 * - Арбитраж споров по возвратам: вызов хранимой процедуры sp_ResolveReturnDispute.
 */

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  UserCheck,
  PackageSearch,
  Scale,
  AlertTriangle,
  ShieldAlert,
  FileText,
  RefreshCw,
  ImageOff,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import PhotoModal from "@/components/PhotoModal";
import {
  TAX_STATUS_LABELS,
  MODERATION_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  GovCheckResult,
  OnboardingApplicationDTO,
  ProductDTO,
  ReturnRequestDTO,
  formatRub,
  formatDateTime,
} from "@/lib/mock-data";
import styles from "./page.module.css";

// Типы активной вкладки и клиентских фильтров статусов на экране модератора
type ModTab = "onboarding" | "products" | "disputes";
type OnbFilter = "in_review" | "approved" | "rejected" | "all";
type ProdFilter = "pending_moderation" | "published" | "other" | "all";
type DispFilter =
  | "all"
  | "pending"
  | "approved"
  | "rejected_dispute"
  | "completed";

/**
 * Безопасно разбирает JSON-строку характеристик товара (attributes_json)
 * в массив пар [название, значение] для вывода в карточке модерации.
 */
function parseProductAttributes(raw: string): [string, string][] {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.entries(parsed).map(([k, v]) => [String(k), String(v)]);
    }
  } catch {
    // При некорректном JSON возвращаем пустой список характеристик
  }
  return [];
}

/**
 * Компонент страницы панели модерации и арбитража (/moderation).
 */
export default function ModerationPage() {
  // Данные текущей авторизованной сессии и функция показа уведомлений
  const { currentUser, activeRole, authLoading, notify } = useMarketplace();

  // Основные списки сущностей, загружаемых с сервера для модератора
  const [onboardingApps, setOnboardingApps] = useState<
    OnboardingApplicationDTO[]
  >([]);
  const [products, setProducts] = useState<ProductDTO[]>([]);
  const [returnRequests, setReturnRequests] = useState<ReturnRequestDTO[]>([]);
  // Индикатор первичной загрузки данных с сервера
  const [loading, setLoading] = useState(true);

  // Состояние активной вкладки и фильтров по статусам
  const [tab, setTab] = useState<ModTab>("onboarding");
  const [onbFilter, setOnbFilter] = useState<OnbFilter>("all");
  const [prodFilter, setProdFilter] = useState<ProdFilter>("all");
  const [dispFilter, setDispFilter] = useState<DispFilter>("all");
  // Словарь вводимых модератором комментариев по ключу сущности (app-/prod-/disp-)
  const [comments, setComments] = useState<Record<string, string>>({});
  // URL и заголовок фотографии, открытой в модальном окне увеличения
  const [previewPhoto, setPreviewPhoto] = useState<{
    src: string;
    title: string;
  } | null>(null);

  /** Загружает заявки онбординга, карточки товаров и заявки на возврат из GET /api/moderation */
  const fetchModerationData = useCallback(async () => {
    try {
      const res = await fetch("/api/moderation", { cache: "no-store" });
      if (res.ok) {
        const d = await res.json();
        setOnboardingApps(
          Array.isArray(d.onboardingApps) ? d.onboardingApps : []
        );
        setProducts(Array.isArray(d.products) ? d.products : []);
        setReturnRequests(
          Array.isArray(d.returnRequests) ? d.returnRequests : []
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Загружаем данные модерации только если пользователь авторизован с ролью moderator
  useEffect(() => {
    if (activeRole === "moderator") {
      fetchModerationData();
    } else {
      setLoading(false);
    }
  }, [activeRole, fetchModerationData]);

  /** Возвращает текущий текст комментария для конкретной карточки/заявки */
  const getComment = (key: string) => comments[key] ?? "";
  /** Обновляет текст комментария модератора в локальном словаре */
  const setComment = (key: string, value: string) =>
    setComments((prev) => ({ ...prev, [key]: value }));

  /** Запуск 50/50 проверки ФССП/МВД или одобрение/отклонение заявки онбординга */
  const handleOnboardingAction = async (
    applicationId: number,
    action: "gov_check" | "approve" | "reject",
    reason?: string
  ) => {
    const res = await fetch(`/api/moderation/onboarding/${applicationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, reason }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось обновить заявку онбординга.", "error");
      return;
    }

    if (action === "gov_check") {
      notify(
        data.hasStopFactor
          ? `Проверка по госбазам #${applicationId}: выявлен стоп-фактор ФССП, заявка отклонена (BR-A5).`
          : `Проверка по госбазам #${applicationId} пройдена успешно.`,
        data.hasStopFactor ? "error" : "success"
      );
    } else if (action === "approve") {
      notify(
        `Заявка #${applicationId} одобрена — триггером БД создан верифицированный профиль продавца.`,
        "success"
      );
    } else {
      notify(`Заявка #${applicationId} отклонена модератором.`, "warning");
    }

    await fetchModerationData();
  };

  /** Изменение статуса модерации карточки товара (BR-C4) */
  const handleModerateProduct = async (
    productId: number,
    status: "published" | "rejected" | "blocked",
    comment: string
  ) => {
    const res = await fetch(`/api/moderation/products/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, comment }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось обновить карточку.", "error");
      return;
    }
    notify(`Статус карточки #${productId} изменен на «${status}» (BR-C4).`, "info");
    await fetchModerationData();
  };

  /** Вынесение арбитражного решения через sp_ResolveReturnDispute */
  const handleResolveDispute = async (
    returnId: number,
    resolution: "resolved_buyer" | "resolved_seller",
    comment: string
  ) => {
    const res = await fetch(`/api/returns/${returnId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resolve_dispute", resolution, comment }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось вынести решение по спору.", "error");
      return;
    }
    notify(
      resolution === "resolved_buyer"
        ? "Спор решен в пользу покупателя — покупателю сформирован 7-значный код возврата для ПВЗ."
        : "Спор решен в пользу продавца — заявка закрыта.",
      "success"
    );
    await fetchModerationData();
  };

  // Отображаем состояние проверки JWT-сессии до завершения запроса /api/auth/me
  if (authLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>;
  }

  // Защита маршрута на стороне интерфейса: панель доступна только роли moderator
  if (!currentUser || activeRole !== "moderator") {
    return (
      <div className={styles.card}>
        <h1 className={styles.title}>Доступ только для менеджера по модерации</h1>
        <p className={styles.subtitle} style={{ marginBottom: 14 }}>
          Войдите под учетной записью модератора (<code>moderator@market.ru</code>).
        </p>
        <div>
          <Link href="/profile" className={styles.btnPrimary}>
            Перейти ко входу
          </Link>
        </div>
      </div>
    );
  }

  // Счетчики задач, требующих внимания модератора, для бейджей на вкладках
  const pendingAppsCount = onboardingApps.filter(
    (a) => a.status === "in_review"
  ).length;
  const pendingProductsCount = products.filter(
    (p) => p.moderation_status === "pending_moderation"
  ).length;
  const openDisputesCount = returnRequests.filter(
    (r) => r.dispute?.status === "open"
  ).length;

  // Применяем выбранные фильтры по статусам к каждой вкладке
  const filteredApps = onboardingApps.filter((a) =>
    onbFilter === "all" ? true : a.status === onbFilter
  );

  const filteredProducts = products.filter((p) => {
    if (prodFilter === "all") return true;
    if (prodFilter === "other") {
      return (
        p.moderation_status === "rejected" || p.moderation_status === "blocked"
      );
    }
    return p.moderation_status === prodFilter;
  });

  const filteredReturnRequests = returnRequests.filter((r) => {
    if (dispFilter === "all") return true;
    if (dispFilter === "pending") return r.status === "created";
    if (dispFilter === "approved")
      return (
        r.status === "approved_for_pvz" ||
        r.status === "approved" ||
        r.status === "warehouse_check"
      );
    if (dispFilter === "rejected_dispute")
      return r.status === "rejected" || r.status === "in_arbitration";
    return r.status === "completed" || r.status === "closed_rejected";
  });

  return (
    <div>
      {/* Заголовок страницы и кнопка принудительного обновления списков */}
      <div
        className={styles.header}
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h1 className={styles.title}>Панель модерации и арбитража</h1>
          <p className={styles.subtitle}>
            ВИ «Верифицировать продавца», проверка карточек товаров (BR-A7,
            BR-C4) и разрешение споров по возвратам
          </p>
        </div>
        <button
          type="button"
          className={styles.filterPill}
          onClick={fetchModerationData}
          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
        >
          <RefreshCw size={13} /> Обновить
        </button>
      </div>

      {/* Панель вкладок рабочего места модератора */}
      <div className={styles.tabs} role="tablist">
        <button
          type="button"
          onClick={() => setTab("onboarding")}
          className={`${styles.tab} ${
            tab === "onboarding" ? styles.tabActive : ""
          }`}
        >
          <UserCheck size={16} /> Верификация продавцов
          <span className={`${styles.badge} ${styles.badgeWarn}`}>
            {pendingAppsCount}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab("products")}
          className={`${styles.tab} ${
            tab === "products" ? styles.tabActive : ""
          }`}
        >
          <PackageSearch size={16} /> Карточки товаров
          <span className={`${styles.badge} ${styles.badgeWarn}`}>
            {pendingProductsCount}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTab("disputes")}
          className={`${styles.tab} ${
            tab === "disputes" ? styles.tabActive : ""
          }`}
        >
          <Scale size={16} /> Арбитраж возвратов
          <span className={`${styles.badge} ${styles.badgeDanger}`}>
            {openDisputesCount}
          </span>
        </button>
      </div>

      {loading ? (
        <p style={{ color: "var(--text-muted)" }}>Загрузка данных модерации...</p>
      ) : (
        <>
          {/* ВКЛАДКА 1: ВЕРИФИКАЦИЯ ПРОДАВЦОВ */}
          {tab === "onboarding" && (
            <div>
              <div className={styles.filterRow}>
                {(
                  [
                    ["all", "Все"],
                    ["in_review", "На проверке"],
                    ["approved", "Одобрены"],
                    ["rejected", "Отклонены"],
                  ] as [OnbFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setOnbFilter(key)}
                    className={`${styles.filterPill} ${
                      onbFilter === key ? styles.filterPillActive : ""
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className={styles.list}>
                {filteredApps.length === 0 ? (
                  <div className={styles.card}>
                    <p className={styles.meta}>
                      Заявок в выбранном статусе нет.
                    </p>
                  </div>
                ) : (
                  filteredApps.map((app) => {
                    let gov: GovCheckResult | null = null;
                    if (app.gov_checks_json) {
                      try {
                        gov = JSON.parse(app.gov_checks_json);
                      } catch {
                        gov = null;
                      }
                    }
                    const cKey = `app-${app.application_id}`;

                    return (
                      <article key={app.application_id} className={styles.card}>
                        <div className={styles.cardTop}>
                          <div>
                            <strong style={{ fontSize: 16 }}>
                              Заявка #{app.application_id} — {app.legal_name}
                            </strong>
                            <div className={styles.meta}>
                              ИНН: <code>{app.inn}</code> •{" "}
                              {TAX_STATUS_LABELS[app.tax_status]} • Подана:{" "}
                              {formatDateTime(app.created_at)}
                            </div>
                          </div>
                          <span
                            className={`${styles.badge} ${
                              app.status === "approved"
                                ? styles.badgeSuccess
                                : app.status === "rejected"
                                ? styles.badgeDanger
                                : styles.badgeWarn
                            }`}
                          >
                            {app.status === "in_review"
                              ? "Ожидает решения"
                              : app.status === "approved"
                              ? "Верифицирован"
                              : "Отклонена"}
                          </span>
                        </div>

                        <div className={styles.infoBox}>
                          <div>
                            <strong>Реквизиты:</strong> {app.payout_requisites}
                          </div>
                          <div style={{ marginTop: 4 }}>
                            <strong>
                              Проверка ФССП / МВД / Росфинмониторинг:
                            </strong>{" "}
                            {gov ? gov.details : "Еще не запускалась"}
                          </div>
                          {app.documents_url && (
                            <div style={{ marginTop: 8 }}>
                              <a
                                href={app.documents_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={styles.pdfBtn}
                              >
                                <FileText size={14} /> Открыть PDF-документы
                              </a>
                            </div>
                          )}
                        </div>

                        {app.status === "in_review" ? (
                          <>
                            <input
                              className={styles.commentInput}
                              placeholder="Комментарий модератора (причина одобрения или отказа)..."
                              value={getComment(cKey)}
                              onChange={(e) => setComment(cKey, e.target.value)}
                            />
                            <div className={styles.actions}>
                              <button
                                type="button"
                                className={styles.btnPrimary}
                                onClick={() =>
                                  handleOnboardingAction(
                                    app.application_id,
                                    "gov_check"
                                  )
                                }
                              >
                                <ShieldAlert size={14} /> Запустить проверку по
                                госбазам (ФССП/МВД)
                              </button>
                              <button
                                type="button"
                                className={styles.btnSuccess}
                                onClick={() =>
                                  handleOnboardingAction(
                                    app.application_id,
                                    "approve",
                                    getComment(cKey)
                                  )
                                }
                              >
                                Одобрить заявку (Верифицировать продавца)
                              </button>
                              <button
                                type="button"
                                className={styles.btnDanger}
                                onClick={() =>
                                  handleOnboardingAction(
                                    app.application_id,
                                    "reject",
                                    getComment(cKey)
                                  )
                                }
                              >
                                Отклонить заявку
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className={styles.meta}>
                            Решение ({formatDateTime(app.decided_at)}):{" "}
                            <strong>{app.decision_reason}</strong>
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* ВКЛАДКА 2: КАРТОЧКИ ТОВАРОВ */}
          {tab === "products" && (
            <div>
              <div className={styles.filterRow}>
                {(
                  [
                    ["all", "Все"],
                    ["pending_moderation", "На модерации"],
                    ["published", "Опубликованы"],
                    ["other", "Отклонены / Заблокированы"],
                  ] as [ProdFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setProdFilter(key)}
                    className={`${styles.filterPill} ${
                      prodFilter === key ? styles.filterPillActive : ""
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className={styles.list}>
                {filteredProducts.map((p) => {
                  const cKey = `prod-${p.product_id}`;
                  // Разбираем JSON-характеристики товара для проверки модератором
                  const attrs = parseProductAttributes(p.attributes_json);

                  return (
                    <article key={p.product_id} className={styles.card}>
                      {/* Верхняя строка карточки: название, цена, метаданные и статус */}
                      <div className={styles.cardTop}>
                        <div>
                          <strong style={{ fontSize: 16 }}>
                            {p.title} ({formatRub(p.price)})
                          </strong>
                          <div className={styles.meta}>
                            <span>
                              SKU: <code>{p.sku_code}</code> • Категория:{" "}
                              {p.category_name} • Продавец:{" "}
                              {p.seller_legal_name} • Обновлено:{" "}
                              {formatDateTime(p.updated_at)}
                            </span>
                            {p.seller_is_risky && (
                              <span
                                className={`${styles.badge} ${styles.badgeWarn}`}
                              >
                                <AlertTriangle size={12} /> Рискованный продавец
                                (BR-A7)
                              </span>
                            )}
                          </div>
                        </div>
                        <span
                          className={`${styles.badge} ${
                            p.moderation_status === "published"
                              ? styles.badgeSuccess
                              : p.moderation_status === "pending_moderation"
                              ? styles.badgeWarn
                              : styles.badgeDanger
                          }`}
                        >
                          {MODERATION_STATUS_LABELS[p.moderation_status]}
                        </span>
                      </div>

                      {/* Блок предпросмотра фото, описания и характеристик товара перед публикацией */}
                      <div className={styles.infoBox}>
                        <div className={styles.productPreview}>
                          {/* Превью загруженного изображения товара (клик открывает PhotoModal) */}
                          {p.image_url ? (
                            <button
                              type="button"
                              className={styles.productPhotoBox}
                              title="Нажмите для увеличения фотографии товара"
                              onClick={() =>
                                setPreviewPhoto({
                                  src: p.image_url!,
                                  title: `Фотография товара: ${p.title}`,
                                })
                              }
                            >
                              <img
                                src={p.image_url}
                                alt={p.title}
                                className={styles.productPhotoImg}
                              />
                            </button>
                          ) : (
                            <div className={styles.productPhotoEmpty}>
                              <ImageOff size={20} />
                              <span>Нет фото</span>
                            </div>
                          )}

                          {/* Описание и структурированные характеристики (attributes_json) */}
                          <div className={styles.productDetails}>
                            <div>{p.description}</div>

                            {attrs.length > 0 && (
                              <div className={styles.attrSection}>
                                <div className={styles.attrHeading}>
                                  Характеристики товара (attributes_json):
                                </div>
                                <div className={styles.attrList}>
                                  {attrs.map(([k, v]) => (
                                    <span key={k} className={styles.attrChip}>
                                      <strong>{k}:</strong> {v}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {p.moderation_comment && (
                              <div
                                style={{
                                  marginTop: 6,
                                  color: "var(--warning-hover)",
                                }}
                              >
                                Комментарий модерации: {p.moderation_comment}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Поле ввода комментария и кнопки принятия решения по карточке */}
                      <input
                        className={styles.commentInput}
                        placeholder="Комментарий модератора (BR-C4)..."
                        value={getComment(cKey)}
                        onChange={(e) => setComment(cKey, e.target.value)}
                      />

                      <div className={styles.actions}>
                        {p.moderation_status !== "published" && (
                          <button
                            type="button"
                            className={styles.btnSuccess}
                            onClick={() =>
                              handleModerateProduct(
                                p.product_id,
                                "published",
                                getComment(cKey) ||
                                  "Соответствует правилам площадки."
                              )
                            }
                          >
                            Опубликовать в каталоге
                          </button>
                        )}
                        {p.moderation_status !== "rejected" && (
                          <button
                            type="button"
                            className={styles.btnWarning}
                            onClick={() =>
                              handleModerateProduct(
                                p.product_id,
                                "rejected",
                                getComment(cKey) ||
                                  "Требуется доработка описания карточки."
                              )
                            }
                          >
                            Отклонить на доработку
                          </button>
                        )}
                        {p.moderation_status !== "blocked" && (
                          <button
                            type="button"
                            className={styles.btnDanger}
                            onClick={() =>
                              handleModerateProduct(
                                p.product_id,
                                "blocked",
                                getComment(cKey) || "Нарушение правил площадки."
                              )
                            }
                          >
                            Заблокировать карточку
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* ВКЛАДКА 3: АРБИТРАЖ ВОЗВРАТОВ */}
          {tab === "disputes" && (
            <div>
              <div className={styles.filterRow}>
                {(
                  [
                    ["all", "Все"],
                    ["pending", "На рассмотрении"],
                    ["approved", "Согласованы"],
                    ["rejected_dispute", "Отклонены / В споре"],
                    ["completed", "Завершены"],
                  ] as [DispFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDispFilter(key)}
                    className={`${styles.filterPill} ${
                      dispFilter === key ? styles.filterPillActive : ""
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className={styles.list}>
                {filteredReturnRequests.length === 0 ? (
                  <div className={styles.card}>
                    <p className={styles.meta}>
                      Заявок на возврат и споров в выбранном статусе нет.
                    </p>
                  </div>
                ) : (
                  filteredReturnRequests.map((req) => {
                    const disp = req.dispute;
                    const cKey = `disp-${disp?.dispute_id ?? req.return_id}`;

                    return (
                      <article key={req.return_id} className={styles.card}>
                        <div className={styles.cardTop}>
                          <div>
                            <strong style={{ fontSize: 16 }}>
                              {disp
                                ? `Спор #${disp.dispute_id} по возврату #${req.return_id}`
                                : `Возврат #${req.return_id}`}
                            </strong>
                            <div className={styles.meta}>
                              Заказ: <code>{req.order_number}</code> • Товар:{" "}
                              <strong>{req.product_title}</strong> • Сумма:{" "}
                              <strong>{formatRub(req.refund_amount)}</strong>
                            </div>
                          </div>
                          <span
                            className={`${styles.badge} ${
                              disp?.status === "open"
                                ? styles.badgeDanger
                                : req.status === "completed"
                                ? styles.badgeSuccess
                                : styles.badgeWarn
                            }`}
                          >
                            {disp
                              ? disp.status === "open"
                                ? "Спор открыт (требуется арбитраж)"
                                : disp.status === "resolved_buyer"
                                ? "Арбитраж: в пользу покупателя"
                                : "Арбитраж: в пользу продавца"
                              : RETURN_STATUS_LABELS[req.status]}
                          </span>
                        </div>

                        <div className={styles.infoBox}>
                          <div>
                            <strong>Причина возврата:</strong> {req.reason}
                          </div>
                          {req.buyer_comment && (
                            <div>
                              <strong>Комментарий покупателя:</strong> «
                              {req.buyer_comment}»
                            </div>
                          )}
                          {req.seller_reject_reason && (
                            <div
                              style={{ marginTop: 4, color: "var(--danger)" }}
                            >
                              <strong>Причина отказа продавца:</strong>{" "}
                              {req.seller_reject_reason}
                            </div>
                          )}
                          {req.photo_url && (
                            <img
                              src={req.photo_url}
                              alt="Фото дефекта от покупателя"
                              className={styles.photoThumb}
                              style={{ cursor: "zoom-in" }}
                              title="Нажмите для увеличения и скачивания"
                              onClick={() =>
                                setPreviewPhoto({
                                  src: req.photo_url!,
                                  title: `Фотография дефекта (возврат #${req.return_id})`,
                                })
                              }
                            />
                          )}
                        </div>

                        {disp && disp.status === "open" ? (
                          <>
                            <input
                              className={styles.commentInput}
                              placeholder="Обоснование решения арбитража..."
                              value={getComment(cKey)}
                              onChange={(e) => setComment(cKey, e.target.value)}
                            />
                            <div className={styles.actions}>
                              <button
                                type="button"
                                className={styles.btnSuccess}
                                onClick={() =>
                                  handleResolveDispute(
                                    req.return_id,
                                    "resolved_buyer",
                                    getComment(cKey)
                                  )
                                }
                              >
                                Решить в пользу покупателя (выдать код возврата
                                ПВЗ)
                              </button>
                              <button
                                type="button"
                                className={styles.btnDanger}
                                onClick={() =>
                                  handleResolveDispute(
                                    req.return_id,
                                    "resolved_seller",
                                    getComment(cKey)
                                  )
                                }
                              >
                                Решить в пользу продавца (отклонить возврат)
                              </button>
                            </div>
                          </>
                        ) : disp ? (
                          <div className={styles.meta}>
                            Решение арбитража ({formatDateTime(disp.resolved_at)}
                            ): <strong>{disp.resolution_comment}</strong>
                          </div>
                        ) : (
                          <div className={styles.meta}>
                            Спор не открыт — заявка обрабатывается в штатном
                            порядке.
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Модальное окно увеличенного просмотра фотографий (товары и возвраты) */}
      <PhotoModal
        src={previewPhoto?.src ?? null}
        title={previewPhoto?.title ?? "Просмотр изображения"}
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
