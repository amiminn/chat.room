import { renderRoomPageLayout } from "./ui-html.service";

const roomScript = `
(() => {
  const config = JSON.parse(document.getElementById("room-config").textContent);
  const roomCode = config.roomCode;

  const scrollBox = document.querySelector("[data-message-scroll]");
  const list = document.querySelector("[data-message-list]");
  const emptyState = document.querySelector("[data-chat-empty]");
  const loadOlderButton = document.querySelector("[data-load-older]");
  const newMessagesButton = document.querySelector("[data-new-messages]");
  const connLabel = document.querySelector("[data-conn-label]");
  const connWrap = document.querySelector("[data-conn-wrap]");
  const onlineLabel = document.querySelector("[data-online-count]");
  const typingLine = document.querySelector("[data-typing-line]");
  const noticeBox = document.querySelector("[data-chat-notice]");
  const guestLabel = document.querySelector("[data-guest-label]");
  const composer = document.querySelector("[data-composer]");
  const textarea = document.querySelector("[data-composer-input]");
  const sendButton = document.querySelector("[data-composer-send]");
  const attachInput = document.querySelector("[data-attachment-input]");
  const attachButton = document.querySelector("[data-attachment-button]");
  const attachChip = document.querySelector("[data-attachment-chip]");
  const attachName = document.querySelector("[data-attachment-name]");
  const attachClear = document.querySelector("[data-attachment-clear]");

  const seenIds = new Set();
  let selfId = null;
  let socket = null;
  let closedByUser = false;
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let typingActive = false;
  let typingStopTimer = null;
  let noticeTimer = null;
  let historyLoading = false;
  let historyInitialized = false;
  let historyCursor = null;
  let pendingFile = null;
  let uploading = false;
  let attachmentLimit = 0;

  const timeFormatter = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const urlPattern = /https?:\\/\\/[^\\s<]+[^\\s<.,:;!?)]/g;

  const setConnState = (state, label) => {
    connWrap.dataset.connState = state;
    connLabel.textContent = label;
    sendButton.disabled = state !== "connected" || uploading;
  };

  const showNotice = (message) => {
    noticeBox.textContent = message;
    noticeBox.hidden = false;
    if (noticeTimer) window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      noticeBox.hidden = true;
    }, 5000);
  };

  const isNearBottom = () =>
    scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 90;

  const scrollToBottom = () => {
    scrollBox.scrollTop = scrollBox.scrollHeight;
    newMessagesButton.classList.remove("is-visible");
  };

  const compareMessage = (left, right) => {
    const timeDiff = Number(left.dataset.createdAt) - Number(right.dataset.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return left.dataset.messageId.localeCompare(right.dataset.messageId);
  };

  const insertChronologically = (item) => {
    for (const current of list.querySelectorAll(".message-item")) {
      if (compareMessage(item, current) < 0) {
        list.insertBefore(item, current);
        return;
      }
    }
    list.appendChild(item);
  };

  const appendLinkedText = (element, value) => {
    let lastIndex = 0;

    for (const match of value.matchAll(urlPattern)) {
      const url = match[0];
      const start = match.index ?? 0;

      if (start > lastIndex) {
        element.append(document.createTextNode(value.slice(lastIndex, start)));
      }

      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer nofollow";
      link.textContent = url;
      element.append(link);

      lastIndex = start + url.length;
    }

    if (lastIndex < value.length) {
      element.append(document.createTextNode(value.slice(lastIndex)));
    }
  };

  const inlineImages = ["image/png", "image/jpeg", "image/gif", "image/webp"];

  const formatSize = (bytes) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1048576).toFixed(1) + " MB";
  };

  const renderAttachment = (bubble, attachment) => {
    if (!attachment) return;

    if (inlineImages.includes(attachment.mimeType)) {
      const link = document.createElement("a");
      link.href = attachment.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer nofollow";
      const image = document.createElement("img");
      image.className = "attachment-image";
      image.src = attachment.url;
      image.alt = attachment.name;
      image.loading = "lazy";
      image.addEventListener("load", () => {
        if (isNearBottom()) scrollToBottom();
      });
      link.append(image);
      bubble.append(link);
      return;
    }

    const row = document.createElement("div");
    row.className = "attachment-file";
    const link = document.createElement("a");
    link.href = attachment.url;
    link.setAttribute("download", attachment.name);
    link.dataset.noRouter = "";
    link.textContent = attachment.name;
    const size = document.createElement("small");
    size.textContent = formatSize(attachment.size);
    row.append(link, size);
    bubble.append(row);
  };

  const renderMessage = (message, mode = "live") => {
    if (seenIds.has(message.id)) return false;
    seenIds.add(message.id);
    emptyState?.remove();

    const own = selfId !== null && message.sender.id === selfId;
    const wasNearBottom = isNearBottom();
    const item = document.createElement("article");
    item.className = own ? "message-item own" : "message-item";
    item.dataset.messageId = message.id;
    item.dataset.createdAt = String(message.createdAt);

    const author = document.createElement("p");
    author.className = "message-author";
    author.textContent = own ? "You" : message.sender.displayName;

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    renderAttachment(bubble, message.attachment);
    if (!message.attachment || message.message !== message.attachment.name) {
      appendLinkedText(bubble, message.message);
    }

    const time = document.createElement("p");
    time.className = "message-time";
    time.textContent = timeFormatter.format(new Date(message.createdAt));

    item.append(author, bubble, time);
    insertChronologically(item);

    if (mode === "live") {
      if (own || wasNearBottom) scrollToBottom();
      else newMessagesButton.classList.add("is-visible");
    }

    return true;
  };

  const renderTyping = (users) => {
    const others = users.filter((user) => user.id !== selfId);
    if (!others.length) {
      typingLine.textContent = "";
      return;
    }
    if (others.length === 1) {
      typingLine.textContent = others[0].displayName + " is typing\u2026";
      return;
    }
    typingLine.textContent =
      others[0].displayName +
      " and " +
      (others.length - 1) +
      " other" +
      (others.length > 2 ? "s" : "") +
      " are typing\u2026";
  };

  const syncHistory = async (older = false) => {
    if (historyLoading) return;
    if (older && !historyCursor) return;

    historyLoading = true;
    loadOlderButton.disabled = true;
    loadOlderButton.textContent = older ? "Loading\u2026" : "Syncing\u2026";
    const previousHeight = scrollBox.scrollHeight;
    const previousTop = scrollBox.scrollTop;

    try {
      const params = new URLSearchParams({ limit: "50" });
      if (older && historyCursor) {
        params.set("beforeCreatedAt", String(historyCursor.beforeCreatedAt));
        params.set("beforeId", historyCursor.beforeId);
      }
      const response = await fetch(
        "/api/rooms/" + encodeURIComponent(roomCode) + "/messages?" + params,
      );
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || "History could not be loaded.");
      }

      for (const message of result.data.messages) {
        renderMessage(message, "history");
      }

      if (!historyInitialized || older) {
        historyCursor = result.data.nextCursor;
        loadOlderButton.hidden = !result.data.hasMore;
      }

      if (older) {
        scrollBox.scrollTop = previousTop + (scrollBox.scrollHeight - previousHeight);
      } else if (!historyInitialized) {
        historyInitialized = true;
        scrollToBottom();
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "History could not be loaded.");
    } finally {
      historyLoading = false;
      loadOlderButton.disabled = false;
      loadOlderButton.textContent = "Load older messages";
    }
  };

  const handleServerEvent = (event) => {
    switch (event.type) {
      case "room.ready":
        selfId = event.payload.self.id;
        guestLabel.textContent = "You are " + event.payload.self.displayName;
        onlineLabel.textContent = event.payload.onlineCount + " online";
        attachmentLimit = event.payload.attachments.maxBytes;
        attachButton.hidden = !event.payload.attachments.enabled;
        setConnState("connected", "Connected");
        reconnectAttempt = 0;
        syncHistory();
        return;
      case "chat.message":
        renderMessage(event.payload);
        return;
      case "presence.update":
        onlineLabel.textContent = event.payload.onlineCount + " online";
        return;
      case "typing.update":
        renderTyping(event.payload.users);
        return;
      case "error":
        showNotice(event.payload.message || "Something went wrong.");
        return;
      case "pong":
        return;
    }
  };

  const ensureSession = async () => {
    const response = await fetch("/api/session", { credentials: "same-origin" });
    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error?.message || "Guest session could not be created.");
    }

    guestLabel.textContent = "You are " + result.data.displayName;
  };

  const scheduleReconnect = () => {
    if (closedByUser) return;
    const base = Math.min(1000 * Math.pow(2, reconnectAttempt), 30000);
    const delay = base + Math.random() * 400;
    reconnectAttempt += 1;
    setConnState("reconnecting", "Reconnecting\u2026");
    reconnectTimer = window.setTimeout(chatSocket.connect, delay);
  };

  const chatSocket = {
    async connect() {
      if (closedByUser) return;
      setConnState(
        reconnectAttempt > 0 ? "reconnecting" : "connecting",
        reconnectAttempt > 0 ? "Reconnecting\u2026" : "Connecting\u2026",
      );

      try {
        await ensureSession();
      } catch (error) {
        setConnState("offline", "Offline");
        showNotice(error instanceof Error ? error.message : "Guest session unavailable.");
        scheduleReconnect();
        return;
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(
        protocol +
          "//" +
          window.location.host +
          "/ws/rooms/" +
          encodeURIComponent(roomCode),
      );
      socket.addEventListener("message", (event) => {
        try {
          handleServerEvent(JSON.parse(event.data));
        } catch {
          showNotice("Received an invalid realtime event.");
        }
      });
      socket.addEventListener("close", (event) => {
        typingLine.textContent = "";
        if (event.reason) showNotice(event.reason);
        if (!closedByUser) scheduleReconnect();
      });
      socket.addEventListener("error", () => {
        setConnState("offline", "Offline");
      });
    },
    disconnect() {
      closedByUser = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (typingStopTimer) window.clearTimeout(typingStopTimer);
      if (noticeTimer) window.clearTimeout(noticeTimer);
      socket?.close();
    },
    send(event) {
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(event));
      return true;
    },
  };

  const stopTyping = () => {
    if (!typingActive) return;
    typingActive = false;
    chatSocket.send({ type: "typing.stop" });
  };

  const notifyTyping = () => {
    if (!typingActive) {
      typingActive = true;
      chatSocket.send({ type: "typing.start" });
    }
    if (typingStopTimer) window.clearTimeout(typingStopTimer);
    typingStopTimer = window.setTimeout(stopTyping, 1500);
  };

  const autosize = () => {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 140) + "px";
  };

  const setPendingFile = (file) => {
    pendingFile = file;
    attachChip.hidden = !file;
    attachName.textContent = file ? file.name + " (" + formatSize(file.size) + ")" : "";
    attachInput.value = "";
  };

  const sendAttachment = async () => {
    if (uploading || !pendingFile) return;
    const caption = textarea.value.trim();
    if (caption.length > 2000) {
      showNotice("Caption is too long (max 2000 characters).");
      return;
    }

    uploading = true;
    attachButton.disabled = true;
    sendButton.disabled = true;
    attachName.textContent = "Uploading " + pendingFile.name + "\u2026";

    try {
      const form = new FormData();
      form.append("file", pendingFile);
      if (caption) form.append("caption", caption);
      const response = await fetch(
        "/api/rooms/" + encodeURIComponent(roomCode) + "/attachments",
        { method: "POST", body: form, credentials: "same-origin" },
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.error?.message || "File could not be uploaded.");
      }
      renderMessage(result.data.message);
      textarea.value = "";
      autosize();
      stopTyping();
      setPendingFile(null);
    } catch (error) {
      attachName.textContent = pendingFile.name + " (" + formatSize(pendingFile.size) + ")";
      showNotice(error instanceof Error ? error.message : "File could not be uploaded.");
    } finally {
      uploading = false;
      attachButton.disabled = false;
      sendButton.disabled = !socket || socket.readyState !== WebSocket.OPEN;
    }
  };

  const sendMessage = () => {
    if (pendingFile) {
      sendAttachment();
      return;
    }
    const message = textarea.value.trim();
    if (!message) return;
    if (message.length > 2000) {
      showNotice("Message is too long (max 2000 characters).");
      return;
    }

    const delivered = chatSocket.send({
      type: "chat.send",
      payload: { clientMessageId: crypto.randomUUID(), message },
    });

    if (!delivered) {
      showNotice("Not connected yet. Message not sent.");
      return;
    }

    stopTyping();
    textarea.value = "";
    autosize();
    textarea.focus();
  };

  composer.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  textarea.addEventListener("input", () => {
    autosize();
    if (textarea.value.trim()) notifyTyping();
    else stopTyping();
  });

  scrollBox.addEventListener("scroll", () => {
    if (isNearBottom()) newMessagesButton.classList.remove("is-visible");
  });

  attachButton.addEventListener("click", () => attachInput.click());
  attachClear.addEventListener("click", () => {
    if (!uploading) setPendingFile(null);
  });
  const selectFile = (file) => {
    if (!file) return;
    if (uploading) {
      showNotice("Wait for the current upload to finish.");
      return;
    }
    if (file.size <= 0) {
      showNotice("File is empty (or a folder was dropped).");
      setPendingFile(null);
      return;
    }
    if (attachmentLimit && file.size > attachmentLimit) {
      showNotice("File is too large (max " + formatSize(attachmentLimit) + ").");
      setPendingFile(null);
      return;
    }
    setPendingFile(file);
    textarea.focus();
  };

  attachInput.addEventListener("change", () => {
    selectFile(attachInput.files && attachInput.files[0]);
  });

  const chatCard = document.querySelector(".chat-card");
  let dragDepth = 0;

  const hasFiles = (event) =>
    Array.from(event.dataTransfer?.types || []).includes("Files");

  const setDragging = (value) => {
    chatCard.classList.toggle("is-dragging", value);
  };

  const onDragEnter = (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    if (!attachButton.hidden) setDragging(true);
  };

  const onDragOver = (event) => {
    if (!hasFiles(event)) return;
    // Always cancel the default so a missed drop never navigates away from the chat.
    event.preventDefault();
    event.dataTransfer.dropEffect = attachButton.hidden ? "none" : "copy";
  };

  const onDragLeave = (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDragging(false);
  };

  const onDrop = (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    setDragging(false);
    if (!chatCard.contains(event.target)) return;
    if (attachButton.hidden) {
      showNotice("File attachments are not available.");
      return;
    }
    const files = event.dataTransfer.files;
    if (files.length > 1) showNotice("Only one file per message. Using the first file.");
    selectFile(files[0]);
  };

  document.addEventListener("dragenter", onDragEnter);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("dragleave", onDragLeave);
  document.addEventListener("drop", onDrop);

  loadOlderButton.addEventListener("click", () => syncHistory(true));
  newMessagesButton.addEventListener("click", scrollToBottom);

  window.RoomApp.registerCleanup(() => {
    document.removeEventListener("dragenter", onDragEnter);
    document.removeEventListener("dragover", onDragOver);
    document.removeEventListener("dragleave", onDragLeave);
    document.removeEventListener("drop", onDrop);
    chatSocket.disconnect();
  });

  autosize();
  setConnState("connecting", "Connecting\u2026");
  chatSocket.connect();
})();`;

export const renderRoomPage = ({
  appName,
  roomCode,
  isPrivate,
}: {
  appName: string;
  roomCode: string;
  isPrivate: boolean;
}) =>
  renderRoomPageLayout({
    appName,
    roomCode,
    isPrivate,
    script: roomScript,
  });
