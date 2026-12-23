-- Файл: database/sql-scripts/procedures/sp_IssueOrderAtPvz.sql
-- Объект: Хранимая процедура dbo.sp_IssueOrderAtPvz
-- Бизнес-правила:
-- ВИ «Выдать заказ покупателю», BR-C7 (одноразовый 6-значный код получения),
-- атомарное списание складского остатка и резерва, разморозка эскроу.

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_IssueOrderAtPvz
    @order_id      BIGINT,
    @pvz_worker_id BIGINT,
    @pickup_code   NVARCHAR(6)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @current_status   NVARCHAR(50);
    DECLARE @stored_code      NVARCHAR(6);
    DECLARE @code_used        BIT;
    DECLARE @order_pvz_id     INT;
    DECLARE @worker_pvz_id    INT;

    BEGIN TRY
        BEGIN TRANSACTION;

        -- Блокируем строку заказа на время выдачи (UPDLOCK, HOLDLOCK) во избежание двойной выдачи
        SELECT
            @current_status = o.status,
            @stored_code    = o.pickup_code,
            @code_used      = o.pickup_code_used,
            @order_pvz_id   = o.pvz_id
        FROM dbo.orders AS o WITH (UPDLOCK, HOLDLOCK)
        WHERE o.order_id = @order_id;

        IF @current_status IS NULL
            THROW 50020, N'Заказ не найден.', 1;

        -- Проверяем привязку работника к пункту выдачи заказа
        SELECT @worker_pvz_id = u.assigned_pvz_id
        FROM dbo.users AS u
        WHERE u.user_id = @pvz_worker_id;

        IF @worker_pvz_id IS NOT NULL AND @worker_pvz_id <> @order_pvz_id
            THROW 50021, N'Заказ оформлен на другой пункт выдачи. Выдача на данном ПВЗ запрещена.', 1;

        -- Проверяем статус и одноразовость кода получения (BR-C7)
        IF @current_status <> N'arrived_pvz'
            THROW 50022, N'Выдача невозможна: заказ не находится в статусе «Прибыл на ПВЗ».', 1;

        IF @code_used = 1
            THROW 50023, N'Нарушение BR-C7: код получения уже был использован ранее.', 1;

        IF @stored_code IS NULL OR @stored_code <> @pickup_code
            THROW 50024, N'Неверный 6-значный код получения заказа.', 1;

        -- 1. Переводим заказ в статус 'issued', гасим код и фиксируем дату выдачи
        UPDATE dbo.orders
        SET status           = N'issued',
            pickup_code_used = 1,
            issued_at        = SYSDATETIMEOFFSET()
        WHERE order_id = @order_id;

        -- 2. Переводим все активные позиции заказа в статус 'purchased'
        UPDATE dbo.order_items
        SET item_status = N'purchased'
        WHERE order_id = @order_id
          AND item_status = N'active';

        -- 3. Списываем физический остаток и резерв в таблице inventory по ячейкам хранения
        UPDATE inv
        SET inv.quantity          = inv.quantity - agg.qty_total,
            inv.reserved_quantity = CASE
                                        WHEN inv.reserved_quantity >= agg.qty_total
                                        THEN inv.reserved_quantity - agg.qty_total
                                        ELSE 0
                                    END,
            inv.updated_at        = SYSDATETIMEOFFSET()
        FROM dbo.inventory AS inv
        INNER JOIN (
            SELECT
                oi.product_id,
                oi.cell_id,
                SUM(oi.quantity) AS qty_total
            FROM dbo.order_items AS oi
            WHERE oi.order_id = @order_id
              AND oi.cell_id IS NOT NULL
            GROUP BY oi.product_id, oi.cell_id
        ) AS agg
            ON inv.product_id = agg.product_id
           AND inv.cell_id    = agg.cell_id;

        -- 4. Фиксируем работника ПВЗ в прямой отгрузке
        UPDATE dbo.shipments
        SET pvz_worker_id = @pvz_worker_id
        WHERE order_id = @order_id
          AND direction = N'forward';

        -- 5. Переводим платеж в статус 'released' (разморозка эскроу)
        UPDATE dbo.payments
        SET escrow_status = N'released'
        WHERE order_id = @order_id
          AND operation_type = N'charge';

        COMMIT TRANSACTION;

        SELECT
            o.order_id,
            o.order_number,
            o.status,
            o.pickup_code_used,
            o.issued_at
        FROM dbo.orders AS o
        WHERE o.order_id = @order_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
