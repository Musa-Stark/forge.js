/**
 * The name of the storage provider that keeps a route's files. `"cloudinary"` is the provider that ships with StarkForge. Any
 * other name belongs to a `StorageProvider` of your own: pass it in `storageProviders` when you create the `Forge`.
 */
export type UploadProvider = "cloudinary" | (string & {});

/** File category used for validation and storage. */
export type UploadType = "image" | "video" | "raw";

/**
 * Configuration for handling file uploads on a route.
 *
 * @example
 * ```ts
 * { paramField: "avatar", schemaField: "profileImage", type: "image", provider: "cloudinary" }
 * ```
 */
export interface Upload {
  /** Field name expected in the incoming multipart form. */
  paramField: string;

  /** Schema field where the file metadata is saved. */
  schemaField: string;

  /** Type of file allowed. Defaults to `"image"`. */
  type?: UploadType;

  /** Name of the storage provider. Defaults to `"cloudinary"`. A route that names a provider that is not registered fails at start-up. */
  provider?: UploadProvider;

  /** Allow several files for this field. @default false */
  multiple?: boolean;

  /**
   * Request-body key that carries the id of the stored file to update/delete
   * (used by `updateFile` and `deleteFile`).
   */
  validationKey?: string;

  /** Override the allowed mime types (mainly useful for `type: "raw"`). */
  allowedMimeTypes?: string[];

  /**
   * Refuse a `create` request that sends no file in this field, with 400 `UPLOAD_REQUIRED`. Without it, `create` saves the
   * document and leaves the field empty. Only `create` supports it, because `addFile` and `updateFile` always need a file and
   * `update` leaves a field alone when it gets none.
   * @default false
   */
  required?: boolean;
}

/** @deprecated Use {@link Upload}. */
export type LegacyUpload = Upload;
