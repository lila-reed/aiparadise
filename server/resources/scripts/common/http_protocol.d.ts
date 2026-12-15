export const HTTP_METHOD: Readonly<Record<'get' | 'post', string>>;
export const HTTP_STATUS: Readonly<Record<'ok' | 'accepted' | 'badRequest' | 'unauthorized' | 'forbidden' | 'notFound'
  | 'methodNotAllowed' | 'conflict' | 'payloadTooLarge' | 'unsupportedMediaType' | 'unprocessableContent' | 'tooManyRequests'
  | 'internalServerError' | 'serviceUnavailable', number>>;
export const JSON_MEDIA_TYPE: string;
