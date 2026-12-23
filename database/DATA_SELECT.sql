USE [MarketplaceDB];
GO

-- 1. Справочники и пользователи
SELECT * FROM dbo.roles;
SELECT * FROM dbo.users;
SELECT * FROM dbo.pickup_points;

-- 2. Продавцы, онбординг и складские ячейки
SELECT * FROM dbo.onboarding_applications ORDER BY application_id DESC;
SELECT * FROM dbo.seller_profiles;
SELECT * FROM dbo.storage_cells ORDER BY cell_id;

-- 3. Каталог, остатки и корзины покупателей
SELECT * FROM dbo.categories;
SELECT * FROM dbo.products ORDER BY product_id DESC;
SELECT * FROM dbo.inventory;
SELECT * FROM dbo.cart_items;

SELECT * FROM dbo.shipments;

-- 4. Заказы, позиции, платежи, возвраты и споры
SELECT * FROM dbo.orders ORDER BY order_id DESC;
SELECT * FROM dbo.order_items ORDER BY order_item_id DESC;
SELECT * FROM dbo.payments ORDER BY payment_id DESC;
SELECT * FROM dbo.return_requests ORDER BY return_id DESC;
SELECT * FROM dbo.disputes ORDER BY dispute_id DESC;

-- 5. Проверка реплицированной базы данных (MarketplaceAnalyticsDB)
SELECT COUNT(*) AS analytics_orders_count FROM MarketplaceAnalyticsDB.dbo.orders;
SELECT COUNT(*) AS analytics_payments_count FROM MarketplaceAnalyticsDB.dbo.payments;
