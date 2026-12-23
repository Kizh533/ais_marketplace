-- Файл: database/sql-scripts/procedures/sp_ResolveReturnDispute.sql
-- Объект: Хранимая процедура dbo.sp_ResolveReturnDispute
-- Бизнес-правила:
-- BR-C4: Разрешать споры может только менеджер по модерации.
-- BR-A6: Арбитраж по отклоненной продавцом заявке на возврат.
-- При решении в пользу покупателя заявка переходит в статус 'approved_for_pvz'
-- и формируется 7-значный код возврата pvz_return_code (1000000..9999999)
-- для передачи товара работнику ПВЗ.
-- BR-I4 + BR-A7: При >= 2 проигранных спорах за 90 дней продавец помечается is_risky = 1.

USE [MarketplaceDB];
GO

CREATE OR ALTER PROCEDURE dbo.sp_ResolveReturnDispute
    @dispute_id         BIGINT,
    @moderator_id       BIGINT,
    @resolution         NVARCHAR(30),   -- 'resolved_buyer' или 'resolved_seller'
    @resolution_comment NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @role_code      NVARCHAR(30);
    DECLARE @current_status NVARCHAR(30);
    DECLARE @return_id      BIGINT;
    DECLARE @seller_id      BIGINT;
    DECLARE @lost_disputes  INT;
    DECLARE @return_code    NVARCHAR(10);

    IF @resolution NOT IN (N'resolved_buyer', N'resolved_seller')
        THROW 50060, N'Недопустимое решение арбитража. Используйте ''resolved_buyer'' или ''resolved_seller''.', 1;

    -- Проверяем полномочия пользователя по BR-C4
    SELECT @role_code = r.role_code
    FROM dbo.users AS u
    INNER JOIN dbo.roles AS r ON r.role_id = u.role_id
    WHERE u.user_id = @moderator_id;

    IF @role_code IS NULL OR @role_code <> N'moderator'
        THROW 50061, N'Нарушение BR-C4: разрешать арбитражные споры может только менеджер по модерации.', 1;

    BEGIN TRY
        BEGIN TRANSACTION;

        SELECT
            @current_status = d.status,
            @return_id      = d.return_id
        FROM dbo.disputes AS d WITH (UPDLOCK, HOLDLOCK)
        WHERE d.dispute_id = @dispute_id;

        IF @current_status IS NULL
            THROW 50062, N'Арбитражный спор не найден.', 1;

        IF @current_status <> N'open'
            THROW 50063, N'Спор уже закрыт и не может быть изменен повторно.', 1;

        -- Генерируем 7-значный код возврата для ПВЗ (1000000..9999999) при решении в пользу покупателя
        SET @return_code = CAST(1000000 + (ABS(CHECKSUM(NEWID())) % 9000000) AS NVARCHAR(10));

        -- 1. Фиксируем решение арбитража в таблице disputes
        UPDATE dbo.disputes
        SET moderator_id       = @moderator_id,
            status             = @resolution,
            resolution_comment = @resolution_comment,
            resolved_at        = SYSDATETIMEOFFSET()
        WHERE dispute_id = @dispute_id;

        -- 2. Переводим связанную заявку на возврат в целевой статус:
        -- при решении в пользу покупателя -> approved_for_pvz + 7-значный pvz_return_code
        UPDATE dbo.return_requests
        SET status          = CASE
                                  WHEN @resolution = N'resolved_buyer' THEN N'approved_for_pvz'
                                  ELSE N'closed_rejected'
                              END,
            pvz_return_code = CASE
                                  WHEN @resolution = N'resolved_buyer'
                                  THEN ISNULL(pvz_return_code, @return_code)
                                  ELSE pvz_return_code
                              END
        WHERE return_id = @return_id;

        -- 3. Проверяем правило BR-I4 (2+ проигранных спора за 90 дней -> is_risky = 1)
        IF @resolution = N'resolved_buyer'
        BEGIN
            SELECT @seller_id = p.seller_id
            FROM dbo.return_requests AS rr
            INNER JOIN dbo.order_items AS oi ON oi.order_item_id = rr.order_item_id
            INNER JOIN dbo.products    AS p  ON p.product_id     = oi.product_id
            WHERE rr.return_id = @return_id;

            IF @seller_id IS NOT NULL
            BEGIN
                SELECT @lost_disputes = COUNT(*)
                FROM dbo.disputes AS d
                INNER JOIN dbo.return_requests AS rr ON rr.return_id     = d.return_id
                INNER JOIN dbo.order_items     AS oi ON oi.order_item_id = rr.order_item_id
                INNER JOIN dbo.products        AS p  ON p.product_id     = oi.product_id
                WHERE p.seller_id = @seller_id
                  AND d.status = N'resolved_buyer'
                  AND d.resolved_at >= DATEADD(DAY, -90, SYSDATETIMEOFFSET());

                IF @lost_disputes >= 2
                BEGIN
                    UPDATE dbo.seller_profiles
                    SET is_risky = 1
                    WHERE seller_id = @seller_id;
                END;
            END;
        END;

        COMMIT TRANSACTION;

        SELECT
            d.dispute_id,
            d.return_id,
            d.status             AS dispute_status,
            d.resolution_comment,
            d.resolved_at,
            rr.status            AS return_status,
            rr.pvz_return_code   AS pvz_return_code
        FROM dbo.disputes AS d
        INNER JOIN dbo.return_requests AS rr ON rr.return_id = d.return_id
        WHERE d.dispute_id = @dispute_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
