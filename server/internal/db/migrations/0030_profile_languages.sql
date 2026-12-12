-- Each profile's default audio and subtitle languages, codes as track
-- language holds them; NULL is blank, which picks tracks as before.

ALTER TABLE account ADD COLUMN audio_language TEXT CHECK (audio_language <> '');
ALTER TABLE account ADD COLUMN subtitle_language TEXT CHECK (subtitle_language <> '');
