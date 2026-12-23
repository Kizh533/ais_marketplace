-- Файл: database/sql-scripts/procedures/sp_CheckSellerSkuUnique.sql
-- Объект: Хранимая процедура dbo.sp_CheckSellerSkuUnique
-- Назначение: Проверяет уникальность артикула (sku_code) среди ВСЕХ карточек
-- товаров данного продавца, включая карточки на модерации
-- (pending_moderation), опубликованные (published), отклоненные
-- (rejected), черновики (draft) и заблокированные (blocked).

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_CheckSellerSkuUnique
    @seller_id          BIGINT,
    @sku_code           NVARCHAR(64),
    @exclude_product_id BIGINT = NULL
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @owner_user_id   BIGINT;
    DECLARE @duplicate_cnt   INT;
    DECLARE @conflict_status NVARCHAR(30);

    -- Определяем пользователя-владельца выбранного юрлица продавца
    SELECT @owner_user_id = sp.user_id
    FROM dbo.seller_profiles AS sp
    WHERE sp.seller_id = @seller_id;

    -- Подсчитываем совпадения SKU среди всех карточек продавца во всех статусах
    -- (включая pending_moderation, published, rejected, draft, blocked)
    SELECT
        @duplicate_cnt   = COUNT(*),
        @conflict_status = MAX(p.moderation_status)
    FROM dbo.products AS p
    INNER JOIN dbo.seller_profiles AS sp ON sp.seller_id = p.seller_id
    WHERE (p.seller_id = @seller_id OR sp.user_id = @owner_user_id)
      AND p.moderation_status IN (N'draft', N'pending_moderation', N'published', N'rejected', N'blocked')
      AND LOWER(LTRIM(RTRIM(p.sku_code))) = LOWER(LTRIM(RTRIM(@sku_code)))
      AND (@exclude_product_id IS NULL OR p.product_id <> @exclude_product_id);

    -- Возвращаем флаг уникальности (1 — уникален, 0 — дубликат), количество совпадений и статус конфликтующей карточки
    SELECT
        CASE WHEN @duplicate_cnt = 0 THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS is_unique,
        @duplicate_cnt   AS duplicate_count,
        @conflict_status AS conflict_status;
END;
GO
