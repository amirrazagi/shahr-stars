-- Fix the typo «ری‌اشکن» → «ری‌اکشن» in the reactions category name and text.
-- Safe to run more than once: REPLACE only changes rows that still contain the typo.
UPDATE categories
SET name = REPLACE(name, 'ری‌اشکن', 'ری‌اکشن'),
    description = REPLACE(description, 'ری‌اشکن', 'ری‌اکشن')
WHERE name LIKE '%ری‌اشکن%' OR description LIKE '%ری‌اشکن%';

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('reaction_name_v8_applied', '1', strftime('%s','now'));
