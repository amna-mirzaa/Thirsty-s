-- Default store settings and denominations from the product brief.
-- The owner can change all of these later from the Settings screen.

insert into public.store_settings (id) values (true)
on conflict (id) do nothing;

insert into public.ticket_types (price_cents, default_ticket_count) values
  (5000, 20),   -- $50
  (3000, 30),   -- $30
  (2500, 30),   -- $25
  (2000, 30),   -- $20
  (1000, 50),   -- $10
  (500, 60),    -- $5
  (300, 100),   -- $3
  (200, 100),   -- $2
  (100, 200)    -- $1
on conflict (price_cents) do nothing;
