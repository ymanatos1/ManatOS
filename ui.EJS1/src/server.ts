import { createUiApp } from './app.js';
import { loadEjs1Config } from './config.js';

const config = loadEjs1Config();

if (!config.internalApiKey)
  console.warn('ManatOS trusted email operations unavailable: INTERNAL_API_KEY is missing.');

createUiApp(config).listen(config.uiPort, () => {
  console.log(`ManatOS UI.EJS1: ${config.publicBaseUrl ?? `http://localhost:${config.uiPort}`}`);
  console.log(`API: ${config.apiBaseUrl}`);
});
