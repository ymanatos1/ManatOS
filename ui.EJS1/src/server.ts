import { createUiApp } from './app.js';
import { loadEjs1Config } from './config.js';

const config = loadEjs1Config();

if (!config.internalApiKey)
  console.warn('ManatOS trusted email operations unavailable: INTERNAL_API_KEY is missing.');

createUiApp(config)
  .listen(config.uiPort)
  .on('error', (error) => {
    console.error(`Cannot listen on UI port ${config.uiPort}:`, error.message);
    process.exit(1);
  })
  .on('listening', () => {
    console.log(`ManatOS UI.EJS1: http://localhost:${config.uiPort}`);
    console.log(`API: ${config.apiBaseUrl}`);
    if (config.publicBaseUrl) console.log(`Public origin: ${config.publicBaseUrl}`);
  });
