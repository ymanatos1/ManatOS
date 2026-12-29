import { SysBOUserRole } from '@manatos/shared/modern';
import type { PlatformAuthorizationModule } from '../platform-policy.js';
import { preparePanoptesFavoredListAudience } from './panoptes-favored-list-audience.js';
import {
  panoptesCreateDefaults,
  panoptesPolicy,
  panoptesPrincipalRoot,
  panoptesRequiresProposedMutation,
} from './panoptes-policy.js';
import {
  preparePanoptesMutationAccess,
  validatePanoptesCompanyIntegrity,
  validatePanoptesGuardMutations,
} from './panoptes-mutation-policy.js';

export const panoptesAuthorizationModule: PlatformAuthorizationModule = {
  authorization: panoptesPolicy,
  favoredListAudience: preparePanoptesFavoredListAudience,
  validateIntegrity: validatePanoptesCompanyIntegrity,
  createDefaults(subject, store, entityKey, values, purpose) {
    return panoptesCreateDefaults(subject, store, entityKey, values, purpose);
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
    const delegated = panoptesRequiresProposedMutation(subject)
      ? preparePanoptesMutationAccess(subject, committed, operationBefore)
      : undefined;
    return {
      ...delegated,
      actorId: subject.userId,
      validate(proposed) {
        delegated?.validate(proposed);
        validatePanoptesGuardMutations(subject, committed, operationBefore, proposed);
      },
    };
  },
};
