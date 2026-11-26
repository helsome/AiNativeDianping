import { canonicalJson } from './canonical.js';
import type {
  ShopWikiDocument,
  WikiVersionStore,
  WikiWritePrecondition,
  WikiWriteResult,
} from './types.js';

export class InMemoryWikiVersionStore implements WikiVersionStore {
  readonly #documents = new Map<string, ShopWikiDocument>();
  readonly #activeByShop = new Map<string, string>();

  async getById(id: string): Promise<ShopWikiDocument | undefined> {
    return this.#documents.get(id);
  }

  async getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    const id = this.#activeByShop.get(shopId);
    return id === undefined ? undefined : this.#documents.get(id);
  }

  async listByShop(shopId: string): Promise<readonly ShopWikiDocument[]> {
    return [...this.#documents.values()].filter(
      (document) => document.shopId === shopId,
    );
  }

  async compareAndSwap(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult> {
    const activeId = this.#activeByShop.get(document.shopId);
    const active =
      activeId === undefined ? undefined : this.#documents.get(activeId);
    if (!matchesPrecondition(active, precondition)) {
      return {
        status: 'conflict',
        ...(active !== undefined ? { active } : {}),
      };
    }
    if (
      active !== undefined &&
      document.revision === active.revision &&
      document.docVersionHash !== active.docVersionHash
    ) {
      return { status: 'conflict', active };
    }
    if (
      active !== undefined &&
      canonicalJson(active) === canonicalJson(document)
    ) {
      return { status: 'unchanged', document: active };
    }
    if (
      active !== undefined &&
      active.id !== document.id &&
      active.invalidatedAt === undefined
    ) {
      this.#documents.set(active.id, {
        ...active,
        invalidatedAt: document.createdAt,
        invalidationReason: 'superseded',
      });
    }
    this.#documents.set(document.id, document);
    this.#activeByShop.set(document.shopId, document.id);
    return { status: 'committed', document };
  }
}

function matchesPrecondition(
  active: ShopWikiDocument | undefined,
  precondition: WikiWritePrecondition,
): boolean {
  if (
    precondition.expectedRevision === null ||
    precondition.expectedDocVersionHash === null
  ) {
    return (
      active === undefined &&
      precondition.expectedRevision === null &&
      precondition.expectedDocVersionHash === null
    );
  }
  return (
    active?.revision === precondition.expectedRevision &&
    active.docVersionHash === precondition.expectedDocVersionHash &&
    (active.invalidatedAt ?? null) ===
      (precondition.expectedInvalidatedAt ?? null)
  );
}
