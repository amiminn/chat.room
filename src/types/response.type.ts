export type ApiSuccess<T> = {
  success: true;
  data: T;
};

export type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
  };
};

export const apiSuccess = <T>(data: T): ApiSuccess<T> => ({
  success: true,
  data,
});

export const apiError = (code: string, message: string): ApiFailure => ({
  success: false,
  error: { code, message },
});
