-- Файл: database/sql-scripts/triggers/trg_inventory_prevent_negative_available.sql
-- Объект: Триггер AFTER UPDATE на таблице dbo.inventory
-- Бизнес-правило: FR-14 (предотвращение ухода доступного остатка в минус
-- при конкурентном оформлении заказов).

USE [MarketplaceDB];
GO

CREATE OR ALTER TRIGGER dbo.trg_inventory_prevent_negative_available
ON dbo.inventory
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- Проверяем, не привел ли UPDATE к отрицательному доступному остатку (quantity - reserved_quantity < 0)
    -- либо к отрицательным значениям quantity / reserved_quantity
    IF EXISTS (
        SELECT 1
        FROM inserted AS i
        WHERE i.quantity < 0
           OR i.reserved_quantity < 0
           OR (i.quantity - i.reserved_quantity) < 0
    )
    BEGIN
        -- Откатываем транзакцию и возвращаем диагностическое сообщение клиентскому приложению
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW 50001, N'Ошибка резервирования (FR-14): недостаточно доступного остатка товара в складской ячейке (quantity - reserved_quantity < 0).', 1;
    END;
END;
GO
