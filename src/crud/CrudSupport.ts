import type { Request } from "express";
import { BadRequestError, ErrorCode, type NotFoundError } from "../errors/index.js";
import type { Doc, PopulateOption, Repository } from "../data/Repository.js";
import type { RouteContext } from "../core/RouteContext.js";
import type { Services } from "../core/Services.js";
import type { StoredFile } from "../upload/UploadService.js";
import type { UploadProvider } from "../types/upload.js";
import { isObjectId } from "../utils/ids.js";

/**
 * Small helpers shared by the CRUD and file controllers. Most of them hand over to the {@link RouteContext}, which is
 * what a handler of your own uses, so the built-in routes and your routes find and show documents in the same way.
 */
export class CrudSupport {
  constructor(private readonly services: Services) {}

  repo(ctx: RouteContext): Repository {
    return ctx.requireRepository();
  }

  /** The `:id` URL parameter, validated as an ObjectId. */
  id(req: Request): string {
    const id = req.params.id;
    if (!isObjectId(id)) {
      throw new BadRequestError({ message: "The id in the URL is not valid.", code: ErrorCode.INVALID_OBJECT_ID });
    }
    return id;
  }

  populate(ctx: RouteContext): PopulateOption | undefined {
    return ctx.populateOption();
  }

  /** Loads a document the caller is allowed to see, or throws 404 / 403. */
  load(ctx: RouteContext, req: Request): Promise<Doc> {
    return ctx.loadDocument(req);
  }

  notFound(ctx: RouteContext): NotFoundError {
    return ctx.notFound();
  }

  /** Decrypts requested fields and removes everything private. */
  present(ctx: RouteContext, doc: Doc): Promise<Record<string, unknown>> {
    return ctx.showDocument(doc);
  }

  presentMany(ctx: RouteContext, docs: readonly Doc[]): Promise<Record<string, unknown>[]> {
    return ctx.showDocuments(docs);
  }

  /** Fields clients may sort by. */
  sortable(ctx: RouteContext): string[] {
    return ctx.sortableFields();
  }

  /** Every file field a collection declares across all its routes. */
  fileFields(ctx: RouteContext): Array<{ field: string; provider: UploadProvider | undefined }> {
    const seen = new Map<string, UploadProvider | undefined>();
    for (const route of ctx.collection.routes) {
      for (const file of route.files ?? []) seen.set(file.schemaField, file.provider);
    }
    return [...seen].map(([field, provider]) => ({ field, provider }));
  }

  /**
   * Removes files that were stored for a request that then failed, each from the provider its field names. The start-up
   * check of `files` guarantees that one schema field never names two providers, so the field is enough to find the provider.
   */
  async discardStored(ctx: RouteContext, stored: Readonly<Record<string, readonly StoredFile[]>>): Promise<void> {
    const providers = new Map<string, UploadProvider | undefined>();
    for (const upload of ctx.route.files ?? []) providers.set(upload.schemaField, upload.provider);
    await this.services.uploads.discard(
      Object.entries(stored).flatMap(([field, files]) => files.map((file) => ({ file, provider: providers.get(field) }))),
    );
  }

  /** Stored files referenced by a document, ready for cleanup. */
  filesOf(ctx: RouteContext, doc: Doc): Array<{ file: StoredFile; provider: UploadProvider | undefined }> {
    return this.fileFields(ctx).flatMap(({ field, provider }) => {
      const value = doc[field];
      const list = Array.isArray(value) ? value : [];
      return list
        .filter((f): f is StoredFile => typeof f === "object" && f !== null && typeof f.storageKey === "string" && f.storageKey !== "")
        .map((file) => ({ file, provider }));
    });
  }
}
