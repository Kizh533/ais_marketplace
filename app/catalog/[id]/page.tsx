"use client";

/**
 * Динамическая страница карточки товара (/catalog/[id]).
 * Загружает полные данные товара из БД (GET /api/catalog/[id]), включая дату
 * последнего обновления updated_at, характеристики и актуальный остаток.
 */

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Star,
  ShoppingCart,
  Package,
  Store,
  ShieldCheck,
  Clock,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { ProductDTO, formatDateTime, formatRub } from "@/lib/mock-data";
import styles from "./page.module.css";

/**
 * Компонент детальной карточки товара (маршрут `/catalog/[id]`).
 * Отображает фотографию, цену, остаток, рейтинг продавца, таблицу характеристик
 * и элементы управления добавлением товара в корзину.
 */
export default function ProductDetailPage() {
  // Извлечение динамического параметра идентификатора товара из маршрута URL
  const params = useParams();
  // Хук программной навигации для перенаправления неавторизованных гостей
  const router = useRouter();
  const idParam = String(params?.id ?? "");

  // Доступ к состоянию корзины, активной роли и методам обновления корзины из контекста
  const { cart, activeRole, addToCart, updateCartQty, notify } =
    useMarketplace();

  /** Обработчик добавления в корзину: неавторизованного гостя направляет на /profile */
  const handleAddToCart = async (productId: number, title: string) => {
    if (!activeRole) {
      notify(
        "Для добавления товаров в корзину выполните вход или регистрацию.",
        "info"
      );
      router.push("/profile");
      return;
    }
    await addToCart(productId, title);
  };

  // Полный объект данных выбранного товара (null, если не найден)
  const [product, setProduct] = useState<ProductDTO | null>(null);
  // Флаг процесса загрузки карточки товара с сервера
  const [loading, setLoading] = useState(true);

  // Эффект загрузки детальных данных товара при изменении идентификатора маршрута
  useEffect(() => {
    if (!idParam) return;
    let active = true;
    // Запрос сведений о товаре и складском остатке по его ID без кэширования
    fetch(`/api/catalog/${idParam}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        setProduct(data?.product ?? null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [idParam]);

  // Состояние ожидания ответа сервера при загрузке карточки
  if (loading) {
    return <p style={{ color: "var(--text-muted)" }}>Загрузка карточки товара...</p>;
  }

  // Заглушка для случая, если товар с указанным ID отсутствует или снят с публикации
  if (!product) {
    return (
      <div className={styles.notFound}>
        <h1 className={styles.title}>Товар не найден</h1>
        <p style={{ color: "var(--text-secondary)", margin: "10px 0 18px" }}>
          Возможно, карточка была удалена или еще не опубликована.
        </p>
        <Link href="/catalog" className={styles.backLink}>
          <ArrowLeft size={16} /> Вернуться в каталог
        </Link>
      </div>
    );
  }

  // Вычисление доступного остатка и проверка наличия текущей позиции в корзине
  const available = product.available_quantity;
  const inCart = cart.find((c) => c.product_id === product.product_id);

  // Безопасный разбор JSON-объекта с техническими характеристиками товара
  let attributes: Record<string, string> = {};
  try {
    attributes = JSON.parse(product.attributes_json);
  } catch {
    attributes = {};
  }

  return (
    <div>
      {/* Навигационная ссылка возврата к общему каталогу товаров */}
      <Link href="/catalog" className={styles.backLink}>
        <ArrowLeft size={16} /> Вернуться в каталог
      </Link>

      {/* Двухколоночный макет карточки: изображение слева, сведения и покупка справа */}
      <div className={styles.layout}>
        {/* Крупное изображение товара (или иконка-заглушка при отсутствии URL) */}
        <div className={styles.imagePanel}>
          {product.image_url ? (
            <img
              src={product.image_url}
              alt={product.title}
              className={styles.image}
            />
          ) : (
            <Package size={64} color="#94a3b8" strokeWidth={1.4} />
          )}
        </div>

        {/* Подробная информация о товаре, продавце и панель действий */}
        <div className={styles.infoPanel}>
          {/* Верхняя строка метаданных: категория, артикул SKU и рейтинг */}
          <div className={styles.metaTop}>
            <span className={styles.catBadge}>{product.category_name}</span>
            <span className={styles.skuCode}>SKU: {product.sku_code}</span>
            <span className={styles.ratingBadge}>
              <Star size={13} fill="#f59e0b" color="#f59e0b" />
              {product.rating.toFixed(1)}
            </span>
          </div>

          <h1 className={styles.title}>{product.title}</h1>

          {/* Информационный блок продавца и актуального складского остатка */}
          <div className={styles.sellerBox}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Store size={16} color="#2563eb" />
              <span>
                Продавец: <strong>{product.seller_legal_name}</strong> (рейтинг{" "}
                {product.seller_rating.toFixed(1)})
              </span>
            </div>
            <span
              className={available > 5 ? styles.stockOk : styles.stockLow}
            >
              В наличии на складе: {available} шт.
            </span>
          </div>

          {/* Блок цены и управления добавлением в корзину / степпером количества */}
          <div className={styles.priceRow}>
            <span className={styles.price}>{formatRub(product.price)}</span>

            {inCart ? (
              /* Степпер изменения количества и кнопка перехода в корзину для покупателя */
              <div className={styles.stepperWrap}>
                <div className={styles.stepper}>
                  <button
                    type="button"
                    className={styles.stepBtn}
                    onClick={() => updateCartQty(product.product_id, -1)}
                    aria-label="Уменьшить количество"
                  >
                    −
                  </button>
                  <span className={styles.stepVal}>{inCart.quantity}</span>
                  <button
                    type="button"
                    className={styles.stepBtn}
                    disabled={inCart.quantity >= available}
                    onClick={() => updateCartQty(product.product_id, 1)}
                    aria-label="Увеличить количество"
                  >
                    +
                  </button>
                </div>
                {activeRole === "buyer" && (
                  <Link href="/cart" className={styles.cartLink}>
                    <ShoppingCart size={15} /> Перейти в корзину
                  </Link>
                )}
              </div>
            ) : (
              /* Кнопка первичного добавления товара в корзину */
              <button
                type="button"
                className={styles.addBtn}
                disabled={available <= 0}
                onClick={() =>
                  handleAddToCart(product.product_id, product.title)
                }
              >
                <ShoppingCart size={17} /> Добавить в корзину
              </button>
            )}
          </div>

          {/* Секция полного текстового описания товара */}
          <div>
            <h2 className={styles.sectionTitle}>Описание товара</h2>
            <p className={styles.description}>{product.description}</p>
          </div>

          {/* Таблица структурированных технических характеристик из JSON-атрибутов */}
          <div>
            <h2 className={styles.sectionTitle}>Характеристики</h2>
            <table className={styles.attrsTable}>
              <tbody>
                <tr>
                  <th>Артикул (SKU)</th>
                  <td>
                    <code>{product.sku_code}</code>
                  </td>
                </tr>
                <tr>
                  <th>Категория</th>
                  <td>{product.category_name}</td>
                </tr>
                {Object.entries(attributes).map(([key, val]) => (
                  <tr key={key}>
                    <th>{key}</th>
                    <td>{val}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Служебный подвал карточки: гарантия эскроу, условия возврата и время обновления */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 10,
              fontSize: 12.5,
              color: "var(--text-muted)",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <ShieldCheck size={16} color="#059669" />
              Сделка защищена эскроу • Возврат в течение 7 дней (ЗоЗПП ст. 26.1)
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Clock size={14} /> Обновлено: {formatDateTime(product.updated_at)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
