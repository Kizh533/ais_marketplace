-- Файл: database/sql-scripts/procedures/sp_GetSellerSalesReport.sql
-- Объект: Хранимая процедура dbo.sp_GetSellerSalesReport
-- Бизнес-правила:
-- STR06 / FEAT4 (аналитика продаж продавца), BR-Cal2 (комиссия маркетплейса),
-- BR-Cal3 (выплата продавцу = сумма выкупленных позиций - комиссия).
-- Архитектурная особенность:
-- Запрос строится по реплицированной аналитической базе MarketplaceAnalyticsDB.
-- Поддерживает необязательный фильтр @category_id (учитывает как выбранную
-- категорию, так и все её дочерние листовые подкатегории), а также возвращает
-- дату последней продажи (last_sale_date) и ставку комиссии категории (%).

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_GetSellerSalesReport
    @seller_id   BIGINT,
    @date_from   DATETIMEOFFSET = NULL,
    @date_to     DATETIMEOFFSET = NULL,
    @category_id INT            = NULL
AS
BEGIN
    SET NOCOUNT ON;

    -- Период по умолчанию: последние 30 дней
    IF @date_from IS NULL
        SET @date_from = DATEADD(DAY, -30, SYSDATETIMEOFFSET());

    IF @date_to IS NULL
        SET @date_to = SYSDATETIMEOFFSET();

    -- Детализация продаж, ставки комиссии категории (%), даты последней продажи,
    -- суммы комиссии (BR-Cal2) и чистой выплаты продавцу (BR-Cal3) из реплики MarketplaceAnalyticsDB.
    -- Фильтр @category_id охватывает саму категорию (c.category_id = @category_id)
    -- и её дочерние подкатегории (c.parent_id = @category_id).
    SELECT
        p.product_id,
        p.sku_code,
        p.title                                                            AS product_title,
        c.category_name,
        CAST(c.commission_rate AS DECIMAL(5, 2))                           AS commission_rate,
        MAX(ISNULL(o.issued_at, o.created_at))                             AS last_sale_date,
        COUNT(DISTINCT o.order_id)                                         AS orders_count,
        ISNULL(SUM(oi.quantity), 0)                                        AS units_sold,
        CAST(ISNULL(SUM(oi.unit_price * oi.quantity), 0.00) AS DECIMAL(14, 2))
                                                                           AS gross_revenue,
        CAST(ISNULL(SUM(oi.unit_price * oi.quantity * (oi.commission_rate / 100.0)), 0.00) AS DECIMAL(14, 2))
                                                                           AS marketplace_commission,
        CAST(
            ISNULL(SUM(oi.unit_price * oi.quantity), 0.00)
            - ISNULL(SUM(oi.unit_price * oi.quantity * (oi.commission_rate / 100.0)), 0.00)
            AS DECIMAL(14, 2)
        )                                                                  AS net_seller_payout
    FROM MarketplaceAnalyticsDB.dbo.products AS p
    INNER JOIN MarketplaceAnalyticsDB.dbo.categories AS c
        ON c.category_id = p.category_id
    INNER JOIN MarketplaceAnalyticsDB.dbo.order_items AS oi
        ON oi.product_id = p.product_id
       AND oi.item_status = N'purchased'
    INNER JOIN MarketplaceAnalyticsDB.dbo.orders AS o
        ON o.order_id = oi.order_id
       AND o.status = N'issued'
       AND o.created_at BETWEEN @date_from AND @date_to
    LEFT JOIN MarketplaceAnalyticsDB.dbo.payments AS pay
        ON pay.order_id = o.order_id
       AND pay.operation_type = N'charge'
    WHERE p.seller_id = @seller_id
      AND (@category_id IS NULL OR c.category_id = @category_id OR c.parent_id = @category_id)
    GROUP BY
        p.product_id,
        p.sku_code,
        p.title,
        c.category_name,
        c.commission_rate
    ORDER BY gross_revenue DESC;
END;
GO
