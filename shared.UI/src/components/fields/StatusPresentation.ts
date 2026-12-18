/** Decorative status icon derived from a validated UI presentation tone.
 * Field/metadata supplies the semantics; native views do not classify status text. */
export function uiStatusToneIcon(tone: string): string | undefined {
  switch (tone) {
    case 'success':
      return 'check-circle-fill';
    case 'warning':
      return 'exclamation-triangle-fill';
    case 'danger':
      return 'x-circle-fill';
    case 'info':
    case 'primary':
      return 'info-circle-fill';
    case 'secondary':
      return 'dash-circle';
    default:
      return undefined;
  }
}
