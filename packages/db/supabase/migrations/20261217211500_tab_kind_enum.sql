-- Takeaway and delivery orders, part 1: the order kind enum. A new enum value
-- type goes in its own migration, before its first use (CLAUDE.md rule 13).
create type tab_kind as enum ('dine_in', 'takeaway', 'delivery');
