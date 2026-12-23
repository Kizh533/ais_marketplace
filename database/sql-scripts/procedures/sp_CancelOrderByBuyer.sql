-- Файл: database/sql-scripts/procedures/sp_CancelOrderByBuyer.sql
-- Объект: Хранимая процедура dbo.sp_CancelOrderByBuyer
-- Бизнес-правило:
-- BR-C6: Покупатель не может отменить заказ после статуса «Отгружен» ('shipped');
-- далее возможен только возврат. При допустимой отмене снимается резерв
-- в inventory и инициируется возврат эскроу ('refunded').

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_CancelOrderByBuyer
    @order_id BIGINT,
    @buyer_id BIGINT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @current_status NVARCHAR(50);
    DECLARE @owner_buyer_id BIGINT;

    BEGIN TRY
        BEGIN TRANSACTION;

        SELECT
            @current_status = o.status,
            @owner_buyer_id = o.buyer_id
        FROM dbo.orders AS o WITH (UPDLOCK, HOLDLOCK)
        WHERE o.order_id = @order_id;

        IF @current_status IS NULL
            THROW 50050, N'Заказ не найден.', 1;

        IF @owner_buyer_id <> @buyer_id
            THROW 50051, N'Доступ запрещен: заказ принадлежит другому покупателю.', 1;

        -- Проверяем ограничение BR-C6: отмена возможна только до статуса 'shipped'
        IF @current_status NOT IN (N'awaiting_payment', N'awaiting_payment_pvz', N'paid', N'picking', N'packed')
            THROW 50052, N'Нарушение BR-C6: отмена заказа невозможна после отгрузки — оформите возврат.', 1;

        -- 1. Переводим заказ в статус 'cancelled'
        UPDATE dbo.orders
        SET status = N'cancelled'
        WHERE order_id = @order_id;

        -- 2. Снимаем резерв со складских ячеек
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

        -- 3. Возвращаем замороженные средства на эскроу покупателю
        UPDATE dbo.payments
        SET escrow_status = N'refunded'
        WHERE order_id = @order_id
          AND operation_type = N'charge';

        COMMIT TRANSACTION;

        SELECT
            o.order_id,
            o.order_number,
            o.status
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
