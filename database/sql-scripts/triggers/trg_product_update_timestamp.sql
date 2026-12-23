-- Файл: database/sql-scripts/triggers/trg_product_update_timestamp.sql
-- Объект: Триггер AFTER UPDATE на таблице dbo.products
-- Назначение: Автоматическая актуализация временной метки updated_at
-- при любом изменении карточки товара (цена, описание, статус модерации).

USE [MarketplaceDB];
GO

CREATE OR ALTER TRIGGER dbo.trg_product_update_timestamp
ON dbo.products
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- Защита от рекурсивного срабатывания триггера
    IF TRIGGER_NESTLEVEL() > 1
        RETURN;

    -- Обновляем поле updated_at для всех измененных карточек товаров
    UPDATE p
    SET p.updated_at = SYSDATETIMEOFFSET()
    FROM dbo.products AS p
    INNER JOIN inserted AS i ON p.product_id = i.product_id;
END;
GO
