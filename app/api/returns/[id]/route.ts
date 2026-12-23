/**
 * API-обработчик PATCH /api/returns/[id] — переходы жизненного цикла заявки на возврат.
 *
 * Маршрутизирует действия строго по ролям:
 *   - seller_approve   (seller):             согласование возврата -> warehouse_check;
 *   - seller_reject    (seller):             отклонение с обязательной причиной (BR-A6);
 *   - open_dispute     (buyer):              открытие спора в арбитраже модератора (BR-A6);
 *   - resolve_dispute  (moderator):          вызов EXEC dbo.sp_ResolveReturnDispute (BR-C4, BR-I4);
 *   - warehouse_inspect(logistics_operator): приемка на складе через EXEC dbo.sp_RestockReturnedItem
 *                                            либо открытие спора при несоответствии (mismatch).
 */

import { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/current-user";
import { extractSqlErrorMessage, parseBigIntParam } from "@/lib/api-utils";

/**
 * Обработчик PATCH /api/returns/[id] — управляет переходами жизненного цикла заявки на возврат.
 * В зависимости от поля action и роли пользователя обрабатывает решение продавца,
 * открытие спора покупателем, арбитраж модератора или складскую инспекцию возврата.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    // Проверяем наличие активной сессии авторизованного пользователя
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { error: "Требуется авторизация." },
        { status: 401 }
      );
    }

    // Извлекаем и валидируем числовой идентификатор заявки на возврат из маршрута
    const { id } = await context.params;
    const returnId = parseBigIntParam(id);
    if (!returnId) {
      return NextResponse.json(
        { error: "Некорректный идентификатор заявки на возврат." },
        { status: 400 }
      );
    }

    // Безопасно разбираем JSON-тело запроса и проверяем корректность его структуры
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Некорректное тело запроса." },
        { status: 400 }
      );
    }

    const raw = body as Record<string, unknown>;
    const action = raw.action;
    const userId = BigInt(user.user_id);

    // Загружаем заявку на возврат со связями на позицию заказа, товар, продавца и арбитражный спор
    const returnReq = await prisma.returnRequest.findUnique({
      where: { return_id: returnId },
      include: {
        order_item: {
          include: {
            product: { include: { seller: true } },
          },
        },
        dispute: true,
      },
    });

    // Если заявка с указанным идентификатором отсутствует в БД, возвращаем HTTP 404
    if (!returnReq) {
      return NextResponse.json(
        { error: "Заявка на возврат не найдена." },
        { status: 404 }
      );
    }

    // 1. Ветка согласования или отклонения заявки продавцом
    if (action === "seller_approve" || action === "seller_reject") {
      // Разрешаем действие исключительно пользователям с ролью продавца
      if (user.role_code !== "seller") {
        return NextResponse.json(
          { error: "Решение по возврату принимает продавец." },
          { status: 403 }
        );
      }

      // Проверяем, что возвращаемый товар принадлежит одному из юрлиц текущего продавца
      if (returnReq.order_item.product.seller.user_id !== userId) {
        return NextResponse.json(
          { error: "Эта заявка относится к товару другого продавца." },
          { status: 403 }
        );
      }

      // Повторное принятие решения по уже рассмотренной заявке запрещено
      if (returnReq.status !== "created") {
        return NextResponse.json(
          { error: "Заявка уже была обработана." },
          { status: 409 }
        );
      }

      if (action === "seller_approve") {
        // Генерируем криптостойкий 7-значный код возврата для передачи товара в ПВЗ (1000000..9999999)
        const pvzReturnCode = String(crypto.randomInt(1000000, 9999999));

        // Фиксируем одобрение продавца и переводим заявку в статус ожидания сдачи на ПВЗ
        await prisma.returnRequest.update({
          where: { return_id: returnId },
          data: {
            seller_decision: "approved",
            seller_reject_reason: null,
            pvz_return_code: pvzReturnCode,
            status: "approved_for_pvz",
          },
        });
        // Возвращаем клиенту новый статус и сгенерированный код возврата для ПВЗ
        return NextResponse.json({
          ok: true,
          status: "approved_for_pvz",
          pvz_return_code: pvzReturnCode,
        });
      }

      // При отклонении заявки обязательно проверяем наличие текстового обоснования причины (BR-A6)
      const rejectReason =
        typeof raw.reject_reason === "string" ? raw.reject_reason.trim() : "";
      if (!rejectReason) {
        return NextResponse.json(
          { error: "Укажите обязательную причину отклонения заявки на возврат." },
          { status: 400 }
        );
      }

      // Сохраняем отказ продавца и переводим заявку в статус rejected (открывая покупателю путь к спору)
      await prisma.returnRequest.update({
        where: { return_id: returnId },
        data: {
          seller_decision: "rejected",
          seller_reject_reason: rejectReason,
          status: "rejected",
        },
      });
      // Возвращаем подтверждение отклонения заявки
      return NextResponse.json({ ok: true, status: "rejected" });
    }

    // 2. Ветка открытия арбитражного спора покупателем (BR-A6)
    if (action === "open_dispute") {
      // Убеждаемся, что спор инициирует именно покупатель — автор данной заявки
      if (user.role_code !== "buyer" || returnReq.buyer_id !== userId) {
        return NextResponse.json(
          { error: "Открыть спор может только покупатель-инициатор возврата." },
          { status: 403 }
        );
      }

      // Спор допускается только по отклоненной заявке, по которой еще не открыто разбирательство
      if (returnReq.status !== "rejected" || returnReq.dispute) {
        return NextResponse.json(
          { error: "Спор можно открыть только по отклоненной продавцом заявке." },
          { status: 409 }
        );
      }

      // В рамках транзакции создаем запись спора и переводим заявку в статус арбитража
      await prisma.$transaction(async (tx) => {
        await tx.dispute.create({
          data: {
            return_id: returnId,
            opened_by: userId,
            status: "open",
          },
        });
        await tx.returnRequest.update({
          where: { return_id: returnId },
          data: { status: "in_arbitration" },
        });
      });

      // Подтверждаем успешную передачу заявки в арбитраж модератора
      return NextResponse.json({ ok: true, status: "in_arbitration" });
    }

    // 3. Ветка вынесения арбитражного решения модератором через хранимую процедуру
    if (action === "resolve_dispute") {
      // Проверяем роль модератора согласно бизнес-правилу BR-C4
      if (user.role_code !== "moderator") {
        return NextResponse.json(
          { error: "Нарушение BR-C4: арбитраж доступен только менеджеру по модерации." },
          { status: 403 }
        );
      }

      // Убеждаемся, что по заявке действительно существует открытый спор
      if (!returnReq.dispute || returnReq.dispute.status !== "open") {
        return NextResponse.json(
          { error: "Открытый спор по данной заявке не найден." },
          { status: 409 }
        );
      }

      // Валидируем сторону, в пользу которой выносится арбитражное решение
      const resolution =
        raw.resolution === "resolved_buyer" ||
        raw.resolution === "resolved_seller"
          ? raw.resolution
          : null;
      if (!resolution) {
        return NextResponse.json(
          { error: "Укажите решение: resolved_buyer или resolved_seller." },
          { status: 400 }
        );
      }

      // Формируем комментарий арбитра (либо подставляем стандартную формулировку по исходу)
      const comment =
        typeof raw.comment === "string" && raw.comment.trim()
          ? raw.comment.trim()
          : resolution === "resolved_buyer"
          ? "Доказательства покупателя приняты, возврат направлен на склад."
          : "Нарушений со стороны продавца не выявлено.";

      // Выполняем атомарное закрытие спора через хранимую процедуру MS SQL Server (BR-C4, BR-I4)
      await prisma.$executeRaw`
        EXEC dbo.sp_ResolveReturnDispute
          @dispute_id = ${returnReq.dispute.dispute_id},
          @moderator_id = ${userId},
          @resolution = ${resolution},
          @resolution_comment = ${comment}
      `;

      // Возвращаем подтверждение вынесенного арбитражного решения
      return NextResponse.json({ ok: true, resolution });
    }

    // 4. Ветка приемки и инспекции возврата на складе оператором логистики
    if (action === "warehouse_inspect") {
      // Доступ к складской инспекции открыт только оператору логистики
      if (user.role_code !== "logistics_operator") {
        return NextResponse.json(
          { error: "Приемку возврата на складе выполняет оператор логистики." },
          { status: 403 }
        );
      }

      const result = raw.result;
      if (result === "restocked" || result === "written_off") {
        // Атомарная приемка (возврат на остаток или списание) и возврат средств через хранимую процедуру sp_RestockReturnedItem
        await prisma.$executeRaw`
          EXEC dbo.sp_RestockReturnedItem
            @return_id = ${returnId},
            @inspector_id = ${userId},
            @inspection_result = ${result}
        `;
        // Возвращаем подтверждение завершения возврата со складом
        return NextResponse.json({ ok: true, status: "completed", result });
      }

      if (result === "mismatch") {
        // При выявлении несоответствия товара проверяем, что заявка находится на складской проверке
        if (returnReq.status !== "warehouse_check") {
          return NextResponse.json(
            { error: "Заявка не находится на проверке на складе." },
            { status: 409 }
          );
        }

        // Атомарно фиксируем результат осмотра mismatch и открываем (или переоткрываем) спор в арбитраже
        await prisma.$transaction(async (tx) => {
          await tx.returnRequest.update({
            where: { return_id: returnId },
            data: {
              inspector_id: userId,
              inspection_result: "mismatch",
              status: "in_arbitration",
            },
          });

          // Если спора ранее не было — создаем новый; иначе повторно открываем существующий
          if (!returnReq.dispute) {
            await tx.dispute.create({
              data: {
                return_id: returnId,
                opened_by: userId,
                status: "open",
              },
            });
          } else {
            await tx.dispute.update({
              where: { dispute_id: returnReq.dispute.dispute_id },
              data: { status: "open", resolved_at: null },
            });
          }
        });

        // Возвращаем статус передачи конфликтного возврата на арбитраж
        return NextResponse.json({
          ok: true,
          status: "in_arbitration",
          result: "mismatch",
        });
      }

      // Если передан неизвестный исход инспекции, возвращаем HTTP 400
      return NextResponse.json(
        { error: "Недопустимый результат проверки возврата." },
        { status: 400 }
      );
    }

    // Возвращаем HTTP 400 при передаче неподдерживаемого значения action
    return NextResponse.json(
      { error: "Неизвестное действие для заявки на возврат." },
      { status: 400 }
    );
  } catch (error) {
    // Логируем сбой и возвращаем клиенту понятное описание ошибки (включая RAISERROR из SQL Server)
    console.error("Ошибка обработки возврата PATCH /api/returns/[id]:", error);
    return NextResponse.json(
      { error: extractSqlErrorMessage(error, "Не удалось обработать заявку на возврат.") },
      { status: 400 }
    );
  }
}
