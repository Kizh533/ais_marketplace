-- Файл: database/sql-scripts/triggers/trg_order_generate_pickup_code.sql
-- Объект: Триггер AFTER UPDATE на таблице dbo.orders
-- Бизнес-правило: BR-A2 (при переходе заказа в статус 'arrived_pvz' система
-- автоматически формирует одноразовый 6-значный код получения).

USE [MarketplaceDB];
GO

CREATE OR ALTER TRIGGER dbo.trg_order_generate_pickup_code
ON dbo.orders
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- Защита от рекурсивного вызова триггера при обновлении pickup_code
    IF TRIGGER_NESTLEVEL() > 1
        RETURN;

    -- Выполняем генерацию только если затрагивался столбец status
    IF NOT UPDATE(status)
        RETURN;

    -- Для каждого заказа, который только что перешел в 'arrived_pvz' и еще не имеет кода,
    -- генерируем случайный 6-значный цифровой код в диапазоне 100000..999999
    UPDATE o
    SET o.pickup_code = RIGHT(
            N'000000' + CAST(100000 + (ABS(CHECKSUM(NEWID())) % 900000) AS NVARCHAR(6)),
            6
        ),
        o.pickup_code_used = 0
    FROM dbo.orders AS o
    INNER JOIN inserted AS i ON o.order_id = i.order_id
    INNER JOIN deleted  AS d ON o.order_id = d.order_id
    WHERE i.status = N'arrived_pvz'
      AND d.status <> N'arrived_pvz'
      AND (o.pickup_code IS NULL OR LTRIM(RTRIM(o.pickup_code)) = N'');
END;
GO
