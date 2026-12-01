LOCK TABLE orders, quotes, products, settings, jobs, stock_purchases, stock_mappings,
    inventory, inventory_batches, inventory_replacements, integrations IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM orders WHERE kind = 'purchase' AND status NOT IN ('completed','refunded','cancelled'))
       OR EXISTS (SELECT 1 FROM jobs WHERE NOT done)
       OR EXISTS (SELECT 1 FROM stock_purchases WHERE state NOT IN ('received','rejected'))
       OR EXISTS (SELECT 1 FROM inventory_replacements WHERE state <> 'completed') THEN
        RAISE EXCEPTION 'Misebako cutover blocked: reconcile outstanding purchases, refunds and fulfillment jobs using the previous release';
    END IF;
    IF EXISTS (SELECT 1 FROM inventory WHERE status <> 'consumed')
       AND current_setting('store.archived_legacy_assets', true) IS DISTINCT FROM 'yes' THEN
        RAISE EXCEPTION 'Unspent legacy assets remain. Export them and verify an encrypted backup before acknowledging the archive; see docs/database.md';
    END IF;
END $$;

UPDATE quotes SET status = 'expired', expires_at = LEAST(expires_at, now())
    WHERE NOT EXISTS (SELECT 1 FROM orders WHERE quote_id = quotes.id);
UPDATE roles SET permissions = permissions - 'products:write' WHERE permissions ? 'products:write';
UPDATE settings SET body = body - 'manualInventoryRelease' - 'upgradePricing'
    WHERE body ?| ARRAY['manualInventoryRelease','upgradePricing'];

ALTER TABLE quotes
    DROP COLUMN inventory_id, DROP COLUMN aicdk_integration_id,
    DROP COLUMN preflight_token, DROP COLUMN preflight_expires_at,
    ADD COLUMN upstream_quote_id text UNIQUE,
    ADD COLUMN upstream_price_request_id text UNIQUE,
    ADD COLUMN upstream_origin text,
    DROP CONSTRAINT quotes_amount_check,
    ADD CONSTRAINT quotes_amount_check CHECK (amount > 0 OR (amount = 0 AND status IN ('pending','expired','declined')));
ALTER TABLE orders
    DROP COLUMN aicdk_integration_id, DROP COLUMN redemption_id, DROP COLUMN redemption_version,
    DROP COLUMN fulfillment_attempt, DROP COLUMN fulfillment_resolution, DROP COLUMN refill_history,
    ADD COLUMN upstream_order_id text UNIQUE;
ALTER TABLE products
    DROP CONSTRAINT products_plan_check, DROP CONSTRAINT products_price_check,
    DROP CONSTRAINT products_pricing_mode_check, DROP COLUMN pricing,
    ADD COLUMN quote_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD CONSTRAINT products_price_check CHECK (price BETWEEN 0 AND 100000000);
UPDATE products SET enabled = false,
    pricing_mode = CASE WHEN pricing_mode = 'markup' THEN 'input' ELSE pricing_mode END;
ALTER TABLE products ADD CONSTRAINT products_pricing_mode_check CHECK (pricing_mode IN ('fixed','input'));

DROP TABLE stock_purchases, stock_mappings, inventory_replacements, inventory, inventory_batches;
DELETE FROM integrations WHERE provider IN ('dujiao-next','aicdk');
