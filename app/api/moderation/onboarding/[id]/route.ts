/**
 * API-обработчик PATCH /api/moderation/onboarding/[id] — проверка и принятие решения
 * модератором по заявке онбординга продавца (ВИ «Верифицировать продавца», BR-A5, BR-C4).
 *
 * Поддерживаемые действия:
 *   - action = "gov_check": эмуляция проверки по госбазам ФССП/МВД/Росфинмониторинг
 *                           (50/50 успех или выявление стоп-фактора BR-A5 с автоотказом);
 *   - action = "approve":   одобрение заявки (триггер trg_onboarding_sync_seller_profile
 *                           автоматически создает или обновляет профиль в seller_profiles);
 *   - action = "reject":    отклонение заявки с фиксацией причины отказа.
 *
 * ВАЖНО: Все модификации таблицы onboarding_applications выполняются через updateMany
 * (который не генерирует инструкцию OUTPUT INSERTED.*), что обязательно для совместимости
 * с AFTER UPDATE триггером MS SQL Server.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";
import { GovCheckResult } from "@/lib/mock-data";

/**
 * Обработчик HTTP PATCH /api/moderation/onboarding/[id].
 * Выполняет проверку по внешним реестрам либо фиксирует решение модератора по заявке.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Серверная проверка роли moderator (бизнес-правило BR-C4)
    const auth = await requireRole(["moderator"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлечение и валидация идентификатора заявки из динамического сегмента URL
    const { id } = await context.params;
    const appId = parseBigIntParam(id);
    if (!appId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор заявки." },
        { status: 400 }
      );
    }

    // Безопасный разбор и первичная проверка JSON-тела запроса
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const action = raw.action;
    const reason =
      typeof raw.reason === "string" ? raw.reason.trim() : "";

    // 2. Поиск заявки онбординга в БД по первичному ключу
    const app = await prisma.onboardingApplication.findUnique({
      where: { application_id: appId },
    });

    if (!app) {
      return NextResponse.json({ error: "Заявка не найдена." }, { status: 404 });
    }

    // Запрет повторного изменения уже рассмотренной заявки (HTTP 409 Conflict)
    if (app.status !== "in_review") {
      return NextResponse.json(
        { error: "По данной заявке решение уже принято." },
        { status: 409 }
      );
    }

    const moderatorId = BigInt(auth.user.user_id);
    const now = new Date();

    // 3. Действие "gov_check": проверка по госбазам (ФССП / МВД / Росфинмониторинг) с исходом 50/50
    if (action === "gov_check") {
      const hasStopFactor = Math.random() < 0.5;
      const check: GovCheckResult = hasStopFactor
        ? {
            fssp: "failed",
            mvd_passport: "passed",
            rosfinmonitoring: "passed",
            checked_at: now.toISOString(),
            details:
              "Обнаружен стоп-фактор ФССП: просроченная задолженность по исполнительному производству (BR-A5).",
          }
        : {
            fssp: "passed",
            mvd_passport: "passed",
            rosfinmonitoring: "passed",
            checked_at: now.toISOString(),
            details:
              "ФССП: задолженностей нет; МВД: паспорт действителен; Росфинмониторинг: совпадений нет.",
          };

      // Используем updateMany вместо update, чтобы Prisma не добавляла OUTPUT clause,
      // вызывающий ошибку MS SQL Server при наличии AFTER UPDATE триггера на таблице
      await prisma.onboardingApplication.updateMany({
        where: { application_id: appId },
        data: hasStopFactor
          ? {
              moderator_id: moderatorId,
              gov_checks_json: JSON.stringify(check),
              status: "rejected",
              decision_reason:
                "Автоматический отказ по BR-A5: стоп-фактор в базе ФССП.",
              decided_at: now,
            }
          : {
              gov_checks_json: JSON.stringify(check),
            },
      });

      // Возврат результатов проверки и флага срабатывания стоп-фактора (HTTP 200)
      return NextResponse.json(
        { ok: true, hasStopFactor, check },
        { status: 200 }
      );
    }

    // 4. Действие "approve": одобрение заявки продавца
    // Обновление через updateMany (без OUTPUT clause) безопасно запускает триггер
    // trg_onboarding_sync_seller_profile, который автоматически синхронизирует таблицу seller_profiles
    if (action === "approve") {
      await prisma.onboardingApplication.updateMany({
        where: { application_id: appId },
        data: {
          moderator_id: moderatorId,
          status: "approved",
          decision_reason:
            reason || "Документы и проверки по госбазам пройдены успешно.",
          decided_at: now,
        },
      });

      // Подтверждение одобрения заявки (HTTP 200)
      return NextResponse.json({ ok: true, status: "approved" }, { status: 200 });
    }

    // 5. Действие "reject": ручное отклонение заявки модератором с указанием причины
    if (action === "reject") {
      // Используем updateMany для корректной работы с AFTER UPDATE триггером MS SQL Server
      await prisma.onboardingApplication.updateMany({
        where: { application_id: appId },
        data: {
          moderator_id: moderatorId,
          status: "rejected",
          decision_reason: reason || "Недостаточно подтверждающих документов.",
          decided_at: now,
        },
      });

      // Подтверждение отклонения заявки (HTTP 200)
      return NextResponse.json({ ok: true, status: "rejected" }, { status: 200 });
    }

    // Отклонение неизвестного типа действия модерации (HTTP 400)
    return NextResponse.json(
      { error: "Недопустимое действие модерации." },
      { status: 400 }
    );
  } catch (error) {
    // Логирование сбоя и возврат ошибки HTTP 500 с извлеченным сообщением SQL Server
    console.error(
      "Ошибка модерации онбординга PATCH /api/moderation/onboarding/[id]:",
      error
    );
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обновить заявку онбординга.") },
      { status: 500 }
    );
  }
}
