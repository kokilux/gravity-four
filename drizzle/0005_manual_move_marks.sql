CREATE TABLE `manual_move_marks` (
  `position_key` text NOT NULL,
  `column` integer NOT NULL,
  `mark` text NOT NULL,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`position_key`, `column`)
);
