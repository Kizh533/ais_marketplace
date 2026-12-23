"use client";

/**
 * Экранная форма каталога товаров (/catalog, ВИ «Поиск и выбор товаров»).
 * Загружает опубликованные товары и остатки из MS SQL Server (GET /api/catalog),
 * поддерживает поиск, фильтрацию, сортировку и интерактивный степпер корзины.
 */

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  Star,
  ShoppingCart,
  Package,
  SlidersHorizontal,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { CategoryDTO, ProductDTO, formatRub } from "@/lib/mock-data";
import styles from "./page.module.css";

// Допустимые режимы сортировки карточек в каталоге
type SortMode = "rating_desc" | "price_asc" | "price_desc" | "title_asc";

/**
 * Компонент страницы каталога товаров (маршрут `/catalog`).
 * Реализует многокритериальную фильтрацию по иерархии категорий, диапазону цен,
 * минимальному рейтингу, полнотекстовый поиск и добавление позиций в корзину.
 */
export default function CatalogPage() {
  // Хук навигации для перенаправления гостя на страницу авторизации
  const router = useRouter();
  // Извлечение состояния корзины, текущей роли и операций над корзиной из глобального стора
  const { cart, activeRole, addToCart, updateCartQty, notify } =
    useMarketplace();

  /** Обработчик добавления в корзину с перенаправлением неавторизованного гостя на /profile */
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

  // Полный список опубликованных товаров каталога из БД
  const [products, setProducts] = useState<ProductDTO[]>([]);
  // Справочник категорий (родительских и листовых) для построения дерева фильтрации
  const [categories, setCategories] = useState<CategoryDTO[]>([]);
  // Индикатор загрузки данных каталога с сервера
  const [loading, setLoading] = useState(true);

  // Строка поискового запроса по названию, описанию и артикулу SKU
  const [query, setQuery] = useState("");
  // Идентификатор выбранной категории фильтрации ("all" — все категории)
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("all");
  // Нижняя граница фильтра по цене (в рублях)
  const [minPrice, setMinPrice] = useState<string>("");
  // Верхняя граница фильтра по цене (в рублях)
  const [maxPrice, setMaxPrice] = useState<string>("");
  // Пороговое значение минимального рейтинга товара
  const [minRating, setMinRating] = useState<string>("0");
  // Активный режим сортировки списка товаров
  const [sortMode, setSortMode] = useState<SortMode>("rating_desc");

  // Эффект чтения query-параметра category из URL и загрузки актуального каталога из БД
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const catParam = params.get("category");
    if (catParam) setSelectedCategoryId(catParam);

    let active = true;
    // Запрос опубликованных товаров и категорий через REST API каталога
    fetch("/api/catalog", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        setProducts(Array.isArray(data.products) ? data.products : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  /**
   * Мемоизированное формирование иерархического списка опций для фильтра категорий каталога:
   * включает родительские категории (например, «Электроника»), их дочерние
   * листовые подкатегории и самостоятельные листовые категории (например, «Другое»).
   */
  const categoryOptions = useMemo(() => {
    const parents = categories.filter(
      (c) => !c.is_leaf && c.parent_id === null
    );
    const standaloneLeaves = categories.filter(
      (c) => c.is_leaf && c.parent_id === null
    );

    const options: { id: number; label: string }[] = [];
    for (const parent of parents) {
      // Подсчитываем товары родительской категории и всех ее дочерних подкатегорий
      const childIds = new Set(
        categories
          .filter((c) => c.parent_id === parent.category_id)
          .map((c) => c.category_id)
      );
      const groupCount = products.filter(
        (p) => p.category_id === parent.category_id || childIds.has(p.category_id)
      ).length;

      options.push({
        id: parent.category_id,
        label: `${parent.category_name} (все подкатегории, ${groupCount})`,
      });

      const children = categories.filter(
        (c) => c.parent_id === parent.category_id
      );
      for (const child of children) {
        const count = products.filter(
          (p) => p.category_id === child.category_id
        ).length;
        options.push({
          id: child.category_id,
          label: `— ${child.category_name} (${count})`,
        });
      }
    }

    for (const leaf of standaloneLeaves) {
      const count = products.filter(
        (p) => p.category_id === leaf.category_id
      ).length;
      options.push({
        id: leaf.category_id,
        label: `${leaf.category_name} (${count})`,
      });
    }

    return options;
  }, [categories, products]);

  /**
   * Мемоизированная фильтрация и сортировка каталога по активным параметрам.
   * При выборе родительской категории (например, «Электроника») в выборку
   * включаются товары самой категории и всех ее дочерних листовых подкатегорий.
   */
  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const minP = minPrice ? Number(minPrice) : 0;
    const maxP = maxPrice ? Number(maxPrice) : Infinity;
    const minR = Number(minRating) || 0;

    // Строим множество допустимых category_id с учетом вложенных подкатегорий
    let allowedCategoryIds: Set<number> | null = null;
    if (selectedCategoryId !== "all") {
      const targetId = Number(selectedCategoryId);
      allowedCategoryIds = new Set<number>([targetId]);
      // Обходим дерево в ширину, чтобы поддержать любую глубину вложенности подкатегорий
      let added = true;
      while (added) {
        added = false;
        for (const c of categories) {
          if (
            c.parent_id !== null &&
            allowedCategoryIds.has(c.parent_id) &&
            !allowedCategoryIds.has(c.category_id)
          ) {
            allowedCategoryIds.add(c.category_id);
            added = true;
          }
        }
      }
    }

    const list = products.filter((p) => {
      if (allowedCategoryIds && !allowedCategoryIds.has(p.category_id)) {
        return false;
      }
      if (p.price < minP || p.price > maxP) return false;
      if (p.rating < minR) return false;
      if (q) {
        const hay =
          `${p.title} ${p.sku_code} ${p.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortMode === "price_asc") return a.price - b.price;
      if (sortMode === "price_desc") return b.price - a.price;
      if (sortMode === "title_asc") return a.title.localeCompare(b.title, "ru");
      return b.rating - a.rating;
    });
  }, [
    products,
    categories,
    query,
    selectedCategoryId,
    minPrice,
    maxPrice,
    minRating,
    sortMode,
  ]);

  // Суммарное количество единиц товаров в корзине покупателя для кнопки быстрого перехода
  const totalCartItems = cart.reduce((s, c) => s + c.quantity, 0);

  /** Обработчик сброса всех фильтров, поисковой строки и сортировки к значениям по умолчанию */
  const resetFilters = () => {
    setQuery("");
    setSelectedCategoryId("all");
    setMinPrice("");
    setMaxPrice("");
    setMinRating("0");
    setSortMode("rating_desc");
  };

  return (
    <div>
      {/* Заголовок страницы каталога и кнопка быстрого перехода в корзину для покупателя */}
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.title}>Каталог товаров</h1>
          <p className={styles.subtitle}>
            ВИ «Поиск и выбор товаров» • Актуальные предложения и остатки из БД
          </p>
        </div>

        {activeRole === "buyer" && (
          <Link href="/cart" className={styles.cartJump}>
            <ShoppingCart size={16} />
            Перейти в корзину ({totalCartItems})
          </Link>
        )}
      </div>

      {/* Двухколоночная разметка: слева панель фильтров, справа панель поиска и сетка карточек */}
      <div className={styles.layout}>
        {/* Боковая панель фильтров по категории, цене и рейтингу */}
        <aside className={styles.sidebar} aria-label="Фильтры каталога">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontWeight: 700,
            }}
          >
            <SlidersHorizontal size={16} />
            Фильтры
          </div>

          {/* Выбор категории товаров с поддержкой иерархии */}
          <div className={styles.filterGroup}>
            <label htmlFor="cat-filter" className={styles.filterLabel}>
              Категория товара
            </label>
            <select
              id="cat-filter"
              className={styles.select}
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
            >
              <option value="all">Все категории ({products.length})</option>
              {categoryOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Диапазон цены «От» и «До» в рублях */}
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>Цена, ₽</span>
            <div className={styles.priceRow}>
              <input
                type="number"
                className={styles.input}
                placeholder="От"
                min={0}
                value={minPrice}
                onChange={(e) => setMinPrice(e.target.value)}
              />
              <input
                type="number"
                className={styles.input}
                placeholder="До"
                min={0}
                value={maxPrice}
                onChange={(e) => setMaxPrice(e.target.value)}
              />
            </div>
          </div>

          {/* Фильтр по минимальному рейтингу товара */}
          <div className={styles.filterGroup}>
            <label htmlFor="rating-filter" className={styles.filterLabel}>
              Минимальный рейтинг
            </label>
            <select
              id="rating-filter"
              className={styles.select}
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
            >
              <option value="0">Любой рейтинг</option>
              <option value="4.5">От 4.5 и выше</option>
              <option value="4.7">От 4.7 и выше</option>
              <option value="4.8">От 4.8 и выше</option>
            </select>
          </div>

          {/* Кнопка полного сброса фильтров */}
          <button
            type="button"
            className={styles.resetBtn}
            onClick={resetFilters}
          >
            Сбросить фильтры
          </button>
        </aside>

        {/* Основная область каталога: панель инструментов и товарная выдача */}
        <div>
          {/* Верхняя панель с полнотекстовым поиском и выбором сортировки */}
          <div className={styles.toolbar}>
            <div className={styles.searchWrap}>
              <Search size={16} className={styles.searchIcon} />
              <input
                type="search"
                className={styles.searchInput}
                placeholder="Поиск по названию, описанию или артикулу SKU..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className={styles.sortWrap}>
              <label htmlFor="sort-select">Сортировка:</label>
              <select
                id="sort-select"
                className={styles.select}
                style={{ width: "auto" }}
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
              >
                <option value="rating_desc">По рейтингу (убыв.)</option>
                <option value="price_asc">Сначала дешевле</option>
                <option value="price_desc">Сначала дороже</option>
                <option value="title_asc">По алфавиту (А–Я)</option>
              </select>
            </div>
          </div>

          {/* Условный вывод: состояние загрузки, пустая выдача или сетка карточек товаров */}
          {loading ? (
            <div className={styles.emptyState}>
              <p>Загрузка каталога из MS SQL Server...</p>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className={styles.emptyState}>
              <p>По заданным параметрам товары не найдены.</p>
            </div>
          ) : (
            <div className={styles.grid}>
              {filteredProducts.map((product) => {
                const available = product.available_quantity;
                const inCart = cart.find(
                  (c) => c.product_id === product.product_id
                );

                // Безопасный разбор JSON-строки характеристик товара для превью-чипов
                let attrs: Record<string, string> = {};
                try {
                  attrs = JSON.parse(product.attributes_json);
                } catch {
                  attrs = {};
                }

                return (
                  <article key={product.product_id} className={styles.card}>
                    {/* Область изображения со значками артикула SKU и рейтинга */}
                    <Link
                      href={`/catalog/${product.product_id}`}
                      className={styles.thumb}
                    >
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt={product.title}
                          className={styles.thumbImg}
                        />
                      ) : (
                        <Package size={42} color="#94a3b8" strokeWidth={1.6} />
                      )}
                      <span className={styles.skuTag}>{product.sku_code}</span>
                      <span className={styles.ratingPill}>
                        <Star size={12} fill="#f59e0b" color="#f59e0b" />
                        {product.rating.toFixed(1)}
                      </span>
                    </Link>

                    {/* Информационная часть карточки: категория, название, характеристики и остаток */}
                    <div className={styles.cardBody}>
                      <span className={styles.catLabel}>
                        {product.category_name}
                      </span>
                      <Link href={`/catalog/${product.product_id}`}>
                        <h2 className={styles.productTitle}>{product.title}</h2>
                      </Link>
                      <p className={styles.desc}>{product.description}</p>

                      {/* Краткий перечень первых трех характеристик товара */}
                      <div className={styles.attrs}>
                        {Object.entries(attrs)
                          .slice(0, 3)
                          .map(([k, v]) => (
                            <span key={k} className={styles.attrChip}>
                              {k}: {v}
                            </span>
                          ))}
                      </div>

                      {/* Строка с наименованием продавца и индикатором доступного остатка */}
                      <div className={styles.sellerRow}>
                        <span>{product.seller_legal_name}</span>
                        <span
                          className={
                            available > 5 ? styles.stockOk : styles.stockLow
                          }
                        >
                          В наличии: {available} шт.
                        </span>
                      </div>
                    </div>

                    {/* Подвал карточки: цена и управление количеством в корзине */}
                    <div className={styles.cardFooter}>
                      <span className={styles.price}>
                        {formatRub(product.price)}
                      </span>

                      {inCart ? (
                        /* Интерактивный степпер количества товара в корзине */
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
                      ) : (
                        /* Кнопка добавления товара в корзину с блокировкой при нулевом остатке */
                        <button
                          type="button"
                          disabled={available <= 0}
                          onClick={() =>
                            handleAddToCart(product.product_id, product.title)
                          }
                          className={styles.addBtn}
                        >
                          <ShoppingCart size={15} /> В корзину
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
