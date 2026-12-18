import {
  ConflictError,
  MANATOS_COMPANY,
  NotFoundError,
  resolvePlatform,
  sysBOLicensesMetadata,
  type SysBOCreateInput,
  type SysBOUpdateInput,
  type SysBOLicense,
} from '@manatos/shared/modern';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import { GenericSysBOService } from './generic-service.js';
import type { AuditActor } from '../../audit/audit-service.js';

/** Application service for customer/application licenses. */
export class SysBOLicenseService extends GenericSysBOService<SysBOLicense> {
  constructor(store: InMemoryDataStore) {
    super(store, store.sysLicenses, sysBOLicensesMetadata);
  }

  /** The same domain checks for ordinary writes and aggregate drafts/updates. */
  private async validateScope(record: Readonly<Record<string, unknown>>): Promise<void> {
    const principalId = String(record['principalId'] ?? '');
    const principal = await this.store.sysPrincipals.getById(principalId);
    if (!principal) throw new NotFoundError('SysBOPrincipal', principalId);

    const platformId = String(record['licensedPlatformId'] ?? '');
    const platform = resolvePlatform(MANATOS_COMPANY, platformId);
    if (platform.id !== platformId) throw new NotFoundError('Platform', platformId);

    const applicationId = record['applicationId'];
    if (applicationId != null && applicationId !== '') {
      if (
        !platform.subsystems.some(
          (subsystem) => subsystem.key === 'applications' && subsystem.selected,
        )
      ) {
        throw new ConflictError(
          'PLATFORM_APPLICATIONS_UNAVAILABLE',
          'Application restriction is unavailable for this platform.',
          `Platform '${platform.name}' does not provide applications.`,
        );
      }
      const application =
        typeof applicationId === 'string'
          ? await this.store.sysApplications.getById(applicationId)
          : null;
      if (!application) throw new NotFoundError('SysBOApplication', String(applicationId));
    }
  }

  protected override async validateAggregateMutation(
    record: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.validateScope(record);
  }

  override async create(
    input: SysBOCreateInput<SysBOLicense>,
    actor: AuditActor,
    preparedValues = false,
  ): Promise<SysBOLicense> {
    await this.validateScope(preparedValues ? input : this.applyCreateDefaults(input));
    return super.create(input, actor, preparedValues);
  }

  override async update(
    id: string,
    changes: SysBOUpdateInput<SysBOLicense>,
    actor: AuditActor,
    skipUnchangedWrite = false,
    preparedValues = false,
  ): Promise<SysBOLicense> {
    const before = await this.repository.getById(id);
    if (!before) throw new NotFoundError('SysBOLicense', id);
    await this.validateScope({ ...before, ...changes });
    return super.update(id, changes, actor, skipUnchangedWrite, preparedValues);
  }
}
