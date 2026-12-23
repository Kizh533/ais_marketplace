-- Файл: database/sql-scripts/procedures/sp_RejectOrderAtPvz.sql
-- Объект: Хранимая процедура dbo.sp_RejectOrderAtPvz
-- Назначение: Атомарное оформление отказа покупателя при выдаче на ПВЗ:
-- перевод заказа в 'rejected_at_pvz', погашение кода, фиксация даты
-- отказа в issued_at, снятие резерва в inventory, возврат эскроу
-- и создание обратной отгрузки (direction = 'reverse').

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_RejectOrderAtPvz
    @order_id      BIGINT,
    @pvz_worker_id BIGINT,
    @reason        NVARCHAR(500) = N'Отказ покупателя при осмотре на ПВЗ'
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @current_status NVARCHAR(50);
    DECLARE @order_number   NVARCHAR(20);
    DECLARE @order_pvz_id   INT;
    DECLARE @worker_pvz_id  INT;

    BEGIN TRY
        BEGIN TRANSACTION;

        SELECT
            @current_status = o.status,
            @order_number   = o.order_number,
            @order_pvz_id   = o.pvz_id
        FROM dbo.orders AS o WITH (UPDLOCK, HOLDLOCK)
        WHERE o.order_id = @order_id;

        IF @current_status IS NULL
            THROW 50030, N'Заказ не найден.', 1;

        SELECT @worker_pvz_id = u.assigned_pvz_id
        FROM dbo.users AS u
        WHERE u.user_id = @pvz_worker_id;

        IF @worker_pvz_id IS NOT NULL AND @worker_pvz_id <> @order_pvz_id
            THROW 50031, N'Заказ оформлен на другой пункт выдачи. Оформление отказа запрещено.', 1;

        IF @current_status <> N'arrived_pvz'
            THROW 50032, N'Отказ при выдаче возможен только для заказа в статусе «Прибыл на ПВЗ».', 1;

        -- 1. Переводим заказ в 'rejected_at_pvz', гасим код и записываем дату/время отказа в issued_at
        UPDATE dbo.orders
        SET status           = N'rejected_at_pvz',
            pickup_code_used = 1,
            issued_at        = SYSDATETIMEOFFSET()
        WHERE order_id = @order_id;

        -- 2. Помечаем все позиции заказа как отказные на ПВЗ
        UPDATE dbo.order_items
        SET item_status = N'rejected_at_pvz'
        WHERE order_id = @order_id;

        -- 3. Снимаем резерв на складе (физически товар вернется в контур склада обратной логистикой)
        UPDATE inv
        SET inv.reserved_quantity = CASE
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

        -- 4. Переводим эскроу-платеж в статус возврата средств ('refunded')
        UPDATE dbo.payments
        SET escrow_status = N'refunded'
        WHERE order_id = @order_id
          AND operation_type = N'charge';

        -- 5. Формируем обратную отгрузку с ПВЗ на склад
        INSERT INTO dbo.shipments (
            order_id,
            operator_id,
            pvz_worker_id,
            tracking_number,
            direction,
            status,
            shipped_at,
            arrived_pvz_at
        )
        VALUES (
            @order_id,
            NULL,
            @pvz_worker_id,
            N'REV-' + @order_number,
            N'reverse',
            N'in_transit',
            SYSDATETIMEOFFSET(),
            NULL
        );

        COMMIT TRANSACTION;

        SELECT
            o.order_id,
            o.order_number,
            o.status,
            o.issued_at,
            @reason AS reject_reason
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
