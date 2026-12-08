-- Orders module schema. Money columns are integers in minor units (NFR-15); rates are basis points.

-- ---------------------------------------------------------------------------------------------
-- Existing shop data (PDF §6). The Orders module reads it and changes only stock, the customer
-- counters and coupon reservations.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE customers (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  -- Not constrained: customer data belongs to another module. The Orders module rejects an
  -- unsupported country or currency when an order is created (BR-4, AC-4-3).
  delivery_country text NOT NULL,
  order_currency text NOT NULL,
  completed_orders_count integer NOT NULL DEFAULT 0 CHECK (completed_orders_count >= 0),
  abandoned_orders_count integer NOT NULL DEFAULT 0 CHECK (abandoned_orders_count >= 0)
);

-- OQ-3: emails are matched without regard to case.
CREATE UNIQUE INDEX customers_email_key ON customers (lower(email));

CREATE TABLE products (
  id text PRIMARY KEY,
  name text NOT NULL,
  short_description text NOT NULL,
  in_stock integer NOT NULL,
  allow_selling_when_out_of_stock boolean NOT NULL,
  category text CHECK (category IN ('furniture', 'electronics')),
  -- Ex-VAT prices; NULL = not sold in that currency (PDF §6.2).
  price_gbp_minor bigint CHECK (price_gbp_minor >= 0),
  price_eur_minor bigint CHECK (price_eur_minor >= 0),
  -- A3: stock may go negative only when selling out of stock is allowed.
  CONSTRAINT products_no_oversell CHECK (allow_selling_when_out_of_stock OR in_stock >= 0)
);

-- Coupons, normalised out of customer.discountCoupons (PDF §6.1). Codes are not unique across
-- customers, so a coupon is identified by (customer, code) (N2).
CREATE TABLE coupons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers (id),
  code text NOT NULL,
  expired boolean NOT NULL,
  -- discountPercentage × 100: 15% = 1500, 12.5% = 1250 (P6).
  discount_bp integer NOT NULL CHECK (discount_bp > 0 AND discount_bp <= 10000),
  category text CHECK (category IN ('furniture', 'electronics')),
  -- A6: available -> reserved (order created) -> used (order paid);
  --     reserved -> available (order expired).
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'reserved', 'used')),
  -- The order that holds (reserved or used) the coupon.
  order_id uuid,
  CONSTRAINT coupons_state_matches_order CHECK ((state = 'available') = (order_id IS NULL))
);

CREATE UNIQUE INDEX coupons_customer_code_key ON coupons (customer_id, lower(code));

-- ---------------------------------------------------------------------------------------------
-- Orders module
-- ---------------------------------------------------------------------------------------------

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id text NOT NULL REFERENCES customers (id),
  currency text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
  delivery_country text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
  -- Copied at creation (A8, P5).
  vat_rate_bp integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  -- Coupon snapshot: the terms that priced this order.
  coupon_id bigint REFERENCES coupons (id),
  coupon_code text,
  coupon_discount_bp integer,
  coupon_category text,
  subtotal_minor bigint NOT NULL,
  discount_total_minor bigint NOT NULL,
  taxable_total_minor bigint NOT NULL,
  vat_total_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  payment_status text NOT NULL,
  order_status text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  -- Section 6.1: the two statuses always form one of these pairs.
  CONSTRAINT orders_status_pair CHECK (
    (payment_status, order_status) IN (
      ('pending', 'awaiting_payment'),
      ('paid', 'confirmed'),
      ('refund_pending', 'confirmed'),
      ('refunded', 'refunded'),
      ('expired', 'cancelled')
    )
  ),
  CONSTRAINT orders_coupon_snapshot CHECK (
    (coupon_id IS NULL) = (coupon_code IS NULL)
    AND (coupon_id IS NULL) = (coupon_discount_bp IS NULL)
  ),
  CONSTRAINT orders_totals CHECK (
    taxable_total_minor = subtotal_minor - discount_total_minor
    AND total_minor = taxable_total_minor + vat_total_minor
  ),
  CONSTRAINT orders_expires_after_creation CHECK (expires_at > created_at)
);

-- AC-14-1: a customer's orders, newest first.
CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC);
-- Expiry sweeper (worker): pending orders by deadline.
CREATE INDEX orders_pending_expires_idx ON orders (expires_at) WHERE payment_status = 'pending';

ALTER TABLE coupons
  ADD CONSTRAINT coupons_order_fk FOREIGN KEY (order_id) REFERENCES orders (id);

-- One row per order line, with the price snapshot (P5).
CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders (id),
  line_no integer NOT NULL,
  product_id text NOT NULL REFERENCES products (id),
  product_name text NOT NULL,
  product_category text,
  unit_price_minor bigint NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  subtotal_minor bigint NOT NULL,
  discount_minor bigint NOT NULL,
  taxable_minor bigint NOT NULL,
  vat_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  PRIMARY KEY (order_id, line_no),
  -- OQ-2: one line per product.
  UNIQUE (order_id, product_id)
);

CREATE TABLE payment_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders (id),
  outcome text NOT NULL CHECK (outcome IN ('success', 'failed')),
  created_at timestamptz NOT NULL
);

CREATE INDEX payment_attempts_order_idx ON payment_attempts (order_id, id);
-- NFR-10: at most one successful payment per order.
CREATE UNIQUE INDEX payment_attempts_one_success_key
  ON payment_attempts (order_id) WHERE outcome = 'success';

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- R8: at most one refund per order.
  order_id uuid NOT NULL UNIQUE REFERENCES orders (id),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  completed_at timestamptz
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders (id),
  type text NOT NULL CHECK (type IN ('order_confirmation')),
  recipient text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  sent_at timestamptz,
  -- AC-10-4: one confirmation per order.
  UNIQUE (order_id, type)
);

-- Transactional outbox: written in the same transaction as the state change.
CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('ORDER_CREATED', 'PAYMENT_SUCCEEDED', 'REFUND_REQUESTED')),
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  published_at timestamptz
);

-- The relay (worker) reads unpublished events, oldest first.
CREATE INDEX outbox_events_unpublished_idx
  ON outbox_events (created_at) WHERE published_at IS NULL;
