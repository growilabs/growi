export const normalizeMime = (mime: string): string =>
  mime.split(';', 1)[0].trim().toLowerCase();
