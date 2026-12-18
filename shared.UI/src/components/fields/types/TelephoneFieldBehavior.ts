import { UiSimpleFieldBehavior, type UiFieldOption } from '../field-types.js';

/** Behavior display skeleton for EJS0's canonical telephone field component.
 * UIS FieldBehavior: Defines telephone formatting/validation independently of the native input and link presentation. Never relocate semantic child composition to this policy object. */
export class TelephoneFieldBehavior extends UiSimpleFieldBehavior {
  readonly type = 'telephone' as const;
  override readonly editable = true;
  override readonly control = {
    input: 'text',
    semantic: false,
    tools: ['copy', 'revert', 'inspect-ctx', 'clear'],
    icon: 'telephone',
  } as const;

  override validate(
    value: unknown,
    required: boolean,
    options: readonly UiFieldOption[],
  ): readonly string[] {
    const issues = [...super.validate(value, required, options)];
    if (value != null && typeof value !== 'string') return [...issues, 'Invalid telephone number'];
    return issues;
  }
}
