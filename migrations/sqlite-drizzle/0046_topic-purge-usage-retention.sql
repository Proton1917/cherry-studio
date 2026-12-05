CREATE TABLE `ai_usage_daily_rollup` (
	`day` text NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`currency` text NOT NULL,
	`request_count` integer NOT NULL,
	`estimated_request_count` integer NOT NULL,
	`unpriced_request_count` integer NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`total_tokens` integer NOT NULL,
	`reasoning_tokens` integer NOT NULL,
	`no_cache_tokens` integer NOT NULL,
	`cache_read_tokens` integer NOT NULL,
	`cache_write_tokens` integer NOT NULL,
	`image_count` integer NOT NULL,
	`reported_cost` real NOT NULL,
	`computed_cost` real NOT NULL,
	PRIMARY KEY(`day`, `provider_id`, `model_id`, `currency`)
);
--> statement-breakpoint
CREATE TABLE `topic_purge_pending` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `ai_usage_record` ADD `chat_topic_id` text;
--> statement-breakpoint
UPDATE `ai_usage_record`
SET `chat_topic_id` = `message`.`topic_id`
FROM `message`
WHERE `ai_usage_record`.`message_kind` = 'chat' AND `ai_usage_record`.`message_id` = `message`.`id`;
--> statement-breakpoint
CREATE INDEX `ai_usage_record_chat_topic_idx` ON `ai_usage_record` (`chat_topic_id`) WHERE "ai_usage_record"."chat_topic_id" IS NOT NULL;
--> statement-breakpoint
CREATE VIEW `ai_usage_metrics` AS 
  SELECT NULL AS day, created_at, provider_id, provider_name, model_id,
    source_type, source_id, source_name, source_icon,
    api_key_id, api_key_label, api_key_masked, api_key_attribution, auth_method,
    cost_currency, cost, 1 AS record_count, request_count,
    CASE WHEN record_kind = 'legacy-aggregate' THEN request_count ELSE 0 END AS estimated_request_count,
    CASE WHEN cost IS NULL THEN request_count ELSE 0 END AS unpriced_request_count,
    input_tokens, output_tokens,
    coalesce(total_tokens, coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) AS total_tokens,
    no_cache_tokens, cache_read_tokens, cache_write_tokens
  FROM "ai_usage_record"
  UNION ALL
  SELECT day, NULL, nullif(provider_id, ''), NULL, nullif(model_id, ''),
    NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, 'unknown', NULL,
    nullif(currency, ''), reported_cost + computed_cost, 0, request_count,
    estimated_request_count, unpriced_request_count,
    input_tokens, output_tokens, total_tokens, no_cache_tokens, cache_read_tokens, cache_write_tokens
  FROM "ai_usage_daily_rollup"
;
