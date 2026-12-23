-- Файл: database/sql-scripts/procedures/sp_RestockReturnedItem.sql
-- Объект: Хранимая процедура dbo.sp_RestockReturnedItem
-- Назначение: Приемка возвращенного товара на складе оператором логистики:
-- закрытие заявки на возврат ('completed'), пополнение остатка
-- в ячейке inventory (при inspection_result = 'restocked'),
-- перевод заказа в 'returned' и возврат средств эскроу ('refunded').

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_RestockReturnedItem
    @return_id         BIGINT,
    @inspector_id      BIGINT,
    @inspection_result NVARCHAR(30) = N'restocked' -- 'restocked' или 'written_off'
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @order_id      BIGINT;
    DECLARE @order_item_id BIGINT;
    DECLARE @current_stat  NVARCHAR(30);
    DECLARE @product_id    BIGINT;
    DECLARE @cell_id       INT;
    DECLARE @qty           INT;

    IF @inspection_result NOT IN (N'restocked', N'written_off')
        THROW 50040, N'Недопустимый результат приемки. Укажите ''restocked'' или ''written_off''.', 1;

    BEGIN TRY
        BEGIN TRANSACTION;

        SELECT
            @order_id      = rr.order_id,
            @order_item_id = rr.order_item_id,
            @current_stat  = rr.status
        FROM dbo.return_requests AS rr WITH (UPDLOCK, HOLDLOCK)
        WHERE rr.return_id = @return_id;

        IF @current_stat IS NULL
            THROW 50041, N'Заявка на возврат не найдена.', 1;

        IF @current_stat <> N'warehouse_check'
            THROW 50042, N'Приемка возможна только для заявок в статусе «На проверке на складе» (warehouse_check).', 1;

        SELECT
            @product_id = oi.product_id,
            @cell_id    = oi.cell_id,
            @qty        = oi.quantity
        FROM dbo.order_items AS oi
        WHERE oi.order_item_id = @order_item_id;

        -- 1. Закрываем заявку на возврат со статусом 'completed'
        UPDATE dbo.return_requests
        SET inspector_id      = @inspector_id,
            inspection_result = @inspection_result,
            status            = N'completed'
        WHERE return_id = @return_id;

        -- 2. Если товар пригоден к повторной продаже ('restocked'), пополняем остаток в ячейке
        IF @inspection_result = N'restocked' AND @cell_id IS NOT NULL
        BEGIN
            UPDATE dbo.inventory
            SET quantity   = quantity + @qty,
                updated_at = SYSDATETIMEOFFSET()
            WHERE product_id = @product_id
              AND cell_id    = @cell_id;
        END;

        -- 3. Обновляем статус позиции заказа и самого заказа
        UPDATE dbo.order_items
        SET item_status = N'returned'
        WHERE order_item_id = @order_item_id;

        UPDATE dbo.orders
        SET status = N'returned'
        WHERE order_id = @order_id;

        -- 4. Инициируем возврат денежных средств покупателю через платежный контур
        UPDATE dbo.payments
        SET escrow_status = N'refunded'
        WHERE order_id = @order_id
          AND operation_type = N'charge';

        COMMIT TRANSACTION;

        SELECT
            @return_id         AS return_id,
            @order_id          AS order_id,
            @product_id        AS product_id,
            @cell_id           AS cell_id,
            @qty               AS restocked_quantity,
            @inspection_result AS inspection_result,
            N'completed'       AS return_status;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
