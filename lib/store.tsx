"use client";

/**
 * Клиентский провайдер состояния приложения (сессия, постоянная корзина из БД, уведомления).
 *
 * Синхронизируется с MS SQL Server через API-роуты:
 * - /api/auth/* — управление JWT-сессией (httpOnly cookie);
 * - /api/cart   — постоянная корзина покупателя (таблица cart_items) с контролем остатков;
 * - /api/profile — обновление ФИО и уникального телефона.
 */

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { CartItem, CartItemDTO, RoleCode } from "./mock-data";
import type { UserDTO } from "./current-user";

/** Структура всплывающего уведомления (Toast) в интерфейсе */
export interface NotificationToast {
  id: number;
  message: string;
  type: "info" | "success" | "warning" | "error";
}

/** Контракт глобального React-контекста состояния маркетплейса */
interface MarketplaceContextValue {
  // Аутентификация и профиль
  currentUser: UserDTO | null;
  activeRole: RoleCode | null;
  authLoading: boolean;
  refreshUser: () => Promise<UserDTO | null>;
  login: (
    email: string,
    password: string
  ) => Promise<{ ok: boolean; user?: UserDTO; error?: string }>;
  register: (data: {
    full_name: string;
    email: string;
    phone: string;
    password: string;
    role_code: "buyer" | "seller";
  }) => Promise<{ ok: boolean; user?: UserDTO; error?: string }>;
  logout: () => Promise<void>;
  updateProfile: (
    fullName: string,
    phone: string
  ) => Promise<{ ok: boolean; error?: string }>;

  // Постоянная корзина покупателя (хранится в таблице cart_items БД)
  cart: CartItem[];
  cartItems: CartItemDTO[];
  cartLoading: boolean;
  refreshCart: () => Promise<void>;
  addToCart: (productId: number, productTitle?: string) => Promise<boolean>;
  updateCartQty: (productId: number, delta: number) => Promise<void>;
  removeFromCart: (productId: number) => Promise<void>;
  clearCart: () => Promise<void>;

  // Всплывающие уведомления (Toast)
  toasts: NotificationToast[];
  notify: (message: string, type?: NotificationToast["type"]) => void;
  dismissToast: (id: number) => void;
}

/** Экземпляр React-контекста для распространения сессии, корзины и уведомлений */
const MarketplaceContext = createContext<MarketplaceContextValue | null>(null);

/** Корневой провайдер глобального состояния АИС маркетплейса */
export function MarketplaceProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  // Состояние текущего авторизованного пользователя (null для гостя)
  const [currentUser, setCurrentUser] = useState<UserDTO | null>(null);
  // Флаг первичной проверки серверной JWT-сессии при загрузке приложения
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  // Список позиций постоянной корзины покупателя из БД
  const [cartItems, setCartItems] = useState<CartItemDTO[]>([]);
  // Индикатор асинхронной загрузки корзины с сервера
  const [cartLoading, setCartLoading] = useState<boolean>(false);
  // Очередь активных всплывающих уведомлений (Toast)
  const [toasts, setToasts] = useState<NotificationToast[]>([]);

  /** Отображает всплывающее уведомление и автоматически удаляет его через 4.5 с */
  const notify = useCallback(
    (message: string, type: NotificationToast["type"] = "info") => {
      // Генерируем уникальный идентификатор и оставляем не более 4 последних уведомлений
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
      // Планируем автоматическое скрытие уведомления по таймеру
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  /** Закрывает уведомление вручную по клику на крестик */
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  /** Загружает актуальную корзину покупателя из таблицы cart_items (GET /api/cart) */
  const refreshCart = useCallback(async () => {
    setCartLoading(true);
    try {
      // HTTP-запрос к серверному API за актуальным составом корзины без кэширования
      const res = await fetch("/api/cart", { cache: "no-store" });
      if (!res.ok) {
        setCartItems([]);
        return;
      }
      const data = await res.json();
      setCartItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setCartItems([]);
    } finally {
      setCartLoading(false);
    }
  }, []);

  /** Восстанавливает текущую серверную сессию из httpOnly cookie (GET /api/auth/me) */
  const refreshUser = useCallback(async (): Promise<UserDTO | null> => {
    try {
      // HTTP-запрос к API для верификации cookie и получения данных текущего пользователя
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) {
        setCurrentUser(null);
        return null;
      }
      const data = await res.json();
      const user = (data.user ?? null) as UserDTO | null;
      setCurrentUser(user);
      return user;
    } catch {
      setCurrentUser(null);
      return null;
    } finally {
      setAuthLoading(false);
    }
  }, []);

  // Эффект первичной инициализации: при старте приложения восстанавливаем сессию
  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  // Эффект синхронизации корзины: для Покупателя подгружаем корзину из БД, для остальных очищаем
  useEffect(() => {
    if (currentUser?.role_code === "buyer") {
      refreshCart();
    } else {
      setCartItems([]);
    }
  }, [currentUser, refreshCart]);

  /** Авторизация пользователя по email и паролю (POST /api/auth/login) */
  const login = useCallback(
    async (email: string, password: string) => {
      try {
        // Отправляем учетные данные на сервер для проверки пароля и установки JWT-cookie
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, error: data.error || "Ошибка входа в систему." };
        }
        const user = data.user as UserDTO;
        setCurrentUser(user);
        notify(`Добро пожаловать, ${user.full_name}!`, "success");
        return { ok: true, user };
      } catch {
        return { ok: false, error: "Ошибка соединения с сервером." };
      }
    },
    [notify]
  );

  /** Регистрация нового покупателя или продавца (POST /api/auth/register) */
  const register = useCallback(
    async (payload: {
      full_name: string;
      email: string;
      phone: string;
      password: string;
      role_code: "buyer" | "seller";
    }) => {
      try {
        // Отправляем регистрационные данные на сервер для создания учетной записи и сессии
        const res = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, error: data.error || "Ошибка регистрации." };
        }
        const user = data.user as UserDTO;
        setCurrentUser(user);
        notify(
          `Учетная запись создана. Выполнен вход (${user.role_name}).`,
          "success"
        );
        return { ok: true, user };
      } catch {
        return { ok: false, error: "Ошибка соединения с сервером." };
      }
    },
    [notify]
  );

  /** Завершение сессии и очистка клиентского состояния (POST /api/auth/logout) */
  const logout = useCallback(async () => {
    try {
      // Отправляем запрос на удаление httpOnly cookie сессии на сервере
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      // Сбрасываем локальное состояние пользователя и корзины независимо от ответа сети
      setCurrentUser(null);
      setCartItems([]);
      notify("Вы вышли из аккаунта. Доступен гостевой режим.", "info");
    }
  }, [notify]);

  /** Обновление ФИО и уникального телефона пользователя в БД (PATCH /api/profile) */
  const updateProfile = useCallback(
    async (fullName: string, phone: string) => {
      try {
        // Отправляем измененные контактные данные профиля на сервер
        const res = await fetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ full_name: fullName, phone }),
        });
        const data = await res.json();
        if (!res.ok) {
          notify(data.error || "Не удалось обновить профиль.", "error");
          return { ok: false, error: data.error };
        }
        setCurrentUser(data.user as UserDTO);
        notify("Личные данные профиля сохранены в БД.", "success");
        return { ok: true };
      } catch {
        notify("Ошибка соединения с сервером.", "error");
        return { ok: false, error: "Ошибка соединения с сервером." };
      }
    },
    [notify]
  );

  // -------------------- ОПЕРАЦИИ С ПОСТОЯННОЙ КОРЗИНОЙ В БД --------------------

  /** Добавляет товар в таблицу cart_items (возвращает false для неавторизованного гостя) */
  const addToCart = useCallback(
    async (productId: number, productTitle?: string): Promise<boolean> => {
      // Запрещаем добавление в корзину неавторизованным пользователям и нецелевым ролям
      if (!currentUser || currentUser.role_code !== "buyer") {
        return false;
      }
      try {
        // Запрос на добавление/инкремент товарной позиции в постоянной корзине БД
        const res = await fetch("/api/cart", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ product_id: productId }),
        });
        const data = await res.json();
        if (!res.ok) {
          notify(data.error || "Не удалось добавить товар в корзину.", "error");
          return false;
        }
        setCartItems(Array.isArray(data.items) ? data.items : []);
        notify(
          productTitle
            ? `«${productTitle}» добавлен в корзину`
            : "Товар добавлен в корзину",
          "success"
        );
        return true;
      } catch {
        notify("Ошибка соединения с сервером.", "error");
        return false;
      }
    },
    [currentUser, notify]
  );

  /** Изменяет количество позиции в корзине через PATCH /api/cart */
  const updateCartQty = useCallback(
    async (productId: number, delta: number) => {
      try {
        // Отправляем приращение количества (delta) для пересчета и проверки остатка на сервере
        const res = await fetch("/api/cart", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ product_id: productId, delta }),
        });
        const data = await res.json();
        if (!res.ok) {
          notify(data.error || "Не удалось изменить количество.", "error");
          return;
        }
        setCartItems(Array.isArray(data.items) ? data.items : []);
      } catch {
        notify("Ошибка соединения с сервером.", "error");
      }
    },
    [notify]
  );

  /** Удаляет позицию из корзины в БД (DELETE /api/cart?product_id=...) */
  const removeFromCart = useCallback(
    async (productId: number) => {
      try {
        // Запрос на удаление конкретной позиции товара из корзины покупателя
        const res = await fetch(`/api/cart?product_id=${productId}`, {
          method: "DELETE",
        });
        const data = await res.json();
        if (res.ok) {
          setCartItems(Array.isArray(data.items) ? data.items : []);
        }
      } catch {
        notify("Ошибка удаления позиции из корзины.", "error");
      }
    },
    [notify]
  );

  /** Полностью очищает корзину пользователя в БД (DELETE /api/cart) */
  const clearCart = useCallback(async () => {
    try {
      // Запрос на полную очистку всех строк корзины текущего покупателя
      await fetch("/api/cart", { method: "DELETE" });
    } finally {
      setCartItems([]);
    }
  }, []);

  // Мемоизированный упрощенный список позиций корзины для быстрого отображения в степперах каталога
  const cart = useMemo<CartItem[]>(
    () =>
      cartItems.map((i) => ({
        product_id: i.product_id,
        quantity: i.quantity,
      })),
    [cartItems]
  );

  // Текущий код роли пользователя (null в гостевом режиме)
  const activeRole = (currentUser?.role_code ?? null) as RoleCode | null;

  // Оборачиваем дерево дочерних компонентов в провайдер глобального состояния
  return (
    <MarketplaceContext.Provider
      value={{
        currentUser,
        activeRole,
        authLoading,
        refreshUser,
        login,
        register,
        logout,
        updateProfile,
        cart,
        cartItems,
        cartLoading,
        refreshCart,
        addToCart,
        updateCartQty,
        removeFromCart,
        clearCart,
        toasts,
        notify,
        dismissToast,
      }}
    >
      {children}
    </MarketplaceContext.Provider>
  );
}

/** Хук доступа к сессии, постоянной корзине и уведомлениям приложения */
export function useMarketplace() {
  const ctx = useContext(MarketplaceContext);
  if (!ctx) {
    throw new Error("useMarketplace must be used inside MarketplaceProvider");
  }
  return ctx;
}
