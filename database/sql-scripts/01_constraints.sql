-- Файл: database/sql-scripts/01_constraints.sql
-- Назначение: Ограничения целостности (CHECK) на уровне СУБД MS SQL Server
-- для АИС маркетплейса (Раздел 4 и Приложение А ПЗ).
-- Идемпотентность: Каждое ограничение добавляется только при его отсутствии.

USE [MarketplaceDB];
GO

-- 1. Складские остатки (inventory): остаток и резерв неотрицательны, резерв <= остаток (FR-14)
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_inventory_quantity_non_negative')
BEGIN
    ALTER TABLE dbo.inventory
    ADD CONSTRAINT CK_inventory_quantity_non_negative
        CHECK (quantity >= 0 AND reserved_quantity >= 0 AND reserved_quantity <= quantity);
END
GO

-- 2. Товары (products): положительная цена, рейтинг 0..5, допустимый статус модерации
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_products_price_positive')
BEGIN
    ALTER TABLE dbo.products
    ADD CONSTRAINT CK_products_price_positive
        CHECK (price > 0);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_products_rating_range')
BEGIN
    ALTER TABLE dbo.products
    ADD CONSTRAINT CK_products_rating_range
        CHECK (rating >= 0.0 AND rating <= 5.0);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_products_moderation_status')
BEGIN
    ALTER TABLE dbo.products
    ADD CONSTRAINT CK_products_moderation_status
        CHECK (moderation_status IN (N'draft', N'pending_moderation', N'published', N'rejected', N'blocked'));
END
GO

-- 3. Профили продавцов (seller_profiles): налоговый статус (BR-F5) и статус верификации
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_seller_profiles_tax_status')
BEGIN
    ALTER TABLE dbo.seller_profiles
    ADD CONSTRAINT CK_seller_profiles_tax_status
        CHECK (tax_status IN (N'self_employed', N'ie', N'llc'));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_seller_profiles_verification_status')
BEGIN
    ALTER TABLE dbo.seller_profiles
    ADD CONSTRAINT CK_seller_profiles_verification_status
        CHECK (verification_status IN (N'pending', N'verified', N'blocked'));
END
GO

-- 4. Заказы (orders): допустимые статусы жизненного цикла, способ оплаты и неотрицательные суммы
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_orders_status_valid')
BEGIN
    ALTER TABLE dbo.orders
    ADD CONSTRAINT CK_orders_status_valid
        CHECK (status IN (
            N'awaiting_payment',
            N'awaiting_payment_pvz',
            N'paid',
            N'picking',
            N'packed',
            N'shipped',
            N'in_transit',
            N'arrived_pvz',
            N'issued',
            N'rejected_at_pvz',
            N'cancelled',
            N'return_in_progress',
            N'returned'
        ));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_orders_payment_method')
BEGIN
    ALTER TABLE dbo.orders
    ADD CONSTRAINT CK_orders_payment_method
        CHECK (payment_method IN (N'online_escrow', N'pay_at_pvz'));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_orders_amounts_non_negative')
BEGIN
    ALTER TABLE dbo.orders
    ADD CONSTRAINT CK_orders_amounts_non_negative
        CHECK (delivery_fee >= 0 AND discount_amount >= 0 AND total_amount >= 0);
END
GO

-- 5. Позиции заказа (order_items): количество > 0, цена > 0, ставка комиссии 0..100%
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_order_items_positive_values')
BEGIN
    ALTER TABLE dbo.order_items
    ADD CONSTRAINT CK_order_items_positive_values
        CHECK (quantity > 0 AND unit_price > 0 AND commission_rate >= 0 AND commission_rate <= 100);
END
GO

-- 6. Платежи и эскроу (payments): допустимые статусы эскроу и типы операций (FEAT5)
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_payments_escrow_status')
BEGIN
    ALTER TABLE dbo.payments
    ADD CONSTRAINT CK_payments_escrow_status
        CHECK (escrow_status IN (N'pending', N'frozen', N'released', N'partial_refund', N'refunded'));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_payments_operation_type')
BEGIN
    ALTER TABLE dbo.payments
    ADD CONSTRAINT CK_payments_operation_type
        CHECK (operation_type IN (N'charge', N'refund', N'payout'));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_payments_amounts_non_negative')
BEGIN
    ALTER TABLE dbo.payments
    ADD CONSTRAINT CK_payments_amounts_non_negative
        CHECK (amount >= 0 AND commission_amount >= 0);
END
GO

-- 7. Заявки на возврат и арбитражные споры (включая статус approved_for_pvz для сдачи возврата в ПВЗ)
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_return_requests_status')
BEGIN
    ALTER TABLE dbo.return_requests DROP CONSTRAINT CK_return_requests_status;
END
GO

ALTER TABLE dbo.return_requests
ADD CONSTRAINT CK_return_requests_status
    CHECK (status IN (N'created', N'approved_for_pvz', N'approved', N'rejected', N'in_arbitration', N'warehouse_check', N'completed', N'closed_rejected'));
GO

-- 8. Корзина покупателя (cart_items): количество товара в корзине строго положительно
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_cart_items_quantity_positive')
BEGIN
    ALTER TABLE dbo.cart_items
    ADD CONSTRAINT CK_cart_items_quantity_positive
        CHECK (quantity > 0);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_disputes_status')
BEGIN
    ALTER TABLE dbo.disputes
    ADD CONSTRAINT CK_disputes_status
        CHECK (status IN (N'open', N'resolved_buyer', N'resolved_seller'));
END
GO

PRINT N'Ограничения целостности CHECK успешно применены к базе данных MarketplaceDB.';
GO
