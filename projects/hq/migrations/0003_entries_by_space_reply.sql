CREATE INDEX entries_by_space_reply ON entries(space_id, post_id, published_at, created_at, seq)
WHERE trashed = 0 AND seq > 1;
