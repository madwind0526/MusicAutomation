export class SongYueError extends Error {
  constructor(message, { code = "SONGYUE_ERROR", status = 500, details, cause } = {}) {
    super(message, { cause });
    this.name = "SongYueError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function toPublicError(error) {
  if (error instanceof SongYueError) {
    return {
      error: error.message,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }

  return {
    error: "음악 생성 중 알 수 없는 오류가 발생했습니다.",
    code: "INTERNAL_ERROR",
  };
}
