export const BEDROCK_IMAGE_BYTES = 3 * 1024 * 1024;
export const BEDROCK_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

// Accept inline images only. A remote URL would make the SDK download a
// client-selected resource on the wiki server before calling the model.
export const isBedrockImage = (file: {
  url: string;
  mediaType: string;
}): boolean => {
  if (!BEDROCK_IMAGE_TYPES.includes(file.mediaType)) return false;
  const prefix = `data:${file.mediaType};base64,`;
  if (!file.url.startsWith(prefix)) return false;
  const bytes = file.url.slice(prefix.length);
  return (
    bytes.length <= 4 * Math.ceil(BEDROCK_IMAGE_BYTES / 3) &&
    bytes.length % 4 === 0 &&
    /^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)
  );
};
