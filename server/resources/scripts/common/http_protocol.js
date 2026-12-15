/** 各模块使用的 HTTP 方法、响应码和 JSON 内容类型。 */
export const HTTP_METHOD = Object.freeze({ get: "GET", post: "POST" });
export const HTTP_STATUS = Object.freeze({
  ok: 200,
  accepted: 202,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  conflict: 409,
  payloadTooLarge: 413,
  unsupportedMediaType: 415,
  unprocessableContent: 422,
  tooManyRequests: 429,
  internalServerError: 500,
  serviceUnavailable: 503,
});
export const JSON_MEDIA_TYPE = "application/json";
