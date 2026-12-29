import {
  FAVORED_LIST_ENTITY,
  allManatOSEntityDeclarations,
  type SysBOFavoredList,
  type SysBOFavoredListFolderTree,
  type SysBOMetadata,
} from '@manatos/shared/modern';
import type { InMemoryDataStore } from '../../storage/in-memory-data-store.js';
import type { InMemoryRepository } from '../../storage/in-memory-repository.js';
import { removeOnlineFavoredListPlacement } from '../favored-list-folders.js';
import { GenericSysBOService } from './generic-service.js';

/** All withdrawal transports share the bookmark's persistence boundary. */
export class SysBOFavoredListService extends GenericSysBOService<SysBOFavoredList> {
  constructor(
    store: InMemoryDataStore,
    private readonly folderService: GenericSysBOService<SysBOFavoredListFolderTree>,
  ) {
    super(
      store,
      store.repositoryForObjectKey(
        FAVORED_LIST_ENTITY,
      ) as unknown as InMemoryRepository<SysBOFavoredList>,
      allManatOSEntityDeclarations[FAVORED_LIST_ENTITY]!
        .metadata as SysBOMetadata<SysBOFavoredList>,
    );
  }

  override async delete(...args: Parameters<GenericSysBOService<SysBOFavoredList>['delete']>) {
    const [id, actor] = args;
    await this.store.executeTransaction(async () => {
      const record = await this.repository.getById(id);
      await super.delete(...args);
      if (record)
        await removeOnlineFavoredListPlacement(this.store, this.folderService, record, actor);
    });
  }
}
