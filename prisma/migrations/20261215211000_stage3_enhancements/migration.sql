BEGIN TRY

BEGIN TRAN;

-- 1. Привязка складских ячеек к юрлицам продавцов (storage_cells.seller_id)
ALTER TABLE [dbo].[storage_cells] ADD [seller_id] BIGINT;

-- 2. 7-значный код возврата для приемки в ПВЗ (return_requests.pvz_return_code)
ALTER TABLE [dbo].[return_requests] ADD [pvz_return_code] NVARCHAR(10);

-- 3. Таблица постоянной корзины покупателя в БД (cart_items)
CREATE TABLE [dbo].[cart_items] (
    [cart_item_id] BIGINT NOT NULL IDENTITY(1,1),
    [user_id] BIGINT NOT NULL,
    [product_id] BIGINT NOT NULL,
    [quantity] INT NOT NULL CONSTRAINT [cart_items_quantity_df] DEFAULT 1,
    [updated_at] DATETIMEOFFSET NOT NULL CONSTRAINT [cart_items_updated_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [cart_items_pkey] PRIMARY KEY CLUSTERED ([cart_item_id]),
    CONSTRAINT [cart_items_user_id_product_id_key] UNIQUE NONCLUSTERED ([user_id],[product_id])
);

-- 4. Уникальный фильтруемый индекс на номер телефона пользователя (исключает дубликаты непустых номеров)
CREATE UNIQUE NONCLUSTERED INDEX [users_phone_key]
    ON [dbo].[users]([phone])
    WHERE [phone] IS NOT NULL;

-- 5. Внешние ключи для cart_items и storage_cells.seller_id
ALTER TABLE [dbo].[cart_items] ADD CONSTRAINT [cart_items_user_id_fkey]
    FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE [dbo].[cart_items] ADD CONSTRAINT [cart_items_product_id_fkey]
    FOREIGN KEY ([product_id]) REFERENCES [dbo].[products]([product_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE [dbo].[storage_cells] ADD CONSTRAINT [storage_cells_seller_id_fkey]
    FOREIGN KEY ([seller_id]) REFERENCES [dbo].[seller_profiles]([seller_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
