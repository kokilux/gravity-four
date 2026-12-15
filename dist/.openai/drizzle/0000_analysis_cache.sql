CREATE TABLE `analysis_cache` (
  `position_key` text PRIMARY KEY NOT NULL,
  `result` text NOT NULL,
  `requested_depth` integer NOT NULL,
  `budget` integer NOT NULL,
  `rank` integer NOT NULL,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
