import { createNg1HostApp } from './app.js';

import { loadNg1HostConfig } from './config.js';

const config = loadNg1HostConfig();

if (!config.internalApiKey)
  console.warn('ManatOS trusted email operations unavailable: INTERNAL_API_KEY is missing.');

createNg1HostApp(config)
  .listen(config.uiPort)
  .on('error', (error) => {
    console.error(`Cannot listen on UI port ${config.uiPort}:`, error.message);
    process.exit(1);
  })
  .on('listening', () => {
    console.log(`ManatOS UI.NG1: http://localhost:${config.uiPort}`);
    console.log(`API: ${config.apiBaseUrl}`);
  });
