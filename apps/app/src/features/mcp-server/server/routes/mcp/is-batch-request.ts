export const isBatchRequest = (body: unknown): boolean => Array.isArray(body);
