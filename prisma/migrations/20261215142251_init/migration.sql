BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[roles] (
    [role_id] SMALLINT NOT NULL IDENTITY(1,1),
    [role_code] NVARCHAR(30) NOT NULL,
    [role_name] NVARCHAR(100) NOT NULL,
    CONSTRAINT [roles_pkey] PRIMARY KEY CLUSTERED ([role_id]),
    CONSTRAINT [roles_role_code_key] UNIQUE NONCLUSTERED ([role_code])
);

-- CreateTable
CREATE TABLE [dbo].[users] (
    [user_id] BIGINT NOT NULL IDENTITY(1,1),
    [role_id] SMALLINT NOT NULL,
    [assigned_pvz_id] INT,
    [email] NVARCHAR(255) NOT NULL,
    [phone] NVARCHAR(20),
    [full_name] NVARCHAR(150) NOT NULL,
    [password_hash] NVARCHAR(255) NOT NULL,
    [is_active] BIT NOT NULL CONSTRAINT [users_is_active_df] DEFAULT 1,
    [pd_consent_at] DATETIMEOFFSET NOT NULL CONSTRAINT [users_pd_consent_at_df] DEFAULT CURRENT_TIMESTAMP,
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [users_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [users_pkey] PRIMARY KEY CLUSTERED ([user_id]),
    CONSTRAINT [users_email_key] UNIQUE NONCLUSTERED ([email])
);

-- CreateTable
CREATE TABLE [dbo].[seller_profiles] (
    [seller_id] BIGINT NOT NULL IDENTITY(1,1),
    [user_id] BIGINT NOT NULL,
    [tax_status] NVARCHAR(20) NOT NULL,
    [inn] NVARCHAR(12) NOT NULL,
    [legal_name] NVARCHAR(255) NOT NULL,
    [payout_requisites] NVARCHAR(max) NOT NULL,
    [verification_status] NVARCHAR(30) NOT NULL CONSTRAINT [seller_profiles_verification_status_df] DEFAULT 'pending',
    [is_risky] BIT NOT NULL CONSTRAINT [seller_profiles_is_risky_df] DEFAULT 0,
    [rating] DECIMAL(2,1) NOT NULL CONSTRAINT [seller_profiles_rating_df] DEFAULT 0.0,
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [seller_profiles_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [seller_profiles_pkey] PRIMARY KEY CLUSTERED ([seller_id]),
    CONSTRAINT [seller_profiles_inn_key] UNIQUE NONCLUSTERED ([inn])
);

-- CreateTable
CREATE TABLE [dbo].[onboarding_applications] (
    [application_id] BIGINT NOT NULL IDENTITY(1,1),
    [user_id] BIGINT NOT NULL,
    [moderator_id] BIGINT,
    [tax_status] NVARCHAR(20) NOT NULL,
    [inn] NVARCHAR(12) NOT NULL,
    [legal_name] NVARCHAR(255) NOT NULL,
    [payout_requisites] NVARCHAR(max) NOT NULL,
    [documents_url] NVARCHAR(500),
    [declarations_json] NVARCHAR(max) NOT NULL,
    [gov_checks_json] NVARCHAR(max),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [onboarding_applications_status_df] DEFAULT 'in_review',
    [decision_reason] NVARCHAR(max),
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [onboarding_applications_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [decided_at] DATETIMEOFFSET,
    CONSTRAINT [onboarding_applications_pkey] PRIMARY KEY CLUSTERED ([application_id])
);

-- CreateTable
CREATE TABLE [dbo].[categories] (
    [category_id] INT NOT NULL IDENTITY(1,1),
    [parent_id] INT,
    [category_name] NVARCHAR(150) NOT NULL,
    [is_leaf] BIT NOT NULL CONSTRAINT [categories_is_leaf_df] DEFAULT 0,
    [commission_rate] DECIMAL(5,2) NOT NULL,
    CONSTRAINT [categories_pkey] PRIMARY KEY CLUSTERED ([category_id])
);

-- CreateTable
CREATE TABLE [dbo].[products] (
    [product_id] BIGINT NOT NULL IDENTITY(1,1),
    [seller_id] BIGINT NOT NULL,
    [category_id] INT NOT NULL,
    [sku_code] NVARCHAR(64) NOT NULL,
    [title] NVARCHAR(255) NOT NULL,
    [description] NVARCHAR(max) NOT NULL,
    [attributes_json] NVARCHAR(max) NOT NULL CONSTRAINT [products_attributes_json_df] DEFAULT '{}',
    [image_url] NVARCHAR(500),
    [price] DECIMAL(12,2) NOT NULL,
    [moderation_status] NVARCHAR(30) NOT NULL CONSTRAINT [products_moderation_status_df] DEFAULT 'pending_moderation',
    [moderation_comment] NVARCHAR(max),
    [rating] DECIMAL(2,1) NOT NULL CONSTRAINT [products_rating_df] DEFAULT 0.0,
    [updated_at] DATETIMEOFFSET NOT NULL CONSTRAINT [products_updated_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [products_pkey] PRIMARY KEY CLUSTERED ([product_id])
);

-- CreateTable
CREATE TABLE [dbo].[storage_cells] (
    [cell_id] INT NOT NULL IDENTITY(1,1),
    [zone] NVARCHAR(10) NOT NULL,
    [rack] NVARCHAR(10) NOT NULL,
    [shelf] NVARCHAR(10) NOT NULL,
    [bin] NVARCHAR(10) NOT NULL,
    [is_active] BIT NOT NULL CONSTRAINT [storage_cells_is_active_df] DEFAULT 1,
    CONSTRAINT [storage_cells_pkey] PRIMARY KEY CLUSTERED ([cell_id]),
    CONSTRAINT [storage_cells_zone_rack_shelf_bin_key] UNIQUE NONCLUSTERED ([zone],[rack],[shelf],[bin])
);

-- CreateTable
CREATE TABLE [dbo].[inventory] (
    [inventory_id] BIGINT NOT NULL IDENTITY(1,1),
    [product_id] BIGINT NOT NULL,
    [cell_id] INT NOT NULL,
    [quantity] INT NOT NULL,
    [reserved_quantity] INT NOT NULL CONSTRAINT [inventory_reserved_quantity_df] DEFAULT 0,
    [updated_at] DATETIMEOFFSET NOT NULL CONSTRAINT [inventory_updated_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [inventory_pkey] PRIMARY KEY CLUSTERED ([inventory_id]),
    CONSTRAINT [inventory_product_id_cell_id_key] UNIQUE NONCLUSTERED ([product_id],[cell_id])
);

-- CreateTable
CREATE TABLE [dbo].[pickup_points] (
    [pvz_id] INT NOT NULL IDENTITY(1,1),
    [pvz_code] NVARCHAR(20) NOT NULL,
    [city] NVARCHAR(100) NOT NULL,
    [address] NVARCHAR(300) NOT NULL,
    [work_hours] NVARCHAR(150) NOT NULL,
    [storage_days] SMALLINT NOT NULL CONSTRAINT [pickup_points_storage_days_df] DEFAULT 7,
    [is_active] BIT NOT NULL CONSTRAINT [pickup_points_is_active_df] DEFAULT 1,
    CONSTRAINT [pickup_points_pkey] PRIMARY KEY CLUSTERED ([pvz_id]),
    CONSTRAINT [pickup_points_pvz_code_key] UNIQUE NONCLUSTERED ([pvz_code])
);

-- CreateTable
CREATE TABLE [dbo].[shipments] (
    [shipment_id] BIGINT NOT NULL IDENTITY(1,1),
    [order_id] BIGINT NOT NULL,
    [operator_id] BIGINT,
    [pvz_worker_id] BIGINT,
    [tracking_number] NVARCHAR(64),
    [direction] NVARCHAR(20) NOT NULL CONSTRAINT [shipments_direction_df] DEFAULT 'forward',
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [shipments_status_df] DEFAULT 'picking',
    [shipped_at] DATETIMEOFFSET,
    [arrived_pvz_at] DATETIMEOFFSET,
    CONSTRAINT [shipments_pkey] PRIMARY KEY CLUSTERED ([shipment_id])
);

-- CreateTable
CREATE TABLE [dbo].[orders] (
    [order_id] BIGINT NOT NULL IDENTITY(1,1),
    [order_number] NVARCHAR(20) NOT NULL,
    [buyer_id] BIGINT NOT NULL,
    [pvz_id] INT NOT NULL,
    [status] NVARCHAR(50) NOT NULL,
    [payment_method] NVARCHAR(30) NOT NULL CONSTRAINT [orders_payment_method_df] DEFAULT 'online_escrow',
    [delivery_fee] DECIMAL(10,2) NOT NULL CONSTRAINT [orders_delivery_fee_df] DEFAULT 0.00,
    [discount_amount] DECIMAL(12,2) NOT NULL CONSTRAINT [orders_discount_amount_df] DEFAULT 0.00,
    [total_amount] DECIMAL(12,2) NOT NULL,
    [offer_accepted_at] DATETIMEOFFSET NOT NULL CONSTRAINT [orders_offer_accepted_at_df] DEFAULT CURRENT_TIMESTAMP,
    [pickup_code] NVARCHAR(6),
    [pickup_code_used] BIT NOT NULL CONSTRAINT [orders_pickup_code_used_df] DEFAULT 0,
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [orders_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [issued_at] DATETIMEOFFSET,
    CONSTRAINT [orders_pkey] PRIMARY KEY CLUSTERED ([order_id]),
    CONSTRAINT [orders_order_number_key] UNIQUE NONCLUSTERED ([order_number])
);

-- CreateTable
CREATE TABLE [dbo].[order_items] (
    [order_item_id] BIGINT NOT NULL IDENTITY(1,1),
    [order_id] BIGINT NOT NULL,
    [product_id] BIGINT NOT NULL,
    [cell_id] INT,
    [quantity] INT NOT NULL,
    [unit_price] DECIMAL(12,2) NOT NULL,
    [commission_rate] DECIMAL(5,2) NOT NULL,
    [item_status] NVARCHAR(30) NOT NULL CONSTRAINT [order_items_item_status_df] DEFAULT 'active',
    CONSTRAINT [order_items_pkey] PRIMARY KEY CLUSTERED ([order_item_id])
);

-- CreateTable
CREATE TABLE [dbo].[payments] (
    [payment_id] BIGINT NOT NULL IDENTITY(1,1),
    [order_id] BIGINT NOT NULL,
    [gateway_name] NVARCHAR(50) NOT NULL CONSTRAINT [payments_gateway_name_df] DEFAULT 'mock_yukassa',
    [external_tx_id] NVARCHAR(128) NOT NULL,
    [operation_type] NVARCHAR(20) NOT NULL,
    [amount] DECIMAL(12,2) NOT NULL,
    [commission_amount] DECIMAL(12,2) NOT NULL CONSTRAINT [payments_commission_amount_df] DEFAULT 0.00,
    [escrow_status] NVARCHAR(30) NOT NULL,
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [payments_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [payments_pkey] PRIMARY KEY CLUSTERED ([payment_id]),
    CONSTRAINT [payments_external_tx_id_key] UNIQUE NONCLUSTERED ([external_tx_id])
);

-- CreateTable
CREATE TABLE [dbo].[return_requests] (
    [return_id] BIGINT NOT NULL IDENTITY(1,1),
    [order_id] BIGINT NOT NULL,
    [order_item_id] BIGINT NOT NULL,
    [buyer_id] BIGINT NOT NULL,
    [inspector_id] BIGINT,
    [reason] NVARCHAR(50) NOT NULL,
    [buyer_comment] NVARCHAR(1000),
    [photo_url] NVARCHAR(max),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [return_requests_status_df] DEFAULT 'created',
    [seller_decision] NVARCHAR(20),
    [seller_reject_reason] NVARCHAR(1000),
    [inspection_result] NVARCHAR(30),
    [refund_amount] DECIMAL(12,2),
    [created_at] DATETIMEOFFSET NOT NULL CONSTRAINT [return_requests_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [return_requests_pkey] PRIMARY KEY CLUSTERED ([return_id])
);

-- CreateTable
CREATE TABLE [dbo].[disputes] (
    [dispute_id] BIGINT NOT NULL IDENTITY(1,1),
    [return_id] BIGINT NOT NULL,
    [opened_by] BIGINT NOT NULL,
    [moderator_id] BIGINT,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [disputes_status_df] DEFAULT 'open',
    [resolution_comment] NVARCHAR(max),
    [opened_at] DATETIMEOFFSET NOT NULL CONSTRAINT [disputes_opened_at_df] DEFAULT CURRENT_TIMESTAMP,
    [resolved_at] DATETIMEOFFSET,
    CONSTRAINT [disputes_pkey] PRIMARY KEY CLUSTERED ([dispute_id]),
    CONSTRAINT [disputes_return_id_key] UNIQUE NONCLUSTERED ([return_id])
);

-- AddForeignKey
ALTER TABLE [dbo].[users] ADD CONSTRAINT [users_role_id_fkey] FOREIGN KEY ([role_id]) REFERENCES [dbo].[roles]([role_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[users] ADD CONSTRAINT [users_assigned_pvz_id_fkey] FOREIGN KEY ([assigned_pvz_id]) REFERENCES [dbo].[pickup_points]([pvz_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[seller_profiles] ADD CONSTRAINT [seller_profiles_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[onboarding_applications] ADD CONSTRAINT [onboarding_applications_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[onboarding_applications] ADD CONSTRAINT [onboarding_applications_moderator_id_fkey] FOREIGN KEY ([moderator_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[categories] ADD CONSTRAINT [categories_parent_id_fkey] FOREIGN KEY ([parent_id]) REFERENCES [dbo].[categories]([category_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[products] ADD CONSTRAINT [products_seller_id_fkey] FOREIGN KEY ([seller_id]) REFERENCES [dbo].[seller_profiles]([seller_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[products] ADD CONSTRAINT [products_category_id_fkey] FOREIGN KEY ([category_id]) REFERENCES [dbo].[categories]([category_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[inventory] ADD CONSTRAINT [inventory_product_id_fkey] FOREIGN KEY ([product_id]) REFERENCES [dbo].[products]([product_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[inventory] ADD CONSTRAINT [inventory_cell_id_fkey] FOREIGN KEY ([cell_id]) REFERENCES [dbo].[storage_cells]([cell_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[shipments] ADD CONSTRAINT [shipments_order_id_fkey] FOREIGN KEY ([order_id]) REFERENCES [dbo].[orders]([order_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[shipments] ADD CONSTRAINT [shipments_operator_id_fkey] FOREIGN KEY ([operator_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[shipments] ADD CONSTRAINT [shipments_pvz_worker_id_fkey] FOREIGN KEY ([pvz_worker_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[orders] ADD CONSTRAINT [orders_buyer_id_fkey] FOREIGN KEY ([buyer_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[orders] ADD CONSTRAINT [orders_pvz_id_fkey] FOREIGN KEY ([pvz_id]) REFERENCES [dbo].[pickup_points]([pvz_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[order_items] ADD CONSTRAINT [order_items_order_id_fkey] FOREIGN KEY ([order_id]) REFERENCES [dbo].[orders]([order_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[order_items] ADD CONSTRAINT [order_items_product_id_fkey] FOREIGN KEY ([product_id]) REFERENCES [dbo].[products]([product_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[order_items] ADD CONSTRAINT [order_items_cell_id_fkey] FOREIGN KEY ([cell_id]) REFERENCES [dbo].[storage_cells]([cell_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[payments] ADD CONSTRAINT [payments_order_id_fkey] FOREIGN KEY ([order_id]) REFERENCES [dbo].[orders]([order_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[return_requests] ADD CONSTRAINT [return_requests_order_id_fkey] FOREIGN KEY ([order_id]) REFERENCES [dbo].[orders]([order_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[return_requests] ADD CONSTRAINT [return_requests_order_item_id_fkey] FOREIGN KEY ([order_item_id]) REFERENCES [dbo].[order_items]([order_item_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[return_requests] ADD CONSTRAINT [return_requests_buyer_id_fkey] FOREIGN KEY ([buyer_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[return_requests] ADD CONSTRAINT [return_requests_inspector_id_fkey] FOREIGN KEY ([inspector_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[disputes] ADD CONSTRAINT [disputes_return_id_fkey] FOREIGN KEY ([return_id]) REFERENCES [dbo].[return_requests]([return_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[disputes] ADD CONSTRAINT [disputes_opened_by_fkey] FOREIGN KEY ([opened_by]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[disputes] ADD CONSTRAINT [disputes_moderator_id_fkey] FOREIGN KEY ([moderator_id]) REFERENCES [dbo].[users]([user_id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
