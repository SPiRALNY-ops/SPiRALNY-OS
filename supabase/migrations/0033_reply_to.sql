-- Where replies to an email go (its Reply-To), when that isn't simply the address it's from: the
-- agreement and W-9 go back to info@ and support@ both (Spiral NY, 2026-12-16). Null: replies go to From.
alter table spiral.messages add column if not exists reply_to text[];
