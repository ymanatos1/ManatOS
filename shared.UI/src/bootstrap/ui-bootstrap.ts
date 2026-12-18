import type { ManatosApiClient } from '../api/api-client.js';

export interface UiBootstrapState {
  server: {
    alive: boolean;
    implementationVersion: string | null;
  };
  api: {
    version: string | null;
  };
  ui: {
    pageSizeOptions: number[];
    defaultPageSize: number;
    showTechnicalErrorDetails: boolean;
    sessionErrorLogMaxEntries: number;
    donationsShow: boolean;
  };
}

interface ApiHealthState {
  status: string;
  version: string;
}

export interface UiBootstrapHealth {
  alive: boolean;
  implementationVersion: string | null;
}

/** A successful HTTP exchange is not necessarily a valid liveness document. */
export class UiBootstrapResponseError extends Error {
  constructor() {
    super('Invalid connectivity response.');
    this.name = 'UiBootstrapResponseError';
  }
}

function nullableVersion(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

export class UiBootstrapClient {
  constructor(private readonly api: ManatosApiClient) {}

  async load(signal?: AbortSignal): Promise<UiBootstrapState> {
    const response = await this.api.get<UiBootstrapState>('/api/v1/public/ui-bootstrap', signal);

    const data = response?.data;
    const ui = data?.ui;
    // Readiness requires the declared bootstrap document, not merely a
    // healthy-looking server flag. Validate shape without adding new policy.
    if (
      response?.success !== true ||
      typeof data?.server?.alive !== 'boolean' ||
      !nullableVersion(data.server.implementationVersion) ||
      !nullableVersion(data.api?.version) ||
      !ui ||
      !Array.isArray(ui.pageSizeOptions) ||
      !ui.pageSizeOptions.every((size) => Number.isInteger(size) && size > 0) ||
      !Number.isFinite(ui.defaultPageSize) ||
      typeof ui.showTechnicalErrorDetails !== 'boolean' ||
      !Number.isFinite(ui.sessionErrorLogMaxEntries) ||
      typeof ui.donationsShow !== 'boolean'
    ) {
      throw new UiBootstrapResponseError();
    }
    return data;
  }

  async health(signal?: AbortSignal): Promise<UiBootstrapHealth> {
    const response = await this.api.get<ApiHealthState>('/health', signal);

    if (response?.success !== true || typeof response.data?.status !== 'string') {
      throw new UiBootstrapResponseError();
    }
    return {
      alive: response.data.status === 'ok',
      implementationVersion: response.data.version ?? null,
    };
  }
}
