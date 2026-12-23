/**
 * Корневой макет (Root Layout) веб-приложения АИС «Маркетплейс» (Next.js App Router).
 * Подключает глобальные стили, провайдер состояния приложения и общую оболочку интерфейса.
 */

import type { Metadata } from "next";
import "./globals.css";
import { MarketplaceProvider } from "@/lib/store";
import AppShell from "@/components/AppShell";

// Метаданные HTML-документа для заголовка вкладки браузера и описания приложения
export const metadata: Metadata = {
  title: "АИС Маркетплейс — Веб-приложение (Next.js + Prisma + MS SQL Server)",
  description:
    "Автоматизированная информационная система маркетплейса: каталог, эскроу-оплата, адресный склад, АРМ ПВЗ, онбординг, модерация и реплицированная аналитика продаж.",
};

/**
 * Корневой серверный компонент макета.
 * Оборачивает все маршруты приложения в контекст MarketplaceProvider и каркас AppShell.
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    /* Корневой HTML-документ с указанием русского языка локализации */
    <html lang="ru">
      <body>
        {/* Глобальный провайдер состояния: текущая сессия, роли, корзина и уведомления */}
        <MarketplaceProvider>
          {/* Общая навигационная оболочка с шапкой, меню по ролям и тостами */}
          <AppShell>{children}</AppShell>
        </MarketplaceProvider>
      </body>
    </html>
  );
}
