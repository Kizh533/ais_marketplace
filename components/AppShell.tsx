"use client";

/**
 * Общая оболочка приложения (AppShell).
 *
 * Реализует:
 * - строгую ролевую навигацию в шапке;
 * - ролевой редирект по клику на логотип (сотрудники и продавцы не попадают на витрину /);
 * - защиту маршрутов витрины (/ и /catalog) от доступа нецелевых ролей;
 * - кликабельный бейдж профиля справа и всплывающие уведомления (Toast).
 */

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ShoppingBag,
  ShoppingCart,
  UserCheck,
  Store,
  Truck,
  PackageCheck,
  ShieldCheck,
  LayoutGrid,
  X,
  User as UserIcon,
  LogIn,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { RoleCode } from "@/lib/mock-data";
import styles from "./AppShell.module.css";

/** Целевой стартовый маршрут при клике на логотип для каждой роли */
const ROLE_LOGO_TARGET: Record<RoleCode | "guest", string> = {
  guest: "/",
  buyer: "/",
  seller: "/seller",
  logistics_operator: "/logistics",
  pvz_worker: "/pvz",
  moderator: "/moderation",
};

/** Описание пункта верхнего навигационного меню с ограничениями по ролям */
interface NavItem {
  href: string;
  label: string;
  roles: (RoleCode | "guest")[];
  icon: React.ReactNode;
  showCartBadge?: boolean;
}

/** Пункты меню с жесткой привязкой к ролям доступа */
const NAV_ITEMS: NavItem[] = [
  {
    href: "/catalog",
    label: "Каталог",
    roles: ["guest", "buyer"],
    icon: <LayoutGrid size={16} />,
  },
  {
    href: "/cart",
    label: "Корзина",
    roles: ["buyer"],
    icon: <ShoppingCart size={16} />,
    showCartBadge: true,
  },
  {
    href: "/cabinet",
    label: "Кабинет",
    roles: ["buyer"],
    icon: <UserCheck size={16} />,
  },
  {
    href: "/seller",
    label: "Кабинет продавца",
    roles: ["seller"],
    icon: <Store size={16} />,
  },
  {
    href: "/logistics",
    label: "Логистика и склад",
    roles: ["logistics_operator"],
    icon: <Truck size={16} />,
  },
  {
    href: "/pvz",
    label: "АРМ ПВЗ",
    roles: ["pvz_worker"],
    icon: <PackageCheck size={16} />,
  },
  {
    href: "/moderation",
    label: "Модерация",
    roles: ["moderator"],
    icon: <ShieldCheck size={16} />,
  },
];

/** Корневой компонент макета приложения с ролевой навигацией, футером и областью уведомлений */
export default function AppShell({ children }: { children: React.ReactNode }) {
  // Хуки маршрутизации Next.js для подсветки активного пункта меню и программного редиректа
  const pathname = usePathname();
  const router = useRouter();
  // Получаем текущую сессию, роль, корзину и список уведомлений из глобального контекста
  const { activeRole, authLoading, currentUser, cart, toasts, dismissToast } =
    useMarketplace();

  // Определяем ключ активной роли (или "guest") и целевую страницу для логотипа
  const currentRoleKey: RoleCode | "guest" = activeRole ?? "guest";
  const logoHref = ROLE_LOGO_TARGET[currentRoleKey];

  // Эффект защиты маршрутов витрины (/ и /catalog): доступны только гостям и покупателям;
  // продавцы и сотрудники автоматически перенаправляются в свой рабочий раздел
  useEffect(() => {
    if (authLoading) return;
    if (activeRole && activeRole !== "buyer") {
      const isStorefront =
        pathname === "/" ||
        pathname === "/catalog" ||
        pathname?.startsWith("/catalog/");
      if (isStorefront) {
        router.replace(ROLE_LOGO_TARGET[activeRole]);
      }
    }
  }, [activeRole, authLoading, pathname, router]);

  // Подсчитываем общее количество единиц товаров в корзине и фильтруем доступные пункты меню
  const cartCount = cart.reduce((sum, i) => sum + i.quantity, 0);
  const visibleNavItems = NAV_ITEMS.filter((item) =>
    item.roles.includes(currentRoleKey)
  );

  return (
    <div className={styles.shell}>
      {/* Основная липкая шапка с логотипом, ролевой навигацией и профилем */}
      <header className={styles.header}>
        <div className={styles.headerInner}>
          {/* Левая группа: логотип платформы и список навигационных ссылок */}
          <div className={styles.leftGroup}>
            {/* Клик по логотипу ведет на витрину только для гостя/покупателя, иначе — в рабочий экран роли */}
            <Link href={logoHref} className={styles.brand}>
              <span className={styles.brandIcon}>
                <ShoppingBag size={19} />
              </span>
              <span>
                АИС Маркетплейс
                <span className={styles.brandSub}>Единая торговая платформа</span>
              </span>
            </Link>

            {/* Ролевое навигационное меню с индикатором активного маршрута и бейджем корзины */}
            <nav className={styles.nav} aria-label="Основная навигация">
              {visibleNavItems.map((item) => {
                const isActive =
                  pathname === item.href ||
                  (item.href === "/catalog" &&
                    pathname?.startsWith("/catalog/"));

                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`${styles.navLink} ${
                      isActive ? styles.navLinkActive : ""
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                    {item.showCartBadge && cartCount > 0 && (
                      <span className={styles.badge}>{cartCount}</span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Правая верхняя часть шапки: кликабельный профиль или кнопка входа */}
          {currentUser ? (
            <Link
              href="/profile"
              className={`${styles.userChip} ${
                pathname === "/profile" ? styles.userChipActive : ""
              }`}
              title={`Профиль: ${currentUser.full_name} (${currentUser.role_name})`}
            >
              <UserIcon size={15} />
              <span className={styles.userName}>{currentUser.full_name}</span>
              <span className={styles.roleTag}>{currentUser.role_name}</span>
            </Link>
          ) : (
            <Link href="/profile" className={styles.loginChip}>
              <LogIn size={15} />
              Войти / Регистрация
            </Link>
          )}
        </div>
      </header>

      {/* Основная рабочая область для отображения содержимого текущей страницы */}
      <main className={styles.main}>{children}</main>

      {/* Чистый деловой футер без технических подписей стека */}
      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>
            Автоматизированная информационная система маркетплейса ГУАП, каф. № 42
          </span>
          <span>2026 АИС Маркетплейс</span>
        </div>
      </footer>

      {/* Всплывающие уведомления (FEAT10) с кнопкой ручного закрытия */}
      {toasts.length > 0 && (
        <div className={styles.toastStack} aria-live="polite">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`${styles.toast} ${
                t.type === "success"
                  ? styles.toastSuccess
                  : t.type === "warning"
                  ? styles.toastWarning
                  : t.type === "error"
                  ? styles.toastError
                  : styles.toastInfo
              }`}
            >
              <span>{t.message}</span>
              {/* Обработчик ручного закрытия конкретного уведомления */}
              <button
                type="button"
                className={styles.toastClose}
                onClick={() => dismissToast(t.id)}
                aria-label="Закрыть уведомление"
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
