module.exports = {
  'attachment-text-extractor-client': {
    input: './openapi.json',
    output: {
      target: './src/generated/index.ts',
      override: {
        mutator: { path: './src/request.ts', name: 'request' },
      },
    },
  },
};
