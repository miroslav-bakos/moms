INSERT INTO channel_state (channel, enabled, cursor)
VALUES ('stripe', false, now() - interval '90 days')
ON CONFLICT (channel) DO NOTHING;

ALTER TABLE marketplace_order_appearance
  DROP CONSTRAINT marketplace_order_appearance_channel_check;
ALTER TABLE marketplace_order_appearance
  ADD CONSTRAINT marketplace_order_appearance_channel_check
  CHECK (channel IN ('etsy','shopify','amazon','sashe','stripe','manual','other'));
INSERT INTO marketplace_order_appearance(channel) VALUES ('stripe') ON CONFLICT DO NOTHING;
