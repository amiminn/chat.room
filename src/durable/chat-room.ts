import { DurableObject } from "cloudflare:workers";
import { persistMessage } from "../services/room.service";
import { isTeraBoxConfigured } from "../services/terabox.service";
import type { Env } from "../types/env.type";
import {
  DEFAULT_ATTACHMENT_MAX_BYTES,
  MAX_MESSAGE_LENGTH,
  type ChatMessagePayload,
  type ClientEvent,
  type ServerEvent,
  type SocketAttachment,
} from "../types/protocol.type";

const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 15;

const serialize = (event: ServerEvent) => JSON.stringify(event);

export class ChatRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;

    if (request.method === "GET" && pathname === "/status") {
      return Response.json({ onlineCount: this.activeSockets().length });
    }

    if (request.method === "POST" && pathname === "/message") {
      // Internal: the Worker persisted an attachment message and asks us to fan it out.
      const payload = (await request.json()) as ChatMessagePayload;

      this.broadcast({ type: "chat.message", payload });

      return new Response(null, { status: 204 });
    }

    if (request.method === "DELETE" && pathname === "/room") {
      for (const socket of this.activeSockets()) {
        try {
          socket.close(4004, "Room deleted");
        } catch {
          // Runtime removes sockets that close during cleanup.
        }
      }

      await this.ctx.storage.deleteAll();

      return new Response(null, { status: 204 });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const guestId = request.headers.get("X-Room-Guest-Id");
    const displayName = request.headers.get("X-Room-Guest-Name");
    const roomId = request.headers.get("X-Room-Id");
    const roomCode = request.headers.get("X-Room-Code");
    const roomPrivate = request.headers.get("X-Room-Private") === "1";

    if (!guestId || !displayName || !roomId || !roomCode) {
      return new Response("Missing connection metadata", { status: 400 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);

    const attachment: SocketAttachment = {
      guestId,
      displayName,
      roomId,
      connectedAt: Date.now(),
      typing: false,
      rateWindowStartedAt: 0,
      rateMessageCount: 0,
    };

    server.serializeAttachment(attachment);

    const onlineCount = this.activeSockets().length;

    server.send(
      serialize({
        type: "room.ready",
        payload: {
          room: { code: roomCode, private: roomPrivate },
          self: { id: guestId, displayName },
          onlineCount,
          attachments: {
            enabled: isTeraBoxConfigured(this.env),
            maxBytes:
              Number(this.env.ATTACHMENT_MAX_BYTES) > 0
                ? Number(this.env.ATTACHMENT_MAX_BYTES)
                : DEFAULT_ATTACHMENT_MAX_BYTES,
          },
        },
      }),
    );

    this.broadcast(
      { type: "presence.update", payload: { onlineCount } },
      server,
    );
    this.broadcastTyping();

    console.log(
      JSON.stringify({ event: "ws.connected", roomId, onlineCount }),
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const attachment = this.getAttachment(ws);

    if (!attachment) {
      ws.close(1008, "Missing session");
      return;
    }

    const event = this.parseEvent(raw);

    if (!event) {
      this.sendError(ws, "INVALID_EVENT", "Unsupported or malformed event.");
      return;
    }

    switch (event.type) {
      case "ping":
        ws.send(serialize({ type: "pong" }));
        return;
      case "typing.start":
        this.setTyping(ws, attachment, true);
        return;
      case "typing.stop":
        this.setTyping(ws, attachment, false);
        return;
      case "chat.send":
        await this.handleChatSend(ws, attachment, event);
        return;
    }
  }

  async webSocketClose(ws: WebSocket) {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: WebSocket) {
    const attachment = this.getAttachment(ws);
    const remaining = this.activeSockets(ws);
    const presence = serialize({
      type: "presence.update",
      payload: { onlineCount: remaining.length },
    });

    for (const socket of remaining) {
      try {
        socket.send(presence);
      } catch {
        // Runtime removes sockets that close during broadcast.
      }
    }

    this.broadcastTyping(ws);

    console.log(
      JSON.stringify({
        event: "ws.disconnected",
        roomId: attachment?.roomId ?? null,
        onlineCount: remaining.length,
      }),
    );
  }

  private async handleChatSend(
    ws: WebSocket,
    attachment: SocketAttachment,
    event: Extract<ClientEvent, { type: "chat.send" }>,
  ) {
    const message = event.payload.message.trim();

    if (!message) {
      this.sendError(ws, "EMPTY_MESSAGE", "Message cannot be empty.");
      return;
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
      this.sendError(ws, "MESSAGE_TOO_LONG", "Message is too long.");
      return;
    }

    if (!this.allowMessage(ws, attachment)) {
      this.sendError(ws, "RATE_LIMITED", "You are sending messages too fast.");
      return;
    }

    const clientMessageId = event.payload.clientMessageId?.slice(0, 64);
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    try {
      await persistMessage(this.env.DB, {
        id,
        roomId: attachment.roomId,
        senderId: attachment.guestId,
        senderName: attachment.displayName,
        body: message,
        createdAt,
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "message.persist_failed",
          roomId: attachment.roomId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      this.sendError(ws, "PERSIST_FAILED", "Message could not be saved. Try again.");
      return;
    }

    this.setTyping(ws, attachment, false);

    this.broadcast({
      type: "chat.message",
      payload: {
        id,
        clientMessageId,
        roomId: attachment.roomId,
        sender: { id: attachment.guestId, displayName: attachment.displayName },
        message,
        createdAt,
      },
    });
  }

  private allowMessage(ws: WebSocket, attachment: SocketAttachment) {
    const now = Date.now();

    if (now - attachment.rateWindowStartedAt >= RATE_WINDOW_MS) {
      attachment.rateWindowStartedAt = now;
      attachment.rateMessageCount = 1;
      ws.serializeAttachment(attachment);
      return true;
    }

    attachment.rateMessageCount += 1;
    ws.serializeAttachment(attachment);

    return attachment.rateMessageCount <= RATE_MAX_MESSAGES;
  }

  private setTyping(
    ws: WebSocket,
    attachment: SocketAttachment,
    typing: boolean,
  ) {
    if (attachment.typing === typing) return;

    attachment.typing = typing;
    ws.serializeAttachment(attachment);
    this.broadcastTyping();
  }

  private broadcastTyping(exclude?: WebSocket) {
    const users: Array<{ id: string; displayName: string }> = [];
    const seenGuestIds = new Set<string>();

    for (const socket of this.activeSockets(exclude)) {
      const attachment = this.getAttachment(socket);

      if (!attachment?.typing || seenGuestIds.has(attachment.guestId)) {
        continue;
      }

      seenGuestIds.add(attachment.guestId);
      users.push({
        id: attachment.guestId,
        displayName: attachment.displayName,
      });
    }

    this.broadcast({ type: "typing.update", payload: { users } }, exclude);
  }

  private activeSockets(exclude?: WebSocket) {
    return this.ctx
      .getWebSockets()
      .filter(
        (socket) => socket !== exclude && socket.readyState === WebSocket.OPEN,
      );
  }

  private broadcast(event: ServerEvent, exclude?: WebSocket) {
    const payload = serialize(event);

    for (const socket of this.activeSockets(exclude)) {
      try {
        socket.send(payload);
      } catch {
        // Runtime removes sockets that close during broadcast.
      }
    }
  }

  private sendError(ws: WebSocket, code: string, message: string) {
    try {
      ws.send(serialize({ type: "error", payload: { code, message } }));
    } catch {
      // Socket closed before error delivery.
    }
  }

  private getAttachment(ws: WebSocket): SocketAttachment | null {
    try {
      const attachment = ws.deserializeAttachment() as Partial<SocketAttachment> | null;

      if (
        !attachment ||
        typeof attachment.guestId !== "string" ||
        typeof attachment.displayName !== "string" ||
        typeof attachment.roomId !== "string"
      ) {
        return null;
      }

      return {
        guestId: attachment.guestId,
        displayName: attachment.displayName,
        roomId: attachment.roomId,
        connectedAt: attachment.connectedAt ?? Date.now(),
        typing: attachment.typing === true,
        rateWindowStartedAt: attachment.rateWindowStartedAt ?? 0,
        rateMessageCount: attachment.rateMessageCount ?? 0,
      };
    } catch {
      return null;
    }
  }

  private parseEvent(raw: string | ArrayBuffer): ClientEvent | null {
    if (typeof raw !== "string" || raw.length > 10_000) return null;

    let parsed: unknown;

    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }

    if (!parsed || typeof parsed !== "object") return null;

    const type = (parsed as { type?: unknown }).type;

    if (type === "ping" || type === "typing.start" || type === "typing.stop") {
      return { type } as ClientEvent;
    }

    if (type !== "chat.send") return null;

    const payload = (parsed as { payload?: unknown }).payload;

    if (!payload || typeof payload !== "object") return null;

    const message = (payload as { message?: unknown }).message;
    const clientMessageId = (payload as { clientMessageId?: unknown })
      .clientMessageId;

    if (typeof message !== "string") return null;
    if (
      clientMessageId !== undefined &&
      typeof clientMessageId !== "string"
    ) {
      return null;
    }

    return {
      type: "chat.send",
      payload: { clientMessageId, message },
    };
  }
}
