CREATE TABLE `proven_positions` (
  `position_key` text PRIMARY KEY NOT NULL,
  `size` integer NOT NULL,
  `turn` integer NOT NULL,
  `board` text NOT NULL,
  `pieces` integer NOT NULL,
  `outcome` integer NOT NULL,
  `best` integer,
  `verified` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX `proven_size_pieces` ON `proven_positions` (`size`, `pieces`);
