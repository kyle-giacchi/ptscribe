import { vi } from 'vitest';

/**
 * Makes the next IndexedDB put succeed and then abort its transaction, the way
 * a quota failure at commit time does. Returns the restore function.
 */
export function abortNextPutAfterSuccess(): () => void {
  const proto = IDBObjectStore.prototype;
  const put = proto.put;
  const spy = vi.spyOn(proto, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = put.apply(this, args);
    request.addEventListener('success', () => this.transaction.abort());
    return request;
  });
  return () => spy.mockRestore();
}
