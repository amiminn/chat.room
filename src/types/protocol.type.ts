export type RoomSummary = {
  code: string;
  lastActivityAt: number;
};

export type RoomInfo = {
  id: string;
  code: string;
  private: boolean;
  createdAt: number;
  lastActivityAt: number;
};

export type ChatMessagePayload = {
  id: string;
  clientMessageId?: string;
  roomId: string;
  sender: {
    id: string | null;
    displayName: string;
  };
  message: string;
  createdAt: number;
};

export type ClientEvent =
  | { type: "chat.send"; payload: { clientMessageId?: string; message: string } }
  | { type: "typing.start" }
  | { type: "typing.stop" }
  | { type: "ping" };

export type ServerEvent =
  | {
      type: "room.ready";
      payload: {
        room: { code: string; private: boolean };
        self: { id: string; displayName: string };
        onlineCount: number;
      };
    }
  | { type: "chat.message"; payload: ChatMessagePayload }
  | { type: "presence.update"; payload: { onlineCount: number } }
  | {
      type: "typing.update";
      payload: { users: Array<{ id: string; displayName: string }> };
    }
  | { type: "error"; payload: { code: string; message: string } }
  | { type: "pong" };

export type SocketAttachment = {
  guestId: string;
  displayName: string;
  roomId: string;
  connectedAt: number;
  typing: boolean;
  rateWindowStartedAt: number;
  rateMessageCount: number;
};

export const MAX_MESSAGE_LENGTH = 2000;
