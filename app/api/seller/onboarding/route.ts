/**
 * API-обработчик POST /api/seller/onboarding — подача заявки на онбординг продавца (FEAT13).
 *
 * Принимает FormData:
 *   - tax_status (self_employed | ie | llc, BR-F5)
 *   - inn (10 или 12 цифр)
 *   - legal_name, payout_requisites
 *   - declarations_json (все 4 декларации обязательны)
 *   - documents (PDF-файл документов по CON-4 -> сохраняется в public/uploads/onboarding/)
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/current-user";
import { saveUploadedFile } from "@/lib/uploads";
import { extractSqlErrorMessage } from "@/lib/api-utils";

/** Допустимые налоговые статусы продавца согласно бизнес-правилу BR-F5 */
const ALLOWED_TAX = ["self_employed", "ie", "llc"] as const;

/**
 * Обработчик POST /api/seller/onboarding — принимает и регистрирует заявку продавца на онбординг.
 * Проверяет налоговый статус (BR-F5), формат ИНН, реквизиты, обязательные юридические декларации
 * (включая согласие по 152-ФЗ), сохраняет приложенный PDF-пакет документов и создает запись в БД.
 */
export async function POST(request: Request) {
  try {
    // Проверяем авторизацию и наличие роли продавца у инициатора заявки
    const auth = await requireRole(["seller"]);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // Извлекаем текстовые поля и прикрепленный PDF-файл из multipart/form-data
    const formData = await request.formData();

    const taxStatus = String(formData.get("tax_status") ?? "").trim();
    const inn = String(formData.get("inn") ?? "").trim();
    const legalName = String(formData.get("legal_name") ?? "").trim();
    const payoutRequisites = String(
      formData.get("payout_requisites") ?? ""
    ).trim();
    const declarationsRaw = String(formData.get("declarations_json") ?? "{}");
    const documentsFile = formData.get("documents");

    // 1. Валидация налогового статуса (BR-F5), ИНН и обязательных реквизитов организации/ИП
    if (!ALLOWED_TAX.includes(taxStatus as (typeof ALLOWED_TAX)[number])) {
      return NextResponse.json(
        { error: "Некорректный налоговый статус (BR-F5)." },
        { status: 400 }
      );
    }

    // Проверяем, что ИНН состоит строго из 10 (юрлицо) или 12 (ИП/самозанятый) цифр
    if (!/^\d{10}(\d{2})?$/.test(inn)) {
      return NextResponse.json(
        { error: "ИНН должен состоять ровно из 10 или 12 цифр." },
        { status: 400 }
      );
    }

    // Проверяем минимальную заполненность наименования и платежных реквизитов
    if (legalName.length < 2 || payoutRequisites.length < 5) {
      return NextResponse.json(
        { error: "Заполните наименование организации/ИП и банковские реквизиты." },
        { status: 400 }
      );
    }

    // 2. Разбор и проверка всех 4 обязательных деклараций (отсутствие судимости, долгов, банкротства, 152-ФЗ)
    let decl: Record<string, unknown> = {};
    try {
      decl = JSON.parse(declarationsRaw);
    } catch {
      return NextResponse.json(
        { error: "Некорректный формат деклараций." },
        { status: 400 }
      );
    }

    if (
      !decl.no_criminal_record ||
      !decl.no_overdue_debt ||
      !decl.no_bankruptcy ||
      !decl.pd_consent_152fz
    ) {
      return NextResponse.json(
        {
          error:
            "Необходимо подтвердить все обязательные декларации и согласие на обработку ПД (152-ФЗ).",
        },
        { status: 400 }
      );
    }

    // 3. Валидация формата/размера и сохранение загруженного PDF-файла с документами продавца (CON-4)
    let documentsUrl: string | null = null;
    if (documentsFile instanceof File && documentsFile.size > 0) {
      const saved = await saveUploadedFile(documentsFile, {
        subfolder: "onboarding",
        allowedExtensions: [".pdf"],
        allowedMimePrefixes: ["application/pdf"],
        maxBytes: 10 * 1024 * 1024, // до 10 МБ
      });

      if ("error" in saved) {
        return NextResponse.json({ error: saved.error }, { status: 400 });
      }
      documentsUrl = saved.url;
    }

    // 4. Создаем новую запись заявки в таблице onboarding_applications со статусом «на рассмотрении»
    const created = await prisma.onboardingApplication.create({
      data: {
        user_id: BigInt(auth.user.user_id),
        tax_status: taxStatus,
        inn,
        legal_name: legalName,
        payout_requisites: payoutRequisites,
        documents_url: documentsUrl,
        declarations_json: JSON.stringify(decl),
        gov_checks_json: null,
        status: "in_review",
      },
    });

    // Возвращаем сериализованный DTO созданной заявки со статусом HTTP 201 Created
    return NextResponse.json(
      {
        application: {
          application_id: Number(created.application_id),
          user_id: Number(created.user_id),
          moderator_id: null,
          tax_status: created.tax_status,
          inn: created.inn,
          legal_name: created.legal_name,
          payout_requisites: created.payout_requisites,
          documents_url: created.documents_url,
          declarations_json: created.declarations_json,
          gov_checks_json: null,
          status: created.status,
          decision_reason: null,
          created_at: created.created_at.toISOString(),
          decided_at: null,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    // Логируем ошибку создания заявки и возвращаем клиенту ответ HTTP 500
    console.error("Ошибка подачи онбординга POST /api/seller/onboarding:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось создать заявку на онбординг.") },
      { status: 500 }
    );
  }
}
