import { SysBOUserRole } from '@manatos/shared/modern';
import type { PlatformAuthorizationModule } from '../platform-policy.js';
import {
  panoptesCreateDefaults,
  panoptesPolicy,
  panoptesPrincipalRoot,
  panoptesRequiresProposedMutation,
} from './panoptes-policy.js';
import { preparePanoptesMutationAccess } from './panoptes-mutation-policy.js';

export const panoptesAuthorizationModule: PlatformAuthorizationModule = {
  authorization: panoptesPolicy,
  createDefaults(subject, store, entityKey, values, purpose) {
    return subject.role === SysBOUserRole.Superuser
      ? panoptesCreateDefaults(subject, store, entityKey, values, purpose)
      : values;
  },
  derivedExpression(subject, store, name, args) {
    // Restrict the exception to the exact canonical root-ID expression signature.
    if (
      subject.role !== SysBOUserRole.Superuser ||
      name !== 'TraverseEntity' ||
      args.length !== 4 ||
      typeof args[0] !== 'string' ||
      args[1] !== 'sys-principals' ||
      args[2] !== 'parentId' ||
      args[3] !== 'id'
    )
      return undefined;
    return panoptesPrincipalRoot(subject, store, args[0]);
  },
  prepareMutation(subject, committed, operationBefore) {
    return panoptesRequiresProposedMutation(subject)
      ? preparePanoptesMutationAccess(subject, committed, operationBefore)
      : undefined;
  },
};
