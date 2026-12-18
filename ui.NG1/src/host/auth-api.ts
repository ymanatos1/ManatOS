import { UiHostAuthApi } from '@manatos/shared-ui/node';

/** NG1 server-to-server API gateway. */
export class Ng1AuthApi extends UiHostAuthApi {
  constructor(baseUrl: string, authDelegationSecret: string, internalApiKey?: string) {
    super(baseUrl, authDelegationSecret, internalApiKey, 'ManatOS NG1');
  }
}
