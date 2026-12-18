import type { UiNavigationItem, UiPlatformIdentity } from '@manatos/shared-ui';
import { escapeHtml, safeIconClass } from '../../rendering/html.js';

export interface PlatformSelectorOptions {
  current: UiPlatformIdentity | null;
  platforms: readonly UiPlatformIdentity[];
  navigation: UiNavigationItem | null;
  allowNone?: boolean;
  disabled?: boolean;
}

export function renderPlatformSelector(options: PlatformSelectorOptions): string {
  const { current, navigation, allowNone = true } = options;
  const locked = options.disabled === true || (!allowNone && options.platforms.length <= 1);

  const currentContent = current
    ? `<i class="platform-icon bi ${safeIconClass(current.icon)}" aria-hidden="true"></i><span>${escapeHtml(current.shortName)}</span>`
    : '<span>None</span>';

  const currentTitle = current?.description ?? current?.name ?? 'No platform selected';

  const currentControl = navigation?.url
    ? `<a class="platform-current" href="${escapeHtml(navigation.url)}" title="${escapeHtml(currentTitle)}">${currentContent}</a>`
    : `<span class="platform-current${current === null ? ' platform-none' : ''}" title="${escapeHtml(currentTitle)}">${currentContent}</span>`;

  const noneOption = allowNone
    ? `
        <button
          type="button"
          class="platform-option${current === null ? ' selected' : ''}"
          title="No platform selected"
          data-platform-none
        >
          <span class="check">${current === null ? '✓' : ''}</span>
          <span>None</span>
        </button>`
    : '';

  const menu = locked
    ? ''
    : `
      <div class="platform-menu" hidden data-platform-menu>
        ${noneOption}
        ${options.platforms
          .map(
            (platform) => `
              <button
                type="button"
                class="platform-option${current?.id === platform.id ? ' selected' : ''}"
                title="${escapeHtml(platform.description)}"
                data-platform-id="${escapeHtml(platform.id)}"
              >
                <span class="check">${current?.id === platform.id ? '✓' : ''}</span>
                <i class="platform-option-icon bi ${safeIconClass(platform.icon)}" aria-hidden="true"></i>
                <span>${escapeHtml(platform.shortName)}</span>
              </button>
            `,
          )
          .join('')}
      </div>`;

  return `
    <div class="platform-selector" data-platform-selector>
      ${currentControl}

      <button
        type="button"
        class="platform-toggle"
        aria-label="Select platform"
        title="Select platform"
        aria-expanded="false"
        ${locked ? 'disabled' : ''}
        data-platform-toggle
      >▾</button>

      ${menu}
    </div>
  `;
}
