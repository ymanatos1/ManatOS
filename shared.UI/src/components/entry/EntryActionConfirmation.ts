import {
  resolveMetadataText,
  prepareEntryRepresentation,
  type MetadataLanguage,
} from '@manatos/shared/modern';
import type { UiPopupFormattedText, UiPopupText } from '../../popups/popup-definition.js';
import type { UiEntryFooterAction } from './EntryMetadata.js';
import type { UiEntryDeleteImpact } from '../../runtime/surface/resource-port.js';
import type { UiSurfaceManager } from '../../runtime/surface/uiSurfaceManager.js';
import type { UiRuntimeCatalogue } from '../../runtime/ctx2-ui-root.js';

export interface UiEntryActionConfirmation {
  readonly action: UiEntryFooterAction;
  readonly entityKey: string;
  readonly original: Readonly<Record<string, unknown>>;
  readonly dirty: boolean;
  readonly impact?: UiEntryDeleteImpact;
  readonly runtime?: UiRuntimeCatalogue;
}

/** One ordinary UIS confirmation for both native Entry hosts. An unavailable or
 * restricted preview can never expose an executable Delete action. */
export function confirmEntryFooterAction(
  surfaces: Pick<UiSurfaceManager, 'open'>,
  request: UiEntryActionConfirmation,
): Promise<boolean> {
  const { action, original, entityKey, dirty, impact, runtime } = request;
  const deleting = action.kind === 'delete';
  const allowed = !deleting || (impact?.authorized === true && impact.canExecute === true);
  const translate = (key: string) => ({
    EN: resolveMetadataText(key, 'EN'),
    EL: resolveMetadataText(key, 'EL'),
  });
  const caption = translate(action.labelReference ?? action.label);
  const text = (language: MetadataLanguage) => {
    const t = (key: string) => resolveMetadataText(`@UIS.${key}`, language);
    const metadata = runtime?.entityMetadata(entityKey);
    let name = String(original.name ?? original.id ?? '');
    if (metadata) {
      try {
        name = prepareEntryRepresentation(metadata, null)(original, { language }).name || name;
      } catch {
        /* use the original record identifier, never the edited name */
      }
    }
    const [beforeName, afterName] = t('EntryDeletePrompt').split('{name}');
    const messages = [afterName ?? ''];
    if (dirty) messages.push(t('EntryDeleteDirtyWarning'));
    const labels = {
      cascade: 'EntryDeleteImpactCascade',
      unlink: 'EntryDeleteImpactUnlink',
      'set-null': 'EntryDeleteImpactSetNull',
      retain: 'EntryDeleteImpactRetain',
      restrict: 'EntryDeleteImpactRestrict',
    } as const;
    for (const item of impact?.impacts ?? [])
      messages.push(`${item.count} ${item.objectName}: ${t(labels[item.action])}.`);
    if (impact?.requiresConfirmation && !impact.impacts.length)
      messages.push(t('EntryDeleteRelatedWarning'));
    if (!allowed) messages.push(t('EntryDeleteBlocked'));
    return { beforeName: beforeName ?? '', name, afterName: messages.join('\n') };
  };
  const message = (): UiPopupText | UiPopupFormattedText => {
    if (!deleting) {
      const prompt = translate('@UIS.EntryActionDiscardPrompt');
      return {
        EN: prompt.EN.replace('{action}', caption.EN),
        EL: prompt.EL.replace('{action}', caption.EL),
      };
    }
    const en = text('EN');
    const el = text('EL');
    return {
      kind: 'formatted-text',
      parts: [
        { text: { EN: en.beforeName, EL: el.beforeName }, style: 'plain' },
        { text: { EN: en.name, EL: el.name }, style: 'bold' },
        { text: { EN: en.afterName, EL: el.afterName }, style: 'plain' },
      ],
    };
  };
  return confirmEntryAction(surfaces, caption, message(), {
    allowed,
    deleting,
  });
}

/** The existing Entry alert lifecycle, shared by footer and staged actions.
 * Confirmation is only an intent; the caller must revalidate before mutation. */
export function confirmEntryAction(
  surfaces: Pick<UiSurfaceManager, 'open'>,
  caption: UiPopupText,
  text: UiPopupText | UiPopupFormattedText,
  { allowed = true, deleting = false }: { allowed?: boolean; deleting?: boolean } = {},
): Promise<boolean> {
  const translate = (key: string) => ({
    EN: resolveMetadataText(key, 'EN'),
    EL: resolveMetadataText(key, 'EL'),
  });
  return new Promise((resolve) => {
    const popup = surfaces.open('message.alert', {
      params: {
        caption,
        text,
        buttons: [
          { id: 'dismiss', label: translate('@UIS.EntryCancelAction') },
          ...(allowed
            ? [
                {
                  id: 'confirm',
                  label: translate(
                    deleting ? '@UIS.EntryActionDelete' : '@UIS.EntryActionContinue',
                  ),
                  ...(deleting ? { tone: 'danger' as const } : {}),
                },
              ]
            : []),
        ],
      },
      events: allowed ? { confirm: 'entry-action-confirmed' } : {},
      allowXClosure: true,
      allowBackdropClosure: false,
    });
    let confirmed = false;
    const stop = popup.onEvent((event) => {
      if (event === 'entry-action-confirmed' && allowed && popup.isOpen()) {
        confirmed = true;
        popup.close('button');
      }
      if (event === 'disposing') {
        stop();
        resolve(confirmed);
      }
    });
  });
}
