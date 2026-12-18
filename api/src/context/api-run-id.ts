import { randomUUID } from 'node:crypto';

/** A new diagnostic group for every API process startup, not per request. */
export const API_RUN_ID = `ApiRun-${randomUUID()}`;
