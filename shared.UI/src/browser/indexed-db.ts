export function openUiIndexedDb(
  name: string,
  upgrade: (database: IDBDatabase) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    let blocked = false;
    request.onupgradeneeded = () => upgrade(request.result);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('IndexedDB upgrade is blocked'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

/** Read and change the record in one transaction. Report success only after commit. */
export async function uiIndexedDbTransaction<Input, Output>(
  open: () => Promise<IDBDatabase>,
  storeName: string,
  mode: IDBTransactionMode,
  read: (store: IDBObjectStore) => IDBRequest<Input>,
  apply: (value: Input, store: IDBObjectStore) => Output,
  signal?: AbortSignal,
): Promise<Output> {
  signal?.throwIfAborted();
  const database = await open();
  try {
    signal?.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(
        storeName,
        mode,
        mode === 'readwrite' ? { durability: 'strict' } : undefined,
      );
      let result: Output;
      let failure: unknown;
      const abort = () => {
        try {
          transaction.abort();
        } catch {
          // A transaction that already committed will report completion.
        }
      };
      const release = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      transaction.oncomplete = () => {
        release();
        resolve(result);
      };
      transaction.onabort = () => {
        release();
        reject(
          failure ??
            signal?.reason ??
            transaction.error ??
            new Error('IndexedDB transaction aborted'),
        );
      };
      try {
        const store = transaction.objectStore(storeName);
        const request = read(store);
        request.onsuccess = () => {
          try {
            signal?.throwIfAborted();
            result = apply(request.result, store);
          } catch (error) {
            failure = error;
            abort();
          }
        };
      } catch (error) {
        failure = error;
        abort();
      }
    });
  } finally {
    database.close();
  }
}
