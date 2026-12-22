-- The random invoice/quote number customers see (the consecutive `number` stays private). Run once; fails harmlessly if the column already exists.
ALTER TABLE invoices ADD COLUMN public_number TEXT NOT NULL DEFAULT '';
