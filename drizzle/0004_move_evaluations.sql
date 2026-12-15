CREATE TABLE `move_evaluations` (
  `position_key` text NOT NULL,
  `column` integer NOT NULL,
  `result` text NOT NULL,
  `depth` integer NOT NULL,
  `proven` integer NOT NULL,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`position_key`, `column`)
);
