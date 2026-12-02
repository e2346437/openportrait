ALTER TABLE `household` ADD `kind` text DEFAULT 'family' NOT NULL;--> statement-breakpoint
ALTER TABLE `household` ADD `email` text;--> statement-breakpoint
ALTER TABLE `household` ADD `phone` text;--> statement-breakpoint
ALTER TABLE `household` ADD `address_line1` text;--> statement-breakpoint
ALTER TABLE `household` ADD `address_line2` text;--> statement-breakpoint
ALTER TABLE `household` ADD `city` text;--> statement-breakpoint
ALTER TABLE `household` ADD `region` text;--> statement-breakpoint
ALTER TABLE `household` ADD `postal_code` text;--> statement-breakpoint
ALTER TABLE `household` ADD `country` text;--> statement-breakpoint
ALTER TABLE `household` ADD `notes` text;--> statement-breakpoint
ALTER TABLE `shoot` ADD `household_id` text;