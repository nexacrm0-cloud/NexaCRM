-- Products without variants could not be linked to a quote/invoice line, so
-- issuing an invoice never touched their stock. All columns are nullable:
-- existing rows stay valid and nothing is rewritten.
ALTER TABLE "quote_items" ADD COLUMN "productId" TEXT;
ALTER TABLE "invoice_items" ADD COLUMN "productId" TEXT;

-- Stock before/after each movement. NULL on movements recorded before this
-- migration (the value cannot be reconstructed reliably).
ALTER TABLE "stock_movements" ADD COLUMN "previousStock" INTEGER;
ALTER TABLE "stock_movements" ADD COLUMN "newStock" INTEGER;

CREATE INDEX "quote_items_productId_idx" ON "quote_items"("productId");
CREATE INDEX "invoice_items_productId_idx" ON "invoice_items"("productId");

ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
