-- Файл: database/sql-scripts/04_replication.sql
-- Назначение: Настройка транзакционной репликации MS SQL Server (Раздел 4 ПЗ)
-- из оперативной БД MarketplaceDB в аналитическую БД
-- MarketplaceAnalyticsDB на сервере DESKTOP-ROT6B41.
-- Предусловия:
-- 1. На сервере DESKTOP-ROT6B41 настроен распространитель (база distr)
-- и запущена служба SQL Server Agent.
-- 2. В MarketplaceDB уже развернуты таблицы (выполнена миграция Prisma).

-- 1. Создание аналитической базы-подписчика и включение публикации на MarketplaceDB
USE [master];
GO

IF DB_ID(N'MarketplaceAnalyticsDB') IS NULL
    CREATE DATABASE [MarketplaceAnalyticsDB];
GO

EXEC sp_replicationdboption
    @dbname  = N'MarketplaceDB',
    @optname = N'publish',
    @value   = N'true';
GO

-- 2. Создание транзакционной публикации и агента моментальных снимков
USE [MarketplaceDB];
GO

EXEC sp_addpublication
    @publication     = N'Pub_MarketplaceDB_Analytics',
    @repl_freq       = N'continuous',
    @allow_sync_tran = N'true';
GO

EXEC sp_addpublication_snapshot
    @publication    = N'Pub_MarketplaceDB_Analytics',
    @frequency_type = 1; -- Однократный/ручной запуск агента моментальных снимков
GO

-- 3. Добавление 5 реплицируемых таблиц (статей) для аналитики продаж и комиссий.
-- Параметр @schema_option = 0x000000000803509F переносит структуру таблиц,
-- первичные ключи и индексы, но НЕ копирует внешние ключи (FOREIGN KEY)
-- на нереплицируемые таблицы (users, seller_profiles, pickup_points),
-- что исключает ошибки целостности при развертывании снимка в MarketplaceAnalyticsDB.
-- Параметр @identityrangemanagementoption = N'manual' отключает автоматическое
-- управление диапазонами IDENTITY на подписчике (подписчик работает только на чтение).

EXEC sp_addarticle
    @publication                   = N'Pub_MarketplaceDB_Analytics',
    @article                       = N'categories',
    @source_owner                  = N'dbo',
    @source_object                 = N'categories',
    @type                          = N'logbased',
    @schema_option                 = 0x000000000803509F,
    @identityrangemanagementoption = N'manual';
GO

EXEC sp_addarticle
    @publication                   = N'Pub_MarketplaceDB_Analytics',
    @article                       = N'products',
    @source_owner                  = N'dbo',
    @source_object                 = N'products',
    @type                          = N'logbased',
    @schema_option                 = 0x000000000803509F,
    @identityrangemanagementoption = N'manual';
GO

EXEC sp_addarticle
    @publication                   = N'Pub_MarketplaceDB_Analytics',
    @article                       = N'orders',
    @source_owner                  = N'dbo',
    @source_object                 = N'orders',
    @type                          = N'logbased',
    @schema_option                 = 0x000000000803509F,
    @identityrangemanagementoption = N'manual';
GO

EXEC sp_addarticle
    @publication                   = N'Pub_MarketplaceDB_Analytics',
    @article                       = N'order_items',
    @source_owner                  = N'dbo',
    @source_object                 = N'order_items',
    @type                          = N'logbased',
    @schema_option                 = 0x000000000803509F,
    @identityrangemanagementoption = N'manual';
GO

EXEC sp_addarticle
    @publication                   = N'Pub_MarketplaceDB_Analytics',
    @article                       = N'payments',
    @source_owner                  = N'dbo',
    @source_object                 = N'payments',
    @type                          = N'logbased',
    @schema_option                 = 0x000000000803509F,
    @identityrangemanagementoption = N'manual';
GO

-- 4. Активация публикации, настройка push-подписки на MarketplaceAnalyticsDB
-- и запуск агента моментальных снимков для первичной синхронизации
EXEC sp_changepublication
    @publication = N'Pub_MarketplaceDB_Analytics',
    @property    = N'status',
    @value       = N'active';
GO

EXEC sp_addsubscription
    @publication       = N'Pub_MarketplaceDB_Analytics',
    @subscriber        = N'DESKTOP-ROT6B41',
    @destination_db    = N'MarketplaceAnalyticsDB',
    @subscription_type = N'Push',
    @article           = N'all';
GO

EXEC sp_addpushsubscription_agent
    @publication              = N'Pub_MarketplaceDB_Analytics',
    @subscriber               = N'DESKTOP-ROT6B41',
    @subscriber_db            = N'MarketplaceAnalyticsDB',
    @subscriber_security_mode = 1; -- Встроенная проверка подлинности Windows
GO

EXEC sp_startpublication_snapshot
    @publication = N'Pub_MarketplaceDB_Analytics';
GO

-- Проверочные запросы (выполнить через 15–20 секунд после запуска снимка):
-- SELECT name FROM MarketplaceAnalyticsDB.sys.tables ORDER BY name;
-- SELECT COUNT(*) AS replicated_orders FROM MarketplaceAnalyticsDB.dbo.orders;
