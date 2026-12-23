-- Файл: database/sql-scripts/triggers/trg_onboarding_sync_seller_profile.sql
-- Объект: Триггер AFTER UPDATE на таблице dbo.onboarding_applications
-- Бизнес-правило: FEAT13, BR-C1 (при одобрении заявки 'approved' автоматически
-- создается или обновляется верифицированный профиль юрлица/ИП
-- в seller_profiles без изменения users.role_id, а также новому
-- юрлицу автоматически выделяется до 6 свободных складских ячеек).

USE [MarketplaceDB];
GO

CREATE OR ALTER TRIGGER dbo.trg_onboarding_sync_seller_profile
ON dbo.onboarding_applications
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- Срабатываем только при изменении столбца status
    IF NOT UPDATE(status)
        RETURN;

    -- 1. Обновляем уже существующие профили продавцов с совпадающим ИНН
    UPDATE sp
    SET sp.tax_status          = i.tax_status,
        sp.legal_name          = i.legal_name,
        sp.payout_requisites   = i.payout_requisites,
        sp.verification_status = N'verified'
    FROM dbo.seller_profiles AS sp
    INNER JOIN inserted AS i ON sp.inn = i.inn
    INNER JOIN deleted  AS d ON i.application_id = d.application_id
    WHERE i.status = N'approved'
      AND d.status <> N'approved';

    -- 2. Создаем новые профили юрлиц/ИП для одобренных заявок,
    -- чей ИНН еще отсутствует в таблице seller_profiles
    DECLARE @new_sellers TABLE (seller_id BIGINT);

    INSERT INTO dbo.seller_profiles (
        user_id,
        tax_status,
        inn,
        legal_name,
        payout_requisites,
        verification_status,
        is_risky,
        rating,
        created_at
    )
    OUTPUT INSERTED.seller_id INTO @new_sellers (seller_id)
    SELECT
        i.user_id,
        i.tax_status,
        i.inn,
        i.legal_name,
        i.payout_requisites,
        N'verified',
        0,
        0.0,
        SYSDATETIMEOFFSET()
    FROM inserted AS i
    INNER JOIN deleted AS d ON i.application_id = d.application_id
    WHERE i.status = N'approved'
      AND d.status <> N'approved'
      AND NOT EXISTS (
          SELECT 1
          FROM dbo.seller_profiles AS sp
          WHERE sp.inn = i.inn
      );

    -- 3. Выделяем каждому новому верифицированному юрлицу 6 свободных складских ячеек
    DECLARE @sid BIGINT;
    DECLARE cur_new_sellers CURSOR LOCAL FAST_FORWARD FOR
        SELECT seller_id FROM @new_sellers;

    OPEN cur_new_sellers;
    FETCH NEXT FROM cur_new_sellers INTO @sid;

    WHILE @@FETCH_STATUS = 0
    BEGIN
        UPDATE TOP (6) dbo.storage_cells
        SET seller_id = @sid
        WHERE seller_id IS NULL
          AND is_active = 1;

        FETCH NEXT FROM cur_new_sellers INTO @sid;
    END;

    CLOSE cur_new_sellers;
    DEALLOCATE cur_new_sellers;
END;
GO
