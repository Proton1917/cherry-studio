ALTER TABLE `topic` ADD `model_id` text;
--> statement-breakpoint
UPDATE topic
SET model_id = coalesce(
  (
    SELECT recorded.model_id
    FROM (
      SELECT coalesce(
        message.model_id,
        CASE
          WHEN length(json_extract(message.message_snapshot, '$.model.provider')) > 0
            AND length(json_extract(message.message_snapshot, '$.model.id')) > 0
            AND instr(json_extract(message.message_snapshot, '$.model.id'), '#') = 0
            AND instr(json_extract(message.message_snapshot, '$.model.id'), '?') = 0
          THEN json_extract(message.message_snapshot, '$.model.provider') || '::' ||
               json_extract(message.message_snapshot, '$.model.id')
        END
      ) AS model_id, message.created_at, message.id
      FROM message
      WHERE message.topic_id = topic.id
        AND message.role = 'assistant'
        AND message.status IN ('success', 'paused')
        AND message.deleted_at IS NULL
        AND json_extract(message.data, '$.modelSelection') IS NOT 'explicit'
    ) AS recorded
    WHERE recorded.model_id IS NOT NULL
    ORDER BY recorded.created_at DESC, recorded.id DESC
    LIMIT 1
  ),
  (SELECT model_id FROM assistant WHERE assistant.id = topic.assistant_id AND assistant.deleted_at IS NULL),
  (
    SELECT user_model.id
    FROM preference
    JOIN user_model ON user_model.id = json_extract(preference.value, '$')
    WHERE preference.scope = 'default' AND preference.key = 'chat.default_model_id'
  )
);
