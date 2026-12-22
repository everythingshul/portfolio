-- Remembers the Stripe customer a card is saved under. Run once; fails harmlessly if the column already exists.
ALTER TABLE customers ADD COLUMN stripe_customer_id TEXT NOT NULL DEFAULT '';
