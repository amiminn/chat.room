export const constantTimeEqual = (left: string, right: string) => {
  if (left.length !== right.length) return false;

  let mismatch = 0;

  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return mismatch === 0;
};

export const hasValidSecretKey = (
  provided: string | null,
  expected: string | undefined,
) => {
  const normalizedExpected = expected?.trim();

  if (!provided || !normalizedExpected) return false;

  return constantTimeEqual(provided, normalizedExpected);
};
