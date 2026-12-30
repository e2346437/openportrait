CREATE TABLE `shoot_one_page` (
	`shoot_id` text PRIMARY KEY NOT NULL,
	`client_token` text,
	`team_token` text,
	`client_sections` text,
	`team_sections` text,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`shoot_id`) REFERENCES `shoot`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shoot_one_page_client_idx` ON `shoot_one_page` (`client_token`);--> statement-breakpoint
CREATE UNIQUE INDEX `shoot_one_page_team_idx` ON `shoot_one_page` (`team_token`);