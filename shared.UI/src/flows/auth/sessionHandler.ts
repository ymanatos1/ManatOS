import type { RuntimeUserIdentity, UiAuthenticationMethod } from '@manatos/shared/modern';

/** Flow-to-application notification. The host projects canonical authenticated state. */
export interface SessionHandler {
  signedIn(user: RuntimeUserIdentity, method?: UiAuthenticationMethod | null): Promise<void>;
  /** Fresh Sign In only, after the Flow and its popup have been retired. */
  afterSignIn?(): void;
}
