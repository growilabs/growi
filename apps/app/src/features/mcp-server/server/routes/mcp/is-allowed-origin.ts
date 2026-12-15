const toOrigin = (value: string): string | null => {
  try {
    const { origin } = new URL(value);
    // URL reports the opaque origin as the string 'null'
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
};

export const isAllowedOrigin = (
  originHeader: string | undefined,
  siteUrl: string,
): boolean => {
  if (originHeader == null) {
    return true;
  }
  const requestOrigin = toOrigin(originHeader);
  const siteOrigin = toOrigin(siteUrl);
  return requestOrigin != null && requestOrigin === siteOrigin;
};
