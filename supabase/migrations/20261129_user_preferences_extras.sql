-- MyBible · optional: sync reader volume and reader background across devices.
-- Safe to run more than once. Adds two nullable columns; no existing rows are changed.
-- Until this runs, the app keeps these two settings on each device and still syncs
-- theme, font size, UI scale, audio speed and reading position as before.

alter table public.user_preferences
  add column if not exists audio_volume numeric
    check (audio_volume is null or audio_volume in (0.75, 1, 1.5, 2)),
  add column if not exists reader_background text
    check (reader_background is null or reader_background in ('current', 'white', 'dark', 'gray'));

-- Existing RLS policies on user_preferences (own row only) already cover new columns.
