-- Kitchen tickets, step 1: the print-station enum, in its own migration before
-- first use (CLAUDE.md rule 13). A menu category prints at one station.

create type print_station as enum ('kitchen', 'bar');
