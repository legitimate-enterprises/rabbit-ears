-- Who a movie, show or channel is for: adults, everyone or kids. NULL
-- leaves a movie or show to its rating and a channel to adults. It takes
-- over from kids_content, which could not say "kids may watch, and adults
-- hiding kids' content still see it": a channel marked for kids becomes
-- everyone's; a movie or show marked kids' content becomes kids'; one marked
-- not kids' content becomes everyone's where its rating alone would make it
-- kids' content, and goes back to its rating otherwise.

ALTER TABLE item ADD COLUMN audience TEXT CHECK (audience IN ('adults','everyone','kids'));

UPDATE item SET audience = CASE
    WHEN kind = 'channel' THEN CASE WHEN kids_content = 1 THEN 'everyone' END
    WHEN kids_content = 1 THEN 'kids'
    WHEN kind = 'movie' AND (SELECT m.content_rating FROM item_shown m WHERE m.item_id = item.id) IN ('G') THEN 'everyone'
    WHEN kind = 'show' AND (SELECT m.content_rating FROM item_shown m WHERE m.item_id = item.id) IN ('TV-Y','TV-Y7','TV-G') THEN 'everyone'
  END
  WHERE kids_content IS NOT NULL AND kind IN ('movie','show','channel');

ALTER TABLE item DROP COLUMN kids_content;
