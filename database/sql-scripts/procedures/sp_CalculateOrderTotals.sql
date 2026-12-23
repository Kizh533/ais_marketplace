-- Файл: database/sql-scripts/procedures/sp_CalculateOrderTotals.sql
-- Объект: Хранимая процедура dbo.sp_CalculateOrderTotals
-- Бизнес-правила:
-- BR-Cal1: Итоговая сумма заказа = SUM(цена позиции * кол-во) + доставка - скидка.
-- BR-Cal2: Комиссия маркетплейса = SUM(цена позиции * кол-во * ставка комиссии / 100).

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_CalculateOrderTotals
    @order_id BIGINT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @items_subtotal    DECIMAL(12, 2);
    DECLARE @commission_total  DECIMAL(12, 2);
    DECLARE @delivery_fee      DECIMAL(10, 2);
    DECLARE @discount_amount   DECIMAL(12, 2);
    DECLARE @calculated_total  DECIMAL(12, 2);

    -- Проверяем существование заказа
    SELECT
        @delivery_fee    = o.delivery_fee,
        @discount_amount = o.discount_amount
    FROM dbo.orders AS o
    WHERE o.order_id = @order_id;

    IF @@ROWCOUNT = 0
    BEGIN
        THROW 50010, N'Заказ с указанным идентификатором не найден.', 1;
    END;

    -- Подсчитываем сумму активных/выкупленных позиций и комиссию по ставкам категорий (BR-Cal1, BR-Cal2)
    SELECT
        @items_subtotal   = ISNULL(SUM(CAST(oi.unit_price AS DECIMAL(12, 2)) * oi.quantity), 0.00),
        @commission_total = ISNULL(SUM(CAST(oi.unit_price AS DECIMAL(12, 2)) * oi.quantity * (oi.commission_rate / 100.0)), 0.00)
    FROM dbo.order_items AS oi
    WHERE oi.order_id = @order_id
      AND oi.item_status IN (N'active', N'purchased');

    SET @calculated_total = @items_subtotal + @delivery_fee - @discount_amount;
    IF @calculated_total < 0
        SET @calculated_total = 0.00;

    BEGIN TRY
        BEGIN TRANSACTION;

        -- Обновляем итоговую сумму заказа
        UPDATE dbo.orders
        SET total_amount = @calculated_total
        WHERE order_id = @order_id;

        -- Обновляем сумму комиссии и итоговую сумму по основному платежу (charge)
        UPDATE dbo.payments
        SET amount            = @calculated_total,
            commission_amount = @commission_total
        WHERE order_id = @order_id
          AND operation_type = N'charge';

        COMMIT TRANSACTION;

        -- Возвращаем вычисленные показатели для вызывающего кода
        SELECT
            @order_id         AS order_id,
            @items_subtotal   AS items_subtotal,
            @delivery_fee     AS delivery_fee,
            @discount_amount  AS discount_amount,
            @calculated_total AS total_amount,
            @commission_total AS commission_amount,
            CAST(@items_subtotal - @commission_total AS DECIMAL(12, 2)) AS seller_payout_amount;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
