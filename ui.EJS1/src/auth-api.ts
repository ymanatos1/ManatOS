import { UiHostAuthApi } from '@manatos/shared-ui/node';

/** EJS1 server-to-server API gateway. */
export class Ejs1AuthApi extends UiHostAuthApi {
  constructor(baseUrl: string, authDelegationSecret: string, internalApiKey?: string) {
    super(baseUrl, authDelegationSecret, internalApiKey, 'ManatOS EJS1');
  }
}
