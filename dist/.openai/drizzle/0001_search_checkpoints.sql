CREATE TABLE `analysis_checkpoints` (
  `position_key` text PRIMARY KEY NOT NULL,
  `depth` integer NOT NULL,
  `result` text NOT NULL,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
