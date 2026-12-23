"use client";

/**
 * Главная страница (витрина) АИС маркетплейса.
 * Загружает опубликованные товары и категории из MS SQL Server (GET /api/catalog).
 */

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ShieldCheck,
  Truck,
  RotateCcw,
  Star,
  ShoppingCart,
  Tag,
  Package,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { CategoryDTO, ProductDTO, formatRub } from "@/lib/mock-data";
import styles from "./page.module.css";

/**
 * Компонент главной витрины маркетплейса (маршрут `/`).
 * Отображает приветственный баннер, популярные категории, хиты продаж и преимущества площадки.
 */
export default function HomePage() {
  // Хук программной навигации Next.js для перенаправления неавторизованных пользователей
  const router = useRouter();
  // Получение состояния корзины, активной роли и действий управления корзиной из глобального контекста
  const { cart, activeRole, addToCart, updateCartQty, notify } =
    useMarketplace();

  /** Обработчик добавления в корзину: гостя перенаправляет на страницу входа /profile */
  const handleAddClick = async (productId: number, title: string) => {
    if (!activeRole) {
      notify("Войдите или зарегистрируйтесь, чтобы добавить товар в корзину.", "info");
      router.push("/profile");
      return;
    }
    await addToCart(productId, title);
  };

  // Список опубликованных товаров витрины, загруженных из базы данных
  const [products, setProducts] = useState<ProductDTO[]>([]);
  // Список категорий каталога для отображения блока популярных категорий
  const [categories, setCategories] = useState<CategoryDTO[]>([]);
  // Индикатор состояния первичной загрузки витрины
  const [loading, setLoading] = useState(true);

  // Эффект первичной загрузки данных витрины и категорий из БД при монтировании страницы
  useEffect(() => {
    let active = true;
    // Запрос актуального списка товаров и категорий из API без кэширования
    fetch("/api/catalog", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        setProducts(Array.isArray(data.products) ? data.products : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
      })
      .catch(() => {
        if (!active) return;
        setProducts([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Выделение конечных (листовых) категорий и формирование подборки 4 лучших товаров по рейтингу
  const leafCategories = categories.filter((c) => c.is_leaf);
  const bestsellers = [...products]
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 4);

  return (
    <div>
      {/* Приветственный баннер (Hero-секция) с ключевыми действиями */}
      <section className={styles.hero}>
        <div className={styles.heroBadge}>
          <ShieldCheck size={14} /> Защита сделок по механизму эскроу
        </div>
        <h1 className={styles.heroTitle}>
          Покупайте безопасно с доставкой в удобный ПВЗ
        </h1>
        <p className={styles.heroText}>
          Проверенные продавцы, прозрачные цены, отслеживание каждого этапа
          доставки и заморозка оплаты до получения заказа по одноразовому коду.
        </p>
        {/* Кнопки быстрого перехода в каталог и к форме авторизации для гостя */}
        <div className={styles.heroActions}>
          <Link href="/catalog" className={styles.primaryBtn}>
            Перейти в каталог <ArrowRight size={16} />
          </Link>
          {!activeRole && (
            <Link href="/profile" className={styles.secondaryBtn}>
              Войти / Регистрация
            </Link>
          )}
        </div>
      </section>

      {/* Секция «Популярные категории» с переходом к отфильтрованному каталогу */}
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>Популярные категории</h2>
        <Link href="/catalog" className={styles.allLink}>
          Весь каталог <ArrowRight size={15} />
        </Link>
      </div>

      {/* Сетка карточек листовых категорий с подсчетом количества доступных товаров */}
      <div className={styles.catGrid}>
        {leafCategories.map((cat) => {
          const count = products.filter(
            (p) => p.category_id === cat.category_id
          ).length;
          return (
            <Link
              key={cat.category_id}
              href={`/catalog?category=${cat.category_id}`}
              className={styles.catCard}
            >
              <span className={styles.catIcon}>
                <Tag size={20} />
              </span>
              <div>
                <div className={styles.catName}>{cat.category_name}</div>
                <div className={styles.catCount}>Товаров: {count}</div>
              </div>
            </Link>
          );
        })}
      </div>

      {/* Заголовок витрины «Хиты продаж» */}
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>Хиты продаж</h2>
        <Link href="/catalog" className={styles.allLink}>
          Смотреть все <ArrowRight size={15} />
        </Link>
      </div>

      {/* Условный рендеринг: индикатор загрузки или сетка карточек хитов продаж */}
      {loading ? (
        <p style={{ color: "var(--text-muted)", marginBottom: 32 }}>
          Загрузка товаров из базы данных...
        </p>
      ) : (
        <div className={styles.productGrid}>
          {bestsellers.map((product) => {
            const inCart = cart.find(
              (c) => c.product_id === product.product_id
            );
            const canBuy = activeRole === "buyer";

            return (
              <article key={product.product_id} className={styles.productCard}>
                {/* Изображение товара и бейдж пользовательского рейтинга */}
                <Link
                  href={`/catalog/${product.product_id}`}
                  className={styles.imgBox}
                >
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.title}
                      className={styles.productImg}
                    />
                  ) : (
                    <Package size={40} color="#94a3b8" />
                  )}
                  <span className={styles.ratingBadge}>
                    <Star size={12} fill="#f59e0b" color="#f59e0b" />
                    {product.rating.toFixed(1)}
                  </span>
                </Link>

                {/* Основное содержимое карточки: наименование и краткое описание */}
                <div className={styles.cardBody}>
                  <Link href={`/catalog/${product.product_id}`}>
                    <h3 className={styles.productTitle}>{product.title}</h3>
                  </Link>
                  <p className={styles.productDesc}>{product.description}</p>
                </div>

                {/* Подвал карточки: цена и ролевой элемент управления покупкой */}
                <div className={styles.cardFooter}>
                  <span className={styles.price}>
                    {formatRub(product.price)}
                  </span>
                  {canBuy ? (
                    inCart ? (
                      /* Интерактивный степпер количества для товара, уже добавленного в корзину */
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
                          disabled={inCart.quantity >= product.available_quantity}
                          onClick={() => updateCartQty(product.product_id, 1)}
                          aria-label="Увеличить количество"
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      /* Кнопка первичного добавления товара в корзину покупателя */
                      <button
                        type="button"
                        disabled={product.available_quantity <= 0}
                        className={styles.addBtn}
                        onClick={() =>
                          handleAddClick(product.product_id, product.title)
                        }
                      >
                        <ShoppingCart size={15} /> В корзину
                      </button>
                    )
                  ) : !activeRole ? (
                    /* Кнопка добавления для гостя (инициирует переход на страницу входа) */
                    <button
                      type="button"
                      disabled={product.available_quantity <= 0}
                      className={styles.addBtn}
                      onClick={() =>
                        handleAddClick(product.product_id, product.title)
                      }
                    >
                      <ShoppingCart size={15} /> В корзину
                    </button>
                  ) : (
                    /* Ссылка просмотра карточки для служебных ролей (продавец, модератор и др.) */
                    <Link
                      href={`/catalog/${product.product_id}`}
                      className={styles.allLink}
                    >
                      Подробнее
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Секция ключевых преимуществ и гарантий площадки */}
      <section className={styles.benefits}>
        <div className={styles.benefitCard}>
          <ShieldCheck size={22} color="#2563eb" style={{ flexShrink: 0 }} />
          <div>
            <div className={styles.benefitTitle}>Безопасная оплата эскроу</div>
            <div className={styles.benefitText}>
              Средства замораживаются до подтверждения выдачи заказа на ПВЗ.
            </div>
          </div>
        </div>
        <div className={styles.benefitCard}>
          <Truck size={22} color="#2563eb" style={{ flexShrink: 0 }} />
          <div>
            <div className={styles.benefitTitle}>Прозрачная логистика</div>
            <div className={styles.benefitText}>
              Отслеживание всех этапов комплектации, отгрузки и прибытия на ПВЗ.
            </div>
          </div>
        </div>
        <div className={styles.benefitCard}>
          <RotateCcw size={22} color="#2563eb" style={{ flexShrink: 0 }} />
          <div>
            <div className={styles.benefitTitle}>Простой возврат и арбитраж</div>
            <div className={styles.benefitText}>
              Возврат товара в течение 7 дней и независимый арбитраж при спорах.
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
