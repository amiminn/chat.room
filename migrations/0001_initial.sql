-- Amiminn Room initial schema

CREATE TABLE IF NOT EXISTS guest_users (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,

    code TEXT NOT NULL
        COLLATE NOCASE
        UNIQUE,

    is_private INTEGER NOT NULL DEFAULT 0
        CHECK (is_private IN (0, 1)),

    created_by_guest_id TEXT,

    created_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,

    message_count INTEGER NOT NULL DEFAULT 0,

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'closed')),

    FOREIGN KEY (created_by_guest_id)
        REFERENCES guest_users(id)
        ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,

    room_id TEXT NOT NULL,

    sender_id TEXT,

    sender_name TEXT NOT NULL,

    body TEXT NOT NULL
        CHECK (
            length(body) >= 1
            AND length(body) <= 2000
        ),

    created_at INTEGER NOT NULL,

    FOREIGN KEY (room_id)
        REFERENCES rooms(id)
        ON DELETE CASCADE,

    FOREIGN KEY (sender_id)
        REFERENCES guest_users(id)
        ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_public_activity
ON rooms (
    is_private,
    status,
    last_activity_at DESC
);

CREATE INDEX IF NOT EXISTS idx_messages_room_created
ON messages (
    room_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_guest_users_last_seen
ON guest_users (
    last_seen_at DESC
);
