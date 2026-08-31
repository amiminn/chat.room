const roomCodePattern = /^[a-z0-9_-]{3,64}$/;

export const normalizeRoomCode = (value: string) => value.trim().toLowerCase();

export const isValidRoomCode = (value: string) => roomCodePattern.test(value);

export const parseRoomCode = (value: unknown) => {
  if (typeof value !== "string") return null;

  const normalized = normalizeRoomCode(value);

  return isValidRoomCode(normalized) ? normalized : null;
};
