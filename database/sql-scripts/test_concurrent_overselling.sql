-- Файл: database/sql-scripts/test_concurrent_overselling.sql
-- Назначение: Демонстрационный тест защиты от перепродажи последнего остатка (overselling, SM-1 / RI-1)
-- для одновременного запуска в двух вкладках SSMS при защите курсового проекта.
-- Безопасность: Обе сессии завершаются командой ROLLBACK TRANSACTION и не изменяют реальные данные в БД.
--
-- Порядок демонстрации преподавателю:
-- 1. Откройте две отдельные вкладки запросов в SSMS, подключённые к базе MarketplaceDB.
-- 2. В первой вкладке выполните блок «СЕССИЯ 1 (Покупатель 1)» (он будет удерживать блокировку 8 секунд).
-- 3. Пока Сессия 1 ждёт (WAITFOR DELAY), немедленно запустите блок «СЕССИЯ 2 (Покупатель 2)» во второй вкладке.
-- 4. Наблюдайте, как Сессия 2 ожидает освобождения блокировки, а затем получает отказ при попытке
--    зарезервировать товар сверх доступного остатка, и как триггер trg_inventory_prevent_negative_available
--    блокирует уход (quantity - reserved_quantity) в минус.

-- СЕССИЯ 1 (Вкладка 1 SSMS — Покупатель 1)
-- Скопируйте и выполните этот блок в первой вкладке SSMS.

USE [MarketplaceDB];
GO

SET NOCOUNT ON;
SET XACT_ABORT ON;

BEGIN TRANSACTION;

-- Выбираем первую активную складскую запись и временно моделируем остаток 1 шт. (0 в резерве)
DECLARE @test_inventory_id BIGINT;
SELECT TOP (1) @test_inventory_id = inventory_id
FROM dbo.inventory WITH (UPDLOCK, HOLDLOCK)
ORDER BY inventory_id ASC;

UPDATE dbo.inventory
SET quantity = 1, reserved_quantity = 0
WHERE inventory_id = @test_inventory_id;

PRINT N'[Сессия 1] Исходное состояние моделирования: остаток = 1, резерв = 0, доступно = 1.';

-- Покупатель 1 оформляет заказ и пессимистически блокирует строку (UPDLOCK, HOLDLOCK)
DECLARE @avail_1 INT;
SELECT @avail_1 = quantity - reserved_quantity
FROM dbo.inventory WITH (UPDLOCK, HOLDLOCK)
WHERE inventory_id = @test_inventory_id;

IF @avail_1 >= 1
BEGIN
    UPDATE dbo.inventory
    SET reserved_quantity = reserved_quantity + 1
    WHERE inventory_id = @test_inventory_id;

    PRINT N'[Сессия 1] Покупатель 1 успешно зарезервировал последнюю 1 шт. Доступно: 0.';
END

-- Удерживаем транзакцию 8 секунд, чтобы успеть запустить Сессию 2 во второй вкладке SSMS
PRINT N'[Сессия 1] Ожидание 8 секунд (запустите Сессию 2 во второй вкладке)...';
WAITFOR DELAY '00:00:08';

-- Демонстрируем прямое срабатывание триггера trg_inventory_prevent_negative_available при попытке перепродажи
BEGIN TRY
    PRINT N'[Сессия 1] Проверка триггера: попытка зарезервировать ещё 1 шт. сверх остатка...';
    UPDATE dbo.inventory
    SET reserved_quantity = reserved_quantity + 1
    WHERE inventory_id = @test_inventory_id;
END TRY
BEGIN CATCH
    PRINT N'[Сессия 1] Сработал защитный триггер СУБД: ' + ERROR_MESSAGE();
END CATCH;

-- Откатываем демонстрационную транзакцию, чтобы исходные данные в MarketplaceDB не изменились
IF @@TRANCOUNT > 0
    ROLLBACK TRANSACTION;

PRINT N'[Сессия 1] ROLLBACK TRANSACTION выполнен. Реальные данные в БД не изменены.';
GO


-- СЕССИЯ 2 (Вкладка 2 SSMS — Покупатель 2)
-- Скопируйте и запустите этот блок во второй вкладке SSMS, пока выполняется Сессия 1.

USE [MarketplaceDB];
GO

SET NOCOUNT ON;

BEGIN TRANSACTION;

DECLARE @test_inventory_id BIGINT;
SELECT TOP (1) @test_inventory_id = inventory_id
FROM dbo.inventory
ORDER BY inventory_id ASC;

PRINT N'[Сессия 2] Покупатель 2 пытается зарезервировать тот же товар (ожидает блокировку Сессии 1)...';

-- При чтении с UPDLOCK, HOLDLOCK Сессия 2 ждёт завершения транзакции Сессии 1
DECLARE @avail_2 INT;
SELECT @avail_2 = quantity - reserved_quantity
FROM dbo.inventory WITH (UPDLOCK, HOLDLOCK)
WHERE inventory_id = @test_inventory_id;

PRINT N'[Сессия 2] Блокировка получена. Текущий доступный остаток: ' + CAST(@avail_2 AS NVARCHAR(10));

-- Прямая проверка защиты триггером trg_inventory_prevent_negative_available при попытке зарезервировать сверх остатка
BEGIN TRY
    PRINT N'[Сессия 2] Попытка зарезервировать количество сверх остатка (quantity + 1)...';
    UPDATE dbo.inventory
    SET reserved_quantity = quantity + 1
    WHERE inventory_id = @test_inventory_id;
END TRY
BEGIN CATCH
    PRINT N'[Сессия 2] Отказ СУБД (перепродажа заблокирована): ' + ERROR_MESSAGE();
END CATCH;

-- Безопасный откат транзакции Сессии 2
IF @@TRANCOUNT > 0
    ROLLBACK TRANSACTION;

PRINT N'[Сессия 2] ROLLBACK TRANSACTION выполнен. Реальные данные в БД не изменены.';
GO
