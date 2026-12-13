-- File attachments stored in TeraBox; D1 keeps metadata only.

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,

    room_id TEXT NOT NULL,

    message_id TEXT NOT NULL UNIQUE,

    uploader_id TEXT,

    file_name TEXT NOT NULL,

    mime_type TEXT NOT NULL,

    size_bytes INTEGER NOT NULL
        CHECK (size_bytes > 0),

    remote_path TEXT NOT NULL,

    remote_fs_id TEXT NOT NULL,

    created_at INTEGER NOT NULL,

    FOREIGN KEY (room_id)
        REFERENCES rooms(id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_room
ON attachments (room_id);
