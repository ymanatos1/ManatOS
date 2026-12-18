/** The minimal account identity released only after validating a recovery credential. */
export interface PasswordRecoveryIdentity {
  readonly accountName: string;
  readonly username: string;
  readonly email: string;
}

export type PasswordRecoveryInspection =
  { readonly valid: false } | { readonly valid: true; readonly identity: PasswordRecoveryIdentity };
