-- Metadata that used to be modelled as R2 key layouts.
--
-- Both tables are queried, counted, grouped, and deleted by relation. Keeping
-- them beside posts makes those operations complete and lets post deletion use
-- foreign-key cascades instead of scanning an object prefix.

CREATE TABLE post_topics (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  topic   TEXT NOT NULL,
  PRIMARY KEY (post_id, topic)
);

-- Topic pages and the directory both start from the topic name. `post_id` is
-- an inverted timestamp, so this index also yields newest-first pagination.
CREATE INDEX post_topics_topic ON post_topics (topic, post_id);

-- One row per person per post. The primary key is the moderation invariant:
-- reporting repeatedly cannot move a post any closer to the auto-hide gate.
CREATE TABLE reports (
  post_id     TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  reporter_id TEXT NOT NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (post_id, reporter_id)
);

-- Account deletion also needs the inverse direction: reports made by the
-- account on posts that remain.
CREATE INDEX reports_reporter ON reports (reporter_id);
