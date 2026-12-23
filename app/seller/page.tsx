"use client";

/**
 * Личный кабинет продавца (/seller).
 *
 * Содержит 4 вкладки, полностью интегрированные с MS SQL Server:
 * 1) Онбординг и верификация (загрузка PDF-документов CON-4 через FormData);
 * 2) Карточки товаров: выбор одобренного юрлица (BR-C1) и ТОЛЬКО его складских ячеек,
 *    проверка уникальности SKU (sp_CheckSellerSkuUnique), загрузка фото и характеристик
 *    (пары ключ-значение или .json файл), доработка отклоненных карточек и гибкое
 *    управление остатками/резервом;
 * 3) Согласование возвратов (одобрение формирует 7-значный код возврата для ПВЗ);
 * 4) Аналитика продаж из реплики MarketplaceAnalyticsDB (с датой продажи и % комиссии).
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ShieldCheck,
  PackagePlus,
  RotateCcw,
  FileCheck2,
  Package,
  CheckCircle2,
  BarChart3,
  FileText,
  Plus,
  Trash2,
  Upload,
  Edit3,
  X,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import PhotoModal from "@/components/PhotoModal";
import {
  TaxStatus,
  TAX_STATUS_LABELS,
  MODERATION_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  GovCheckResult,
  SellerProfileDTO,
  OnboardingApplicationDTO,
  ProductDTO,
  CategoryDTO,
  StorageCellDTO,
  ReturnRequestDTO,
  SalesReportRowDTO,
  formatCellAddress,
  formatRub,
  formatDateTime,
} from "@/lib/mock-data";
import styles from "./page.module.css";

// Типы вкладок и фильтров статусов в личном кабинете продавца
type SellerTab = "onboarding" | "products" | "returns" | "analytics";
type AppFilter = "all" | "in_review" | "approved" | "rejected";
type ProductFilter = "all" | "published" | "pending_moderation" | "other";
type ReturnFilter =
  | "all"
  | "pending"
  | "approved"
  | "rejected_dispute"
  | "completed";

// Структура одной пары «название характеристики — значение» для редактора JSON-атрибутов
interface AttrPair {
  key: string;
  value: string;
}

/** Преобразует массив пар «характеристика — значение» в JSON-строку для БД */
function pairsToAttributesJson(pairs: AttrPair[], fallbackSku: string): string {
  const obj: Record<string, string> = {};
  for (const p of pairs) {
    const k = p.key.trim();
    const v = p.value.trim();
    if (k && v) obj[k] = v;
  }
  if (Object.keys(obj).length === 0) {
    obj["Артикул"] = fallbackSku;
  }
  return JSON.stringify(obj);
}

/** Преобразует JSON-строку attributes_json обратно в массив редактируемых пар */
function attributesJsonToPairs(raw: string): AttrPair[] {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed).map(([k, v]) => ({
        key: String(k),
        value: String(v),
      }));
      return entries.length > 0 ? entries : [{ key: "", value: "" }];
    }
  } catch {
    // Игнорируем некорректный JSON и возвращаем пустую строку для ввода
  }
  return [{ key: "", value: "" }];
}

/** Компонент страницы личного кабинета продавца (/seller) */
export default function SellerPage() {
  // Контекст маркетплейса: авторизованный продавец, активная роль и уведомления
  const { currentUser, activeRole, authLoading, notify } = useMarketplace();

  // Текущая выбранная вкладка кабинета продавца
  const [activeTab, setActiveTab] = useState<SellerTab>("onboarding");
  // Флаг первичной загрузки данных продавца из БД
  const [loading, setLoading] = useState(true);

  // Профили верифицированных и проверяемых юрлиц/ИП продавца
  const [sellerProfiles, setSellerProfiles] = useState<SellerProfileDTO[]>([]);
  // История заявок на онбординг продавца
  const [onboardingApps, setOnboardingApps] = useState<
    OnboardingApplicationDTO[]
  >([]);
  // Список карточек товаров, принадлежащих юрлицам продавца
  const [products, setProducts] = useState<ProductDTO[]>([]);
  // Список листовых категорий для создания новых карточек товаров (BR-F2)
  const [categories, setCategories] = useState<CategoryDTO[]>([]);
  // Полное дерево категорий (родительские и листовые) для фильтра на вкладке «Аналитика продаж»
  const [allCategories, setAllCategories] = useState<CategoryDTO[]>([]);
  // Складские ячейки адресного хранения, закрепленные за юрлицами продавца (BR-F3)
  const [storageCells, setStorageCells] = useState<StorageCellDTO[]>([]);
  // Заявки покупателей на возврат по товарам продавца
  const [returnRequests, setReturnRequests] = useState<ReturnRequestDTO[]>([]);

  // Строки детализированного отчета по продажам из реплики MarketplaceAnalyticsDB
  const [analyticsRows, setAnalyticsRows] = useState<SalesReportRowDTO[]>([]);
  // Сводные KPI-показатели выручки, комиссии площадки и чистой выплаты продавцу
  const [analyticsSummary, setAnalyticsSummary] = useState({
    orders_count: 0,
    units_sold: 0,
    gross_revenue: 0,
    marketplace_commission: 0,
    net_seller_payout: 0,
  });
  // Наименование источника данных аналитики, возвращаемое сервером
  const [analyticsSource, setAnalyticsSource] = useState(
    "MarketplaceAnalyticsDB (транзакционная реплика)"
  );
  // Текст ошибки при недоступности аналитической реплики или сбое запроса
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  // Флаг выполнения запроса к аналитической базе данных
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  // Фильтр отчета аналитики по выбранному юрлицу/ИП продавца
  const [analyticsSellerId, setAnalyticsSellerId] = useState<string>("all");
  // Фильтр категории для отчета из реплики (поддерживает «Все», родительские и листовые категории)
  const [analyticsCategoryId, setAnalyticsCategoryId] = useState<string>("all");
  // Начальная дата периода выборки аналитического отчета
  const [dateFrom, setDateFrom] = useState<string>("2026-01-01");
  // Конечная дата периода выборки аналитического отчета
  const [dateTo, setDateTo] = useState<string>("2026-12-31");

  // Идентификатор карточки, находящейся в процессе удаления (для блокировки повторного клика)
  const [deletingProductId, setDeletingProductId] = useState<number | null>(null);

  // Фильтр статуса заявок на онбординг
  const [appFilter, setAppFilter] = useState<AppFilter>("all");
  // Фильтр статуса модерации карточек товаров
  const [productFilter, setProductFilter] = useState<ProductFilter>("all");
  // Фильтр статуса заявок на возврат
  const [returnFilter, setReturnFilter] = useState<ReturnFilter>("all");

  // Поле налогового статуса в форме заявки на онбординг (BR-F5)
  const [taxStatus, setTaxStatus] = useState<TaxStatus>("ie");
  // Поле ИНН (10 цифр для ООО или 12 цифр для ИП/самозанятого)
  const [inn, setInn] = useState("780412345678");
  // Поле наименования юрлица или ФИО предпринимателя
  const [legalName, setLegalName] = useState("ИП Васильев Алексей Игоревич");
  // Поле банковских реквизитов для перечисления выплат
  const [requisites, setRequisites] = useState(
    "р/с 40802810500000334455 в ПАО Сбербанк, БИК 044030653"
  );
  // Загруженный PDF-пакет подтверждающих документов продавца (CON-4)
  const [documentsFile, setDocumentsFile] = useState<File | null>(null);
  // Флаг декларации об отсутствии судимости
  const [declCriminal, setDeclCriminal] = useState(true);
  // Флаг декларации об отсутствии просроченной задолженности по ФССП
  const [declDebt, setDeclDebt] = useState(true);
  // Флаг декларации об отсутствии процедуры банкротства
  const [declBankruptcy, setDeclBankruptcy] = useState(true);
  // Флаг согласия на обработку персональных данных (152-ФЗ)
  const [declPd, setDeclPd] = useState(true);
  // Флаг отправки формы онбординга на сервер
  const [submittingOnb, setSubmittingOnb] = useState(false);

  // Выбранное одобренное юрлицо для размещения новой карточки товара
  const [selectedSellerId, setSelectedSellerId] = useState<number>(0);
  // Уникальный артикул товара (sku_code)
  const [sku, setSku] = useState("TM-NEW-501");
  // Наименование нового товара
  const [title, setTitle] = useState("");
  // Текстовое описание товара
  const [description, setDescription] = useState("");
  // Выбранная листовая категория товара
  const [categoryId, setCategoryId] = useState<number>(0);
  // Розничная цена товара в рублях
  const [price, setPrice] = useState<string>("4990");
  // Начальный складской остаток товара в штуках
  const [qty, setQty] = useState<string>("15");
  // Выбранная складская ячейка адресного хранения
  const [cellId, setCellId] = useState<number>(0);
  // Выбранный файл изображения товара
  const [productPhoto, setProductPhoto] = useState<File | null>(null);
  // Редактируемый список пар характеристик товара (attributes_json)
  const [attrPairs, setAttrPairs] = useState<AttrPair[]>([
    { key: "Цвет", value: "" },
  ]);

  // Отклоненная карточка товара, открытая в модальном окне для доработки
  const [editingProduct, setEditingProduct] = useState<ProductDTO | null>(null);
  // Редактируемое название товара в модальном окне
  const [editTitle, setEditTitle] = useState("");
  // Редактируемый артикул (SKU) в модальном окне
  const [editSku, setEditSku] = useState("");
  // Редактируемая цена товара в модальном окне
  const [editPrice, setEditPrice] = useState("");
  // Редактируемое описание товара в модальном окне
  const [editDescription, setEditDescription] = useState("");
  // Редактируемые пары характеристик товара в модальном окне
  const [editAttrPairs, setEditAttrPairs] = useState<AttrPair[]>([]);
  // Новый файл фотографии товара при доработке карточки
  const [editPhoto, setEditPhoto] = useState<File | null>(null);
  // Флаг отправки доработанной карточки повторно на модерацию
  const [savingEdit, setSavingEdit] = useState(false);

  // Гибкие значения количества для складских операций по каждой карточке
  const [invAmounts, setInvAmounts] = useState<Record<number, string>>({});

  // Причины отклонения заявок на возврат (ключ — return_id)
  const [rejectReasons, setRejectReasons] = useState<Record<number, string>>(
    {}
  );
  // URL фотографии дефекта для полноразмерного просмотра в PhotoModal
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);
  // Идентификаторы возвратов на склад, уведомление о которых продавец уже закрыл
  const [dismissedRestockIds, setDismissedRestockIds] = useState<number[]>([]);

  // Восстанавливаем список скрытых уведомлений о пополнении остатков из localStorage
  useEffect(() => {
    if (!currentUser?.user_id) return;
    try {
      const saved = window.localStorage.getItem(
        `ais_dismissed_restocks_${currentUser.user_id}`
      );
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setDismissedRestockIds(
            parsed.filter((id): id is number => typeof id === "number")
          );
        }
      }
    } catch {
      // Игнорируем недоступность или повреждение данных localStorage
    }
  }, [currentUser?.user_id]);

  /** Скрывает текущие уведомления о пополнении остатков и запоминает их return_id в localStorage */
  const handleDismissRestockBanner = (ids: number[]) => {
    const merged = Array.from(new Set([...dismissedRestockIds, ...ids]));
    setDismissedRestockIds(merged);
    if (currentUser?.user_id) {
      try {
        window.localStorage.setItem(
          `ais_dismissed_restocks_${currentUser.user_id}`,
          JSON.stringify(merged)
        );
      } catch {
        // Игнорируем ошибку записи в localStorage
      }
    }
  };

  /** Загружает данные кабинета продавца и его заявки на возврат из БД */
  const fetchSellerData = useCallback(async () => {
    try {
      // Параллельно запрашиваем профиль/товары/ячейки продавца и заявки на возврат
      const [selRes, retRes] = await Promise.all([
        fetch("/api/seller", { cache: "no-store" }),
        fetch("/api/returns", { cache: "no-store" }),
      ]);
      if (selRes.ok) {
        const d = await selRes.json();
        const profiles: SellerProfileDTO[] = Array.isArray(d.sellerProfiles)
          ? d.sellerProfiles
          : [];
        const cats: CategoryDTO[] = Array.isArray(d.categories)
          ? d.categories
          : [];
        const allCats: CategoryDTO[] = Array.isArray(d.allCategories)
          ? d.allCategories
          : cats;
        const cells: StorageCellDTO[] = Array.isArray(d.storageCells)
          ? d.storageCells
          : [];

        setSellerProfiles(profiles);
        setOnboardingApps(
          Array.isArray(d.onboardingApps) ? d.onboardingApps : []
        );
        setProducts(Array.isArray(d.products) ? d.products : []);
        setCategories(cats);
        setAllCategories(allCats);
        setStorageCells(cells);

        const firstVerified = profiles.find(
          (p) => p.verification_status === "verified"
        );
        setSelectedSellerId((prev) => prev || (firstVerified?.seller_id ?? 0));
        setCategoryId((prev) => prev || (cats[0]?.category_id ?? 0));
      }
      if (retRes.ok) {
        const d = await retRes.json();
        setReturnRequests(
          Array.isArray(d.returnRequests) ? d.returnRequests : []
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  /** Фильтруем складские ячейки строго по выбранному юрлицу продавца */
  const sellerOwnCells = storageCells.filter(
    (c) => c.seller_id === selectedSellerId
  );

  // Автоматически выбираем первую доступную ячейку при смене юрлица продавца
  useEffect(() => {
    if (sellerOwnCells.length > 0) {
      const stillValid = sellerOwnCells.some((c) => c.cell_id === cellId);
      if (!stillValid) {
        setCellId(sellerOwnCells[0].cell_id);
      }
    } else {
      setCellId(0);
    }
  }, [selectedSellerId, sellerOwnCells, cellId]);

  /**
   * Иерархический список опций категорий для фильтра аналитики продаж:
   * сначала родительские категории с вложенными листовыми подкатегориями,
   * затем самостоятельные листовые категории верхнего уровня (например, «Другое»).
   */
  const analyticsCategoryOptions = useMemo(() => {
    const parents = allCategories.filter(
      (c) => !c.is_leaf && c.parent_id === null
    );
    const standaloneLeaves = allCategories.filter(
      (c) => c.is_leaf && c.parent_id === null
    );

    const options: { id: number; label: string }[] = [];
    for (const parent of parents) {
      options.push({
        id: parent.category_id,
        label: `${parent.category_name} (все подкатегории)`,
      });
      const children = allCategories.filter(
        (c) => c.parent_id === parent.category_id
      );
      for (const child of children) {
        options.push({
          id: child.category_id,
          label: `— ${child.category_name}`,
        });
      }
    }
    for (const leaf of standaloneLeaves) {
      options.push({
        id: leaf.category_id,
        label: leaf.category_name,
      });
    }
    return options;
  }, [allCategories]);

  /** Загружает аналитику продаж из реплицированной базы MarketplaceAnalyticsDB с учетом фильтров */
  const fetchAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      const params = new URLSearchParams();
      if (analyticsSellerId !== "all") params.set("seller_id", analyticsSellerId);
      if (analyticsCategoryId !== "all")
        params.set("category_id", analyticsCategoryId);
      if (dateFrom) params.set("date_from", dateFrom);
      if (dateTo) params.set("date_to", dateTo);

      // Выполняем GET-запрос отчета продаж к API аналитической реплики
      const res = await fetch(`/api/seller/analytics?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setAnalyticsError(
          data.error || "Не удалось получить отчет из MarketplaceAnalyticsDB."
        );
        setAnalyticsRows([]);
        return;
      }
      setAnalyticsRows(Array.isArray(data.rows) ? data.rows : []);
      if (data.summary) setAnalyticsSummary(data.summary);
      if (data.source) setAnalyticsSource(data.source);
    } catch {
      setAnalyticsError("Ошибка соединения с сервером аналитики.");
    } finally {
      setAnalyticsLoading(false);
    }
  }, [analyticsSellerId, analyticsCategoryId, dateFrom, dateTo]);

  // Загружаем основные данные кабинета при подтверждении роли продавца
  useEffect(() => {
    if (activeRole === "seller") {
      fetchSellerData();
    } else {
      setLoading(false);
    }
  }, [activeRole, fetchSellerData]);

  // Автоматически обновляем аналитический отчет при открытии вкладки или изменении фильтров
  useEffect(() => {
    if (activeRole === "seller" && activeTab === "analytics") {
      fetchAnalytics();
    }
  }, [activeRole, activeTab, fetchAnalytics]);

  /** Читает загруженный .json файл характеристик и заполняет редактор пар */
  const handleJsonAttributesUpload = (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: React.Dispatch<React.SetStateAction<AttrPair[]>>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result ?? "");
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          notify("JSON-файл должен содержать объект вида {\"Параметр\": \"Значение\"}.", "error");
          return;
        }
        const pairs = Object.entries(parsed).map(([k, v]) => ({
          key: String(k),
          value: String(v),
        }));
        setter(pairs.length > 0 ? pairs : [{ key: "", value: "" }]);
        notify(`Загружено характеристик из JSON: ${pairs.length}.`, "success");
      } catch {
        notify("Не удалось разобрать JSON-файл характеристик.", "error");
      }
    };
    reader.readAsText(file);
  };

  /** Отправляет заявку онбординга с PDF-документом (POST /api/seller/onboarding) */
  const handleOnboardingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!declCriminal || !declDebt || !declBankruptcy || !declPd) return;
    setSubmittingOnb(true);
    try {
      const fd = new FormData();
      fd.append("tax_status", taxStatus);
      fd.append("inn", inn);
      fd.append("legal_name", legalName);
      fd.append("payout_requisites", requisites);
      fd.append(
        "declarations_json",
        JSON.stringify({
          no_criminal_record: declCriminal,
          no_overdue_debt: declDebt,
          no_bankruptcy: declBankruptcy,
          pd_consent_152fz: declPd,
        })
      );
      if (documentsFile) {
        fd.append("documents", documentsFile);
      }

      // Отправляем multipart-форму заявки на онбординг с PDF-пакетом документов
      const res = await fetch("/api/seller/onboarding", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось подать заявку на онбординг.", "error");
        return;
      }

      notify(
        `Заявка на онбординг #${data.application?.application_id} отправлена модератору.`,
        "success"
      );
      setDocumentsFile(null);
      await fetchSellerData();
    } finally {
      setSubmittingOnb(false);
    }
  };

  /** Создает новую карточку товара с фото, характеристиками и проверкой уникальности SKU */
  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !selectedSellerId || !cellId) return;

    const fd = new FormData();
    fd.append("seller_id", String(selectedSellerId));
    fd.append("category_id", String(categoryId));
    fd.append("cell_id", String(cellId));
    fd.append("sku_code", sku.trim());
    fd.append("title", title.trim());
    fd.append(
      "description",
      description.trim() || "Описание товара предоставлено продавцом."
    );
    fd.append("price", String(Number(price) || 1000));
    fd.append("quantity", String(Number(qty) || 1));
    fd.append("attributes_json", pairsToAttributesJson(attrPairs, sku.trim()));
    if (productPhoto) {
      fd.append("image", productPhoto);
    }

    // Отправляем multipart-форму создания новой карточки товара на сервер
    const res = await fetch("/api/seller/products", {
      method: "POST",
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось создать карточку товара.", "error");
      return;
    }

    notify(
      `Карточка «${title.trim()}» создана и отправлена на модерацию.`,
      "success"
    );
    setTitle("");
    setDescription("");
    setProductPhoto(null);
    setAttrPairs([{ key: "Цвет", value: "" }]);
    setSku(`TM-NEW-${Math.floor(500 + Math.random() * 499)}`);
    await fetchSellerData();
  };

  /** Открывает модальное окно доработки для отклоненной модератором карточки */
  const openEditModal = (product: ProductDTO) => {
    setEditingProduct(product);
    setEditTitle(product.title);
    setEditSku(product.sku_code);
    setEditPrice(String(product.price));
    setEditDescription(product.description);
    setEditAttrPairs(attributesJsonToPairs(product.attributes_json));
    setEditPhoto(null);
  };

  /** Отправляет доработанную карточку повторно на модерацию (PATCH FormData) */
  const handleResubmitProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingEdit(true);
    try {
      const fd = new FormData();
      fd.append("product_id", String(editingProduct.product_id));
      fd.append("title", editTitle.trim());
      fd.append("sku_code", editSku.trim());
      fd.append("price", String(Number(editPrice) || 1));
      fd.append("description", editDescription.trim());
      fd.append(
        "attributes_json",
        pairsToAttributesJson(editAttrPairs, editSku.trim())
      );
      if (editPhoto) {
        fd.append("image", editPhoto);
      }

      // Отправляем обновленные данные карточки товара на повторную модерацию
      const res = await fetch("/api/seller/products", {
        method: "PATCH",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || "Не удалось сохранить доработки.", "error");
        return;
      }

      notify(
        `Карточка «${editTitle.trim()}» обновлена и повторно отправлена на модерацию.`,
        "success"
      );
      setEditingProduct(null);
      await fetchSellerData();
    } finally {
      setSavingEdit(false);
    }
  };

  /** Выполняет гибкую операцию со складским остатком/резервом товара */
  const handleInventoryOp = async (
    productId: number,
    inventoryAction: "add_stock" | "write_off" | "reserve" | "unreserve"
  ) => {
    const amount = Number(invAmounts[productId] ?? "1");
    if (!Number.isInteger(amount) || amount <= 0) {
      notify("Укажите целое положительное количество.", "error");
      return;
    }

    // Отправляем запрос на корректировку складского остатка или резерва товара
    const res = await fetch("/api/seller/products", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product_id: productId,
        inventory_action: inventoryAction,
        amount,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Операция со складом отклонена.", "error");
      return;
    }

    const labels = {
      add_stock: `Добавлено на склад: +${amount} шт.`,
      write_off: `Списано со склада: −${amount} шт.`,
      reserve: `Переведено в резерв: ${amount} шт.`,
      unreserve: `Снято с резерва: ${amount} шт.`,
    };
    notify(labels[inventoryAction], "success");
    await fetchSellerData();
  };

  /**
   * Удаляет карточку товара и связанный остаток через DELETE /api/seller/products/[id].
   * Сервер предварительно проверяет отсутствие активных и исторических заказов по товару.
   */
  const handleDeleteProduct = async (product: ProductDTO) => {
    const confirmed = window.confirm(
      `Удалить карточку товара «${product.title}» (SKU: ${product.sku_code}) и связанный остаток со склада?`
    );
    if (!confirmed) return;

    setDeletingProductId(product.product_id);
    try {
      // Запрос на удаление карточки товара и связанной складской записи
      const res = await fetch(`/api/seller/products/${product.product_id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        notify(
          data.error || "Не удалось удалить карточку товара.",
          "error"
        );
        return;
      }

      notify(
        data.message || `Карточка товара «${product.title}» удалена.`,
        "success"
      );
      await fetchSellerData();
    } catch {
      notify("Ошибка сети при удалении карточки товара.", "error");
    } finally {
      setDeletingProductId(null);
    }
  };

  /** Согласование (с генерацией 7-значного кода ПВЗ) или отклонение заявки на возврат */
  const handleReturnDecision = async (
    returnId: number,
    approve: boolean,
    rejectReason?: string
  ) => {
    // Отправляем решение продавца по заявке на возврат (одобрение или отказ)
    const res = await fetch(`/api/returns/${returnId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        approve
          ? { action: "seller_approve" }
          : { action: "seller_reject", reject_reason: rejectReason }
      ),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || "Не удалось обработать возврат.", "error");
      return;
    }
    notify(
      approve
        ? `Возврат #${returnId} согласован. Покупателю выдан 7-значный код для сдачи товара в ПВЗ (${data.pvz_return_code ?? ""}).`
        : `Возврат #${returnId} отклонен. Покупатель может открыть спор (BR-A6).`,
      approve ? "success" : "warning"
    );
    await fetchSellerData();
  };

  // Заглушка на время проверки авторизационной сессии
  if (authLoading) {
    return <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>;
  }

  // Проверка прав доступа: кабинет открыт только пользователям с ролью «Продавец»
  if (!currentUser || activeRole !== "seller") {
    return (
      <div className={styles.panel}>
        <h1 className={styles.title}>Доступ только для продавца</h1>
        <p className={styles.subtitle} style={{ marginBottom: 14 }}>
          Войдите под учетной записью продавца (<code>seller@market.ru</code>)
          или зарегистрируйте аккаунт продавца.
        </p>
        <Link href="/profile" className={styles.btnPrimary}>
          Перейти ко входу
        </Link>
      </div>
    );
  }

  // Вычисляем производные выборки: одобренные юрлица, счетчики возвратов и заполнение деклараций
  const verifiedSellers = sellerProfiles.filter(
    (s) => s.verification_status === "verified"
  );
  const pendingReturnsCount = returnRequests.filter(
    (r) => r.status === "created"
  ).length;
  const restockedReturns = returnRequests.filter(
    (r) =>
      r.inspection_result === "restocked" &&
      !dismissedRestockIds.includes(r.return_id)
  );
  const allDeclarationsChecked =
    declCriminal && declDebt && declBankruptcy && declPd;

  // Фильтрация заявок на онбординг по выбранному статусу
  const filteredApps = onboardingApps.filter((a) =>
    appFilter === "all" ? true : a.status === appFilter
  );

  // Фильтрация карточек товаров по статусу модерации
  const filteredProducts = products.filter((p) => {
    if (productFilter === "all") return true;
    if (productFilter === "other") {
      return (
        p.moderation_status === "rejected" || p.moderation_status === "blocked"
      );
    }
    return p.moderation_status === productFilter;
  });

  // Фильтрация заявок покупателей на возврат по выбранному статусу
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
      {/* Шапка кабинета продавца со счетчиком верифицированных юрлиц */}
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Кабинет продавца</h1>
          <p className={styles.subtitle}>
            ВИ «Пройти онбординг и верификацию», ВИ «Разместить карточку
            товара», возвраты и аналитика продаж
          </p>
        </div>
        <div className={styles.profilePill}>
          Одобренных юрлиц/ИП: {verifiedSellers.length} (BR-C1)
        </div>
      </div>

      {/* Вкладки кабинета продавца */}
      <div className={styles.tabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "onboarding"}
          onClick={() => setActiveTab("onboarding")}
          className={`${styles.tab} ${
            activeTab === "onboarding" ? styles.tabActive : ""
          }`}
        >
          <ShieldCheck size={16} /> Онбординг и верификация
          <span className={styles.tabBadge}>{onboardingApps.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "products"}
          onClick={() => setActiveTab("products")}
          className={`${styles.tab} ${
            activeTab === "products" ? styles.tabActive : ""
          }`}
        >
          <PackagePlus size={16} /> Карточки товаров
          <span className={styles.tabBadge}>{products.length}</span>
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
          <RotateCcw size={16} /> Согласование возвратов
          {pendingReturnsCount > 0 && (
            <span className={styles.tabBadge}>{pendingReturnsCount}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "analytics"}
          onClick={() => setActiveTab("analytics")}
          className={`${styles.tab} ${
            activeTab === "analytics" ? styles.tabActive : ""
          }`}
        >
          <BarChart3 size={16} /> Аналитика продаж
        </button>
      </div>

      {loading ? (
        <p style={{ color: "var(--text-muted)" }}>Загрузка данных продавца...</p>
      ) : (
        <>
          {/* ВКЛАДКА 1: ОНБОРДИНГ + PDF-ДОКУМЕНТЫ */}
          {activeTab === "onboarding" && (
            <div className={styles.twoCol}>
              {/* Левая панель: форма подачи заявки на онбординг с загрузкой PDF */}
              <section className={styles.panel}>
                <h2 className={styles.panelTitle}>
                  Подать заявку на онбординг (FEAT13)
                </h2>
                <form className={styles.form} onSubmit={handleOnboardingSubmit}>
                  <div className={styles.field}>
                    <label className={styles.label}>
                      Налоговый статус (BR-F5)
                    </label>
                    <select
                      className={styles.select}
                      value={taxStatus}
                      onChange={(e) =>
                        setTaxStatus(e.target.value as TaxStatus)
                      }
                    >
                      {(Object.keys(TAX_STATUS_LABELS) as TaxStatus[]).map(
                        (k) => (
                          <option key={k} value={k}>
                            {TAX_STATUS_LABELS[k]}
                          </option>
                        )
                      )}
                    </select>
                  </div>

                  <div className={styles.gridRow}>
                    <div className={styles.field}>
                      <label className={styles.label}>
                        ИНН (10 или 12 цифр)
                      </label>
                      <input
                        className={styles.input}
                        required
                        value={inn}
                        onChange={(e) => setInn(e.target.value)}
                      />
                    </div>
                    <div className={styles.field}>
                      <label className={styles.label}>Наименование / ФИО</label>
                      <input
                        className={styles.input}
                        required
                        value={legalName}
                        onChange={(e) => setLegalName(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className={styles.field}>
                    <label className={styles.label}>Реквизиты для выплат</label>
                    <input
                      className={styles.input}
                      required
                      value={requisites}
                      onChange={(e) => setRequisites(e.target.value)}
                    />
                  </div>

                  <div className={styles.field}>
                    <label className={styles.label}>
                      Пакет документов продавца (PDF, CON-4)
                    </label>
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      className={styles.input}
                      onChange={(e) =>
                        setDocumentsFile(e.target.files?.[0] ?? null)
                      }
                    />
                  </div>

                  <div className={styles.checkboxList}>
                    <strong>Обязательные декларации и согласия:</strong>
                    <label className={styles.checkboxItem}>
                      <input
                        type="checkbox"
                        checked={declCriminal}
                        onChange={(e) => setDeclCriminal(e.target.checked)}
                      />
                      <span>Подтверждаю отсутствие судимости</span>
                    </label>
                    <label className={styles.checkboxItem}>
                      <input
                        type="checkbox"
                        checked={declDebt}
                        onChange={(e) => setDeclDebt(e.target.checked)}
                      />
                      <span>
                        Подтверждаю отсутствие просроченной задолженности (ФССП)
                      </span>
                    </label>
                    <label className={styles.checkboxItem}>
                      <input
                        type="checkbox"
                        checked={declBankruptcy}
                        onChange={(e) => setDeclBankruptcy(e.target.checked)}
                      />
                      <span>Подтверждаю отсутствие процедуры банкротства</span>
                    </label>
                    <label className={styles.checkboxItem}>
                      <input
                        type="checkbox"
                        checked={declPd}
                        onChange={(e) => setDeclPd(e.target.checked)}
                      />
                      <span>
                        Даю согласие на обработку персональных данных (152-ФЗ)
                      </span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    className={styles.btnPrimary}
                    disabled={!allDeclarationsChecked || submittingOnb}
                  >
                    {submittingOnb
                      ? "Отправка заявки..."
                      : "Создать заявку на онбординг"}
                  </button>
                </form>
              </section>

              {/* Правая панель: реестр поданных заявок на онбординг и результаты госпроверок */}
              <section className={styles.panel}>
                <div className={styles.panelHeader}>
                  <h2 className={styles.panelTitle} style={{ marginBottom: 0 }}>
                    Статус заявок ({filteredApps.length})
                  </h2>
                  <div className={styles.filterPills}>
                    {(
                      [
                        ["all", "Все"],
                        ["in_review", "На проверке"],
                        ["approved", "Одобрены"],
                        ["rejected", "Отклонены"],
                      ] as [AppFilter, string][]
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setAppFilter(key)}
                        className={`${styles.filterPill} ${
                          appFilter === key ? styles.filterPillActive : ""
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredApps.length === 0 ? (
                  <p style={{ color: "var(--text-muted)", fontSize: 13.5 }}>
                    Заявок с выбранным статусом нет.
                  </p>
                ) : (
                  filteredApps.map((app) => {
                    let govCheck: GovCheckResult | null = null;
                    if (app.gov_checks_json) {
                      try {
                        govCheck = JSON.parse(app.gov_checks_json);
                      } catch {
                        govCheck = null;
                      }
                    }

                    return (
                      <div key={app.application_id} className={styles.appCard}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <strong>
                            Заявка #{app.application_id} — {app.legal_name}
                          </strong>
                          <span
                            className={`${styles.badge} ${
                              app.status === "approved"
                                ? styles.badgeApproved
                                : app.status === "rejected"
                                ? styles.badgeRejected
                                : styles.badgeReview
                            }`}
                          >
                            {app.status === "in_review"
                              ? "На проверке"
                              : app.status === "approved"
                              ? "Одобрена"
                              : "Отклонена"}
                          </span>
                        </div>

                        <div
                          style={{
                            fontSize: 13,
                            color: "var(--text-secondary)",
                          }}
                        >
                          ИНН: <code>{app.inn}</code> •{" "}
                          {TAX_STATUS_LABELS[app.tax_status]}
                        </div>

                        {app.documents_url && (
                          <div>
                            <a
                              href={app.documents_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={styles.pdfLink}
                            >
                              <FileText size={14} /> Загруженный PDF-документ
                            </a>
                          </div>
                        )}

                        <div className={styles.govBox}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              fontWeight: 600,
                              marginBottom: 4,
                            }}
                          >
                            <FileCheck2 size={14} /> Статус проверки по госбазам
                            (ФССП / МВД):
                          </div>
                          {govCheck ? (
                            <div>{govCheck.details}</div>
                          ) : (
                            <div>
                              Ожидает запуска проверки менеджером по модерации.
                            </div>
                          )}
                        </div>

                        {app.decision_reason && (
                          <div
                            style={{
                              fontSize: 12.5,
                              color: "var(--text-secondary)",
                            }}
                          >
                            Комментарий модератора: {app.decision_reason}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </section>
            </div>
          )}

          {/* ВКЛАДКА 2: КАРТОЧКИ ТОВАРОВ */}
          {activeTab === "products" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {/* Информационный баннер о пополнении остатков после возврата товаров на склад */}
              {restockedReturns.length > 0 && (
                <div className={styles.restockBanner}>
                  <div className={styles.restockBannerHeader}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontWeight: 700,
                      }}
                    >
                      <CheckCircle2 size={16} /> Пополнение остатков после приемки
                      возвратов на складе:
                    </div>
                    <button
                      type="button"
                      className={styles.restockCloseBtn}
                      onClick={() =>
                        handleDismissRestockBanner(
                          restockedReturns.map((r) => r.return_id)
                        )
                      }
                      aria-label="Скрыть уведомление о пополнении остатков"
                      title="Скрыть уведомление"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  {restockedReturns.map((r) => (
                    <div key={r.return_id} style={{ fontSize: 13, marginTop: 3 }}>
                      • Возврат #{r.return_id} («{r.product_title}»): товар
                      принят на складе и возвращен в ячейку{" "}
                      <code>{r.cell_address}</code>.
                    </div>
                  ))}
                </div>
              )}

              {/* Форма создания новой карточки товара */}
              <section className={styles.panel}>
                <h2 className={styles.panelTitle}>
                  Создать новую карточку товара (ВИ «Разместить карточку товара»)
                </h2>
                {verifiedSellers.length === 0 ? (
                  <p style={{ color: "var(--text-secondary)", fontSize: 14 }}>
                    У вас пока нет одобренных юрлиц/ИП (BR-C1). Подайте заявку
                    на вкладке «Онбординг и верификация» и дождитесь одобрения
                    модератором.
                  </p>
                ) : (
                  <form className={styles.form} onSubmit={handleCreateProduct}>
                    <div className={styles.field}>
                      <label className={styles.label}>
                        Одобренное юрлицо / ИП продавца (BR-C1)
                      </label>
                      <select
                        className={styles.select}
                        value={selectedSellerId}
                        onChange={(e) =>
                          setSelectedSellerId(Number(e.target.value))
                        }
                      >
                        {verifiedSellers.map((s) => (
                          <option key={s.seller_id} value={s.seller_id}>
                            {s.legal_name} (ИНН {s.inn})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className={styles.gridRow}>
                      <div className={styles.field}>
                        <label className={styles.label}>Название товара</label>
                        <input
                          className={styles.input}
                          required
                          placeholder="Например: Игровая мышь AeroClick Pro"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                        />
                      </div>
                      <div className={styles.field}>
                        <label className={styles.label}>
                          Уникальный артикул (sku_code)
                        </label>
                        <input
                          className={styles.input}
                          required
                          value={sku}
                          onChange={(e) => setSku(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className={styles.gridRow}>
                      <div className={styles.field}>
                        <label className={styles.label}>
                          Листовая категория (BR-F2)
                        </label>
                        <select
                          className={styles.select}
                          value={categoryId}
                          onChange={(e) =>
                            setCategoryId(Number(e.target.value))
                          }
                        >
                          {categories.map((c) => (
                            <option key={c.category_id} value={c.category_id}>
                              {c.category_name} (комиссия {c.commission_rate}%)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className={styles.field}>
                        <label className={styles.label}>
                          Выделенная ячейка хранения выбранного юрлица (BR-F3)
                        </label>
                        <select
                          className={styles.select}
                          value={cellId}
                          onChange={(e) => setCellId(Number(e.target.value))}
                          disabled={sellerOwnCells.length === 0}
                        >
                          {sellerOwnCells.length === 0 ? (
                            <option value={0}>
                              Нет выделенных ячеек для данного юрлица
                            </option>
                          ) : (
                            sellerOwnCells.map((cell) => (
                              <option key={cell.cell_id} value={cell.cell_id}>
                                {formatCellAddress(cell)}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    </div>

                    <div className={styles.gridRow}>
                      <div className={styles.field}>
                        <label className={styles.label}>Цена, ₽</label>
                        <input
                          type="number"
                          min={1}
                          className={styles.input}
                          required
                          value={price}
                          onChange={(e) => setPrice(e.target.value)}
                        />
                      </div>
                      <div className={styles.field}>
                        <label className={styles.label}>
                          Начальный остаток, шт.
                        </label>
                        <input
                          type="number"
                          min={1}
                          className={styles.input}
                          required
                          value={qty}
                          onChange={(e) => setQty(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label}>
                        Фотография товара (JPG / PNG / WEBP)
                      </label>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className={styles.input}
                        onChange={(e) =>
                          setProductPhoto(e.target.files?.[0] ?? null)
                        }
                      />
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label}>Описание товара</label>
                      <textarea
                        className={styles.textarea}
                        rows={2}
                        placeholder="Ключевые характеристики и комплектация..."
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                      />
                    </div>

                    {/* Редактор характеристик товара (пары или загрузка .json) */}
                    <div className={styles.attrsEditor}>
                      <div className={styles.attrToolbar}>
                        <strong style={{ fontSize: 13 }}>
                          Характеристики товара (attributes_json)
                        </strong>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <label
                            className={styles.invMiniBtn}
                            style={{
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <Upload size={12} /> Загрузить .json
                            <input
                              type="file"
                              accept=".json,application/json"
                              style={{ display: "none" }}
                              onChange={(e) =>
                                handleJsonAttributesUpload(e, setAttrPairs)
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className={styles.invMiniBtn}
                            onClick={() =>
                              setAttrPairs((prev) => [
                                ...prev,
                                { key: "", value: "" },
                              ])
                            }
                          >
                            <Plus size={12} style={{ verticalAlign: "-2px" }} />{" "}
                            Добавить параметр
                          </button>
                        </div>
                      </div>

                      {attrPairs.map((pair, idx) => (
                        <div key={idx} className={styles.attrRow}>
                          <input
                            className={styles.input}
                            placeholder="Название (напр. Цвет)"
                            value={pair.key}
                            onChange={(e) =>
                              setAttrPairs((prev) =>
                                prev.map((p, i) =>
                                  i === idx ? { ...p, key: e.target.value } : p
                                )
                              )
                            }
                          />
                          <input
                            className={styles.input}
                            placeholder="Значение (напр. Черный)"
                            value={pair.value}
                            onChange={(e) =>
                              setAttrPairs((prev) =>
                                prev.map((p, i) =>
                                  i === idx
                                    ? { ...p, value: e.target.value }
                                    : p
                                )
                              )
                            }
                          />
                          <button
                            type="button"
                            className={styles.invMiniBtn}
                            onClick={() =>
                              setAttrPairs((prev) =>
                                prev.length > 1
                                  ? prev.filter((_, i) => i !== idx)
                                  : [{ key: "", value: "" }]
                              )
                            }
                            aria-label="Удалить характеристику"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div>
                      <button
                        type="submit"
                        className={styles.btnPrimary}
                        disabled={sellerOwnCells.length === 0}
                      >
                        Отправить карточку на модерацию
                      </button>
                    </div>
                  </form>
                )}
              </section>

              {/* Таблица управления карточками, остатками, резервом и доработкой */}
              <section className={styles.panel}>
                <div className={styles.panelHeader}>
                  <h2 className={styles.panelTitle} style={{ marginBottom: 0 }}>
                    Управление карточками, остатками и резервом (
                    {filteredProducts.length})
                  </h2>
                  <div className={styles.filterPills}>
                    {(
                      [
                        ["all", "Все"],
                        ["published", "Опубликован"],
                        ["pending_moderation", "На модерации"],
                        ["other", "Отклонен / Блок"],
                      ] as [ProductFilter, string][]
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setProductFilter(key)}
                        className={`${styles.filterPill} ${
                          productFilter === key ? styles.filterPillActive : ""
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Товар / SKU</th>
                        <th>Юрлицо / Ячейка</th>
                        <th>Цена</th>
                        <th>Остаток / Резерв</th>
                        <th>Обновлено</th>
                        <th>Статус</th>
                        <th>Управление складом и доработка</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredProducts.map((p) => (
                        <tr key={p.product_id}>
                          <td>
                            <div className={styles.prodCell}>
                              {p.image_url ? (
                                <img
                                  src={p.image_url}
                                  alt={p.title}
                                  className={styles.prodThumb}
                                  style={{
                                    objectFit: "contain",
                                    background: "#fff",
                                  }}
                                />
                              ) : (
                                <span className={styles.prodThumbPlaceholder}>
                                  <Package size={18} color="#94a3b8" />
                                </span>
                              )}
                              <div>
                                <strong>{p.title}</strong>
                                <div
                                  style={{
                                    fontSize: 12,
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  <code>{p.sku_code}</code>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div>{p.seller_legal_name}</div>
                            <code style={{ fontSize: 12 }}>
                              {p.cell_address ?? "—"}
                            </code>
                          </td>
                          <td>{formatRub(p.price)}</td>
                          <td>
                            <div>
                              Всего: <strong>{p.quantity} шт.</strong>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                color: "var(--text-muted)",
                              }}
                            >
                              Резерв: {p.reserved_quantity} • Доступно:{" "}
                              {p.available_quantity}
                            </div>
                          </td>
                          <td
                            style={{
                              fontSize: 12.5,
                              color: "var(--text-muted)",
                            }}
                          >
                            {formatDateTime(p.updated_at)}
                          </td>
                          <td>
                            <span
                              className={`${styles.badge} ${
                                p.moderation_status === "published"
                                  ? styles.badgeApproved
                                  : p.moderation_status === "pending_moderation"
                                  ? styles.badgeReview
                                  : styles.badgeRejected
                              }`}
                            >
                              {MODERATION_STATUS_LABELS[p.moderation_status]}
                            </span>
                            {p.moderation_comment &&
                              p.moderation_status === "rejected" && (
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: "var(--danger)",
                                    marginTop: 4,
                                    maxWidth: 180,
                                  }}
                                >
                                  {p.moderation_comment}
                                </div>
                              )}
                          </td>
                          <td>
                            <div className={styles.invControlBox}>
                              {/* Гибкое управление остатками и резервом */}
                              <div className={styles.invAmountRow}>
                                <input
                                  type="number"
                                  min={1}
                                  className={styles.invInput}
                                  value={invAmounts[p.product_id] ?? "1"}
                                  onChange={(e) =>
                                    setInvAmounts((prev) => ({
                                      ...prev,
                                      [p.product_id]: e.target.value,
                                    }))
                                  }
                                  aria-label="Количество для складской операции"
                                />
                                <span
                                  style={{
                                    fontSize: 12,
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  шт.
                                </span>
                              </div>
                              <div className={styles.invBtns}>
                                <button
                                  type="button"
                                  className={styles.invMiniBtn}
                                  onClick={() =>
                                    handleInventoryOp(p.product_id, "add_stock")
                                  }
                                >
                                  Добавить на склад
                                </button>
                                <button
                                  type="button"
                                  className={`${styles.invMiniBtn} ${styles.invMiniDanger}`}
                                  onClick={() =>
                                    handleInventoryOp(p.product_id, "write_off")
                                  }
                                >
                                  Списать
                                </button>
                                <button
                                  type="button"
                                  className={styles.invMiniBtn}
                                  onClick={() =>
                                    handleInventoryOp(p.product_id, "reserve")
                                  }
                                >
                                  В резерв
                                </button>
                                <button
                                  type="button"
                                  className={styles.invMiniBtn}
                                  onClick={() =>
                                    handleInventoryOp(p.product_id, "unreserve")
                                  }
                                >
                                  Снять резерв
                                </button>
                              </div>

                              {/* Кнопка доработки для отклоненных модератором карточек */}
                              {p.moderation_status === "rejected" && (
                                <button
                                  type="button"
                                  className={styles.btnOutline}
                                  style={{
                                    marginTop: 4,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 5,
                                    justifyContent: "center",
                                  }}
                                  onClick={() => openEditModal(p)}
                                >
                                  <Edit3 size={13} /> Доработать и отправить
                                  повторно
                                </button>
                              )}

                              {/* Кнопка удаления карточки товара (с проверкой активных заказов на сервере) */}
                              <button
                                type="button"
                                className={`${styles.invMiniBtn} ${styles.invMiniDanger}`}
                                style={{
                                  marginTop: 4,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 5,
                                  justifyContent: "center",
                                }}
                                disabled={deletingProductId === p.product_id}
                                onClick={() => handleDeleteProduct(p)}
                              >
                                <Trash2 size={12} />{" "}
                                {deletingProductId === p.product_id
                                  ? "Удаление..."
                                  : "Удалить"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* ВКЛАДКА 3: СОГЛАСОВАНИЕ ВОЗВРАТОВ */}
          {activeTab === "returns" && (
            <section className={styles.panel}>
              <div className={styles.panelHeader}>
                <h2 className={styles.panelTitle} style={{ marginBottom: 0 }}>
                  Заявки покупателей на возврат ({filteredReturns.length})
                </h2>
                <div className={styles.filterPills}>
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

              {/* Список карточек заявок на возврат с действиями согласования/отказа */}
              {filteredReturns.length === 0 ? (
                <p style={{ color: "var(--text-muted)" }}>
                  Нет заявок на возврат в выбранном статусе.
                </p>
              ) : (
                filteredReturns.map((req) => {
                  const reasonVal = rejectReasons[req.return_id] ?? "";

                  return (
                    <div key={req.return_id} className={styles.appCard}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <strong>
                          Возврат #{req.return_id} • {req.product_title}
                        </strong>
                        <span
                          className={`${styles.badge} ${
                            req.status === "completed"
                              ? styles.badgeApproved
                              : req.status === "rejected" ||
                                req.status === "closed_rejected"
                              ? styles.badgeRejected
                              : styles.badgeReview
                          }`}
                        >
                          {RETURN_STATUS_LABELS[req.status]}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          color: "var(--text-secondary)",
                        }}
                      >
                        Заказ: <code>{req.order_number}</code> • Причина:{" "}
                        <strong>{req.reason}</strong> • Сумма:{" "}
                        <strong>{formatRub(req.refund_amount)}</strong>
                        {req.pvz_return_code && (
                          <>
                            {" "}
                            • 7-значный код возврата ПВЗ:{" "}
                            <code>{req.pvz_return_code}</code>
                          </>
                        )}
                      </div>
                      {req.buyer_comment && (
                        <div style={{ fontSize: 13 }}>
                          Комментарий покупателя: «{req.buyer_comment}»
                        </div>
                      )}
                      {req.photo_url && (
                        <div>
                          <img
                            src={req.photo_url}
                            alt="Фото дефекта от покупателя"
                            className={styles.photoThumb}
                            style={{ cursor: "zoom-in" }}
                            title="Нажмите для увеличения и скачивания"
                            onClick={() => setPreviewPhoto(req.photo_url)}
                          />
                        </div>
                      )}
                      {req.seller_reject_reason && (
                        <div style={{ fontSize: 13, color: "var(--danger)" }}>
                          Причина отклонения продавцом:{" "}
                          {req.seller_reject_reason}
                        </div>
                      )}
                      {req.inspection_result === "restocked" && (
                        <div
                          style={{
                            fontSize: 13,
                            color: "var(--success)",
                            fontWeight: 600,
                          }}
                        >
                          Товар принят на складе и возвращен на остаток продавца.
                        </div>
                      )}

                      {req.status === "created" && (
                        <div className={styles.rejectPanel}>
                          <div
                            style={{
                              display: "flex",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <button
                              type="button"
                              className={styles.btnSuccess}
                              onClick={() =>
                                handleReturnDecision(req.return_id, true)
                              }
                            >
                              Согласовать возврат (сформировать код для ПВЗ)
                            </button>
                          </div>
                          <div className={styles.field}>
                            <label className={styles.label}>
                              Причина отклонения (обязательно при отказе)
                            </label>
                            <div
                              style={{
                                display: "flex",
                                gap: 8,
                                flexWrap: "wrap",
                              }}
                            >
                              <input
                                className={styles.input}
                                style={{ flex: 1, minWidth: 220 }}
                                placeholder="Укажите обоснованную причину отклонения заявки..."
                                value={reasonVal}
                                onChange={(e) =>
                                  setRejectReasons((prev) => ({
                                    ...prev,
                                    [req.return_id]: e.target.value,
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className={styles.btnDanger}
                                disabled={!reasonVal.trim()}
                                onClick={() =>
                                  handleReturnDecision(
                                    req.return_id,
                                    false,
                                    reasonVal
                                  )
                                }
                              >
                                Отклонить заявку (BR-A6)
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          )}

          {/* ВКЛАДКА 4: АНАЛИТИКА ПРОДАЖ ИЗ РЕПЛИКИ MarketplaceAnalyticsDB */}
          {activeTab === "analytics" && (
            <section className={styles.panel}>
              <div className={styles.panelHeader}>
                <div>
                  <h2 className={styles.panelTitle} style={{ marginBottom: 2 }}>
                    Аналитика продаж и комиссий (из реплики
                    MarketplaceAnalyticsDB)
                  </h2>
                  <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                    Источник: <code>{analyticsSource}</code> • Расчет комиссий и
                    выплат (BR-Cal2, BR-Cal3)
                  </div>
                </div>
              </div>

              {/* Фильтры отчета: при изменении любого фильтра отчет обновляется автоматически */}
              <div className={styles.analyticsFilters}>
                <div className={styles.field} style={{ minWidth: 220 }}>
                  <label className={styles.label}>Юрлицо / ИП</label>
                  <select
                    className={styles.select}
                    value={analyticsSellerId}
                    onChange={(e) => setAnalyticsSellerId(e.target.value)}
                  >
                    <option value="all">Все мои юрлица</option>
                    {verifiedSellers.map((s) => (
                      <option key={s.seller_id} value={String(s.seller_id)}>
                        {s.legal_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={styles.field} style={{ minWidth: 230 }}>
                  <label className={styles.label}>Категория</label>
                  <select
                    className={styles.select}
                    value={analyticsCategoryId}
                    onChange={(e) => setAnalyticsCategoryId(e.target.value)}
                  >
                    <option value="all">Все категории</option>
                    {analyticsCategoryOptions.map((opt) => (
                      <option key={opt.id} value={String(opt.id)}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>Период с</label>
                  <input
                    type="date"
                    className={styles.input}
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>по</label>
                  <input
                    type="date"
                    className={styles.input}
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className={styles.btnPrimary}
                  onClick={fetchAnalytics}
                  disabled={analyticsLoading}
                >
                  {analyticsLoading ? "Формирование..." : "Сформировать отчет"}
                </button>
              </div>

              {analyticsError && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    background: "var(--danger-light)",
                    border: "1px solid var(--danger-border)",
                    color: "var(--danger)",
                    fontSize: 13.5,
                    marginBottom: 16,
                  }}
                >
                  {analyticsError}
                </div>
              )}

              {/* Сводные KPI-карточки */}
              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Выручка (GMV)</div>
                  <div className={styles.kpiValue}>
                    {formatRub(analyticsSummary.gross_revenue)}
                  </div>
                  <div className={styles.kpiSub}>
                    По выданным заказам за период
                  </div>
                </div>
                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Комиссия площадки</div>
                  <div className={styles.kpiValue}>
                    {formatRub(analyticsSummary.marketplace_commission)}
                  </div>
                  <div className={styles.kpiSub}>Расчет по BR-Cal2</div>
                </div>
                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Чистая выплата продавцу</div>
                  <div
                    className={styles.kpiValue}
                    style={{ color: "var(--success)" }}
                  >
                    {formatRub(analyticsSummary.net_seller_payout)}
                  </div>
                  <div className={styles.kpiSub}>Расчет по BR-Cal3</div>
                </div>
                <div className={styles.kpiCard}>
                  <div className={styles.kpiLabel}>Продано единиц</div>
                  <div className={styles.kpiValue}>
                    {analyticsSummary.units_sold} шт.
                  </div>
                  <div className={styles.kpiSub}>
                    Заказов: {analyticsSummary.orders_count}
                  </div>
                </div>
              </div>

              {/* Таблица детализации продаж с колонками «Дата продажи» и «Комиссия категории (%)» */}
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ whiteSpace: "nowrap" }}>SKU</th>
                      <th>Товар</th>
                      <th>Категория</th>
                      <th>Дата продажи</th>
                      <th>Комиссия категории (%)</th>
                      <th>Продано</th>
                      <th>Выручка</th>
                      <th>Комиссия (₽)</th>
                      <th>К выплате</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analyticsLoading ? (
                      <tr>
                        <td colSpan={9} style={{ color: "var(--text-muted)" }}>
                          Выполняется запрос к MarketplaceAnalyticsDB...
                        </td>
                      </tr>
                    ) : analyticsRows.length === 0 ? (
                      <tr>
                        <td colSpan={9} style={{ color: "var(--text-muted)" }}>
                          За выбранный период выданных заказов по данному юрлицу
                          не найдено.
                        </td>
                      </tr>
                    ) : (
                      analyticsRows.map((row) => (
                        <tr key={row.product_id}>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <code style={{ whiteSpace: "nowrap" }}>
                              {row.sku_code}
                            </code>
                          </td>
                          <td>
                            <strong>{row.product_title}</strong>
                          </td>
                          <td>{row.category_name}</td>
                          <td style={{ fontSize: 12.5 }}>
                            {formatDateTime(row.last_sale_date)}
                          </td>
                          <td>
                            <strong>{row.commission_rate.toFixed(1)}%</strong>
                          </td>
                          <td>{row.units_sold} шт.</td>
                          <td>{formatRub(row.gross_revenue)}</td>
                          <td>{formatRub(row.marketplace_commission)}</td>
                          <td>
                            <strong style={{ color: "var(--success)" }}>
                              {formatRub(row.net_seller_payout)}
                            </strong>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* Модальное окно доработки отклоненной карточки товара */}
      {editingProduct && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Доработка отклоненной карточки"
          onClick={() => setEditingProduct(null)}
        >
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3 style={{ fontSize: 17, fontWeight: 700 }}>
                Доработка карточки #{editingProduct.product_id}
              </h3>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                style={{ background: "transparent", border: "none" }}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </div>

            {editingProduct.moderation_comment && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 6,
                  background: "var(--danger-light)",
                  border: "1px solid var(--danger-border)",
                  color: "var(--danger)",
                  fontSize: 13,
                  marginBottom: 14,
                }}
              >
                <strong>Замечание модератора:</strong>{" "}
                {editingProduct.moderation_comment}
              </div>
            )}

            <form className={styles.form} onSubmit={handleResubmitProduct}>
              <div className={styles.field}>
                <label className={styles.label}>Название товара</label>
                <input
                  className={styles.input}
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </div>

              <div className={styles.gridRow}>
                <div className={styles.field}>
                  <label className={styles.label}>Артикул (SKU)</label>
                  <input
                    className={styles.input}
                    required
                    value={editSku}
                    onChange={(e) => setEditSku(e.target.value)}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>Цена, ₽</label>
                  <input
                    type="number"
                    min={1}
                    className={styles.input}
                    required
                    value={editPrice}
                    onChange={(e) => setEditPrice(e.target.value)}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label className={styles.label}>Описание</label>
                <textarea
                  className={styles.textarea}
                  rows={3}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </div>

              <div className={styles.field}>
                <label className={styles.label}>
                  Новое фото товара (оставьте пустым, чтобы сохранить текущее)
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className={styles.input}
                  onChange={(e) => setEditPhoto(e.target.files?.[0] ?? null)}
                />
              </div>

              <div className={styles.attrsEditor}>
                <div className={styles.attrToolbar}>
                  <strong style={{ fontSize: 13 }}>Характеристики</strong>
                  <button
                    type="button"
                    className={styles.invMiniBtn}
                    onClick={() =>
                      setEditAttrPairs((prev) => [
                        ...prev,
                        { key: "", value: "" },
                      ])
                    }
                  >
                    <Plus size={12} /> Добавить
                  </button>
                </div>
                {editAttrPairs.map((pair, idx) => (
                  <div key={idx} className={styles.attrRow}>
                    <input
                      className={styles.input}
                      placeholder="Параметр"
                      value={pair.key}
                      onChange={(e) =>
                        setEditAttrPairs((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, key: e.target.value } : p
                          )
                        )
                      }
                    />
                    <input
                      className={styles.input}
                      placeholder="Значение"
                      value={pair.value}
                      onChange={(e) =>
                        setEditAttrPairs((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, value: e.target.value } : p
                          )
                        )
                      }
                    />
                    <button
                      type="button"
                      className={styles.invMiniBtn}
                      onClick={() =>
                        setEditAttrPairs((prev) =>
                          prev.length > 1
                            ? prev.filter((_, i) => i !== idx)
                            : [{ key: "", value: "" }]
                        )
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <button
                  type="submit"
                  className={styles.btnPrimary}
                  disabled={savingEdit}
                >
                  {savingEdit
                    ? "Отправка..."
                    : "Сохранить и отправить на модерацию"}
                </button>
                <button
                  type="button"
                  className={styles.btnDanger}
                  onClick={() => setEditingProduct(null)}
                >
                  Отмена
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Модальное окно полноразмерного просмотра фото дефекта от покупателя */}
      <PhotoModal
        src={previewPhoto}
        title="Фотография дефекта от покупателя"
        onClose={() => setPreviewPhoto(null)}
      />
    </div>
  );
}
