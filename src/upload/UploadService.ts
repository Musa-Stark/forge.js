import multer from "multer";
import type { Request, RequestHandler } from "express";
import type { ForgeConfig } from "../config/ForgeConfig.js";
import { AppError, BadRequestError, ConfigurationError, ErrorCode, UnsupportedMediaTypeError } from "../errors/index.js";
import type { StoreFile } from "../types/StoreFile.js";
import type { Upload, UploadProvider, UploadType } from "../types/upload.js";
import type { Logger } from "../utils/Logger.js";
import { newObjectId } from "../utils/ids.js";
import { FileTypeSniffer } from "./FileTypeSniffer.js";
import type { IncomingFile, StorageProvider } from "./StorageProvider.js";

const DEFAULT_ALLOWED: Record<UploadType, readonly string[]> = {
  image: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  video: ["video/mp4", "video/webm", "video/quicktime"],
  raw: ["application/pdf"],
};

/**
 * Formats that are a ZIP archive underneath. Their first bytes are those of a ZIP file, so a file of one of these types is
 * recognised as `application/zip`: that is the right content for an allowed type from this list.
 */
const ZIP_BASED: ReadonlySet<string> = new Set([
  "application/zip",
  "application/epub+zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
]);

/** Types whose content is markup: for these, a page is what the file is supposed to hold. */
const MARKUP_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml", "text/xml", "application/xml"]);

/** Types whose content is text, in the sense that a file of the type has no signature and can only be judged by looking at it. */
const isTextType = (mimeType: string): boolean =>
  mimeType.startsWith("text/") || MARKUP_TYPES.has(mimeType) || ["application/json", "application/x-ndjson", "application/ld+json"].includes(mimeType);

/** What a browser would run when it opens the file as a page. Text that is not meant to be markup does not start with it. */
const MARKUP_START = /^(?:<!doctype|<html|<head|<body|<script|<iframe|<svg|<\?xml)/;

/** Bytes that do not occur in text: NUL and the control characters other than tab, line feed, form feed, carriage return and escape. */
const BINARY_BYTE = /[\x00-\x08\x0b\x0e-\x1a\x1c-\x1f]/;

/**
 * Looks at the start of a file and answers whether it is text: no binary bytes, and, unless the type is a markup type, nothing
 * that a browser would run as a page. A file called plain text that is really a page is how a script gets onto a site.
 */
const looksLikeText = (buffer: Buffer, markupAllowed: boolean): boolean => {
  const head = buffer.subarray(0, 8192);
  if (BINARY_BYTE.test(head.toString("latin1"))) return false;
  if (markupAllowed) return true;
  return !MARKUP_START.test(head.toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase());
};

/** A stored file as persisted in a document: metadata plus its own id. */
export type StoredFile = StoreFile & { _id: string };

/** Result of storing the files of one request: schema field -> files (file fields are always arrays). */
export type StoredFiles = Record<string, StoredFile[]>;

/** Receives, verifies and stores uploaded files. */
export class UploadService {
  private readonly providers = new Map<UploadProvider, StorageProvider>();

  constructor(
    private readonly config: ForgeConfig,
    private readonly logger: Logger,
    providers: StorageProvider[] = [],
    private readonly sniffer = new FileTypeSniffer(),
  ) {
    for (const provider of providers) this.providers.set(provider.name, provider);
  }

  /** Adds a storage provider, or replaces the one with the same name. Call it before `build()`: the routes are checked there. */
  register(provider: StorageProvider): void {
    this.providers.set(provider.name, provider);
  }

  /** True when a provider with this name can store files. */
  has(name: UploadProvider = "cloudinary"): boolean {
    return this.providers.has(name);
  }

  /** The names of the providers that can store files. */
  names(): UploadProvider[] {
    return [...this.providers.keys()];
  }

  /** Why a provider cannot be used, in the words of a start-up error: the problem and the way out. */
  describeMissing(name: UploadProvider): { message: string; hint: string } {
    const known = this.names();
    const registered = known.length > 0 ? ` Registered: ${known.join(", ")}.` : " No storage provider is registered.";
    return {
      message: `The '${name}' storage provider is not available.`,
      hint:
        name === "cloudinary"
          ? `Set cloudinaryAPIKey, cloudinaryAPISecret and cloudinaryCloudName, or pass your own StorageProvider named 'cloudinary'.${registered}`
          : `Pass a StorageProvider named '${name}' in new Forge(options, { storageProviders: [...] }), or call forge.services.uploads.register(provider) before build().${registered}`,
    };
  }

  provider(name: UploadProvider = "cloudinary"): StorageProvider {
    const provider = this.providers.get(name);
    if (!provider) throw new ConfigurationError(this.describeMissing(name));
    return provider;
  }

  allowedMimeTypes(upload: Upload): readonly string[] {
    return upload.allowedMimeTypes ?? DEFAULT_ALLOWED[upload.type ?? "image"];
  }

  /** Multer middleware that parses the multipart fields declared by a route (memory storage, size limited). */
  parser(uploads: Upload[]): RequestHandler {
    const byField = new Map(uploads.map((u) => [u.paramField, u]));
    const middleware = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: this.config.upload.maxFileSize, files: this.config.upload.maxFiles, fields: 50, parts: 100 },
      fileFilter: (_req, file, cb) => {
        const upload = byField.get(file.fieldname);
        if (!upload) return cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
        if (!this.allowedMimeTypes(upload).includes(file.mimetype)) {
          return cb(
            new UnsupportedMediaTypeError({
              message: `'${file.mimetype}' files are not allowed for '${file.fieldname}'.`,
              code: ErrorCode.UPLOAD_INVALID_TYPE,
              hint: `Allowed: ${this.allowedMimeTypes(upload).join(", ")}.`,
            }),
          );
        }
        cb(null, true);
      },
    }).fields(uploads.map((u) => ({ name: u.paramField, maxCount: u.multiple ? this.config.upload.maxFiles : 1 })));

    return (req, res, next) =>
      middleware(req, res, (error?: unknown) => {
        if (error === undefined || error === null) return next();
        // Our own errors (a type that is not allowed) and Multer's limits are already described. What is left comes from the
        // reader of the form, for example "Unexpected end of form" or "Multipart: Boundary not found". That is a request that
        // is not valid multipart, which is the client's problem and not a server failure.
        if (error instanceof AppError) return next(error);
        const multerError = error as { name?: unknown; code?: unknown; field?: unknown };
        if (multerError.name === "MulterError") {
          // A second file in a field that the route does declare is not an unknown field. Multer reports both the same way,
          // so the field name tells them apart: only a field that the route lists can hold too many files.
          const declared = multerError.code === "LIMIT_UNEXPECTED_FILE" ? byField.get(String(multerError.field)) : undefined;
          if (declared) {
            return next(
              new BadRequestError({
                message: declared.multiple ? `Too many files in '${declared.paramField}'.` : `Only one file is allowed in '${declared.paramField}'.`,
                code: ErrorCode.UPLOAD_TOO_MANY_FILES,
                hint: declared.multiple
                  ? "Reduce the number of files in the request."
                  : "Send one file, or set 'multiple: true' on the files entry to accept several.",
                cause: error,
              }),
            );
          }
          return next(error);
        }
        next(
          new BadRequestError({
            message: "The multipart request could not be read.",
            code: ErrorCode.UPLOAD_FAILED,
            hint: "Send the files as multipart/form-data with a boundary, and send the whole body.",
            cause: error,
          }),
        );
      });
  }

  /** Files multer put on the request, grouped by field. */
  filesOf(req: Request): Record<string, IncomingFile[]> {
    const files = req.files;
    if (!files || Array.isArray(files)) return {};
    return files as Record<string, IncomingFile[]>;
  }

  /** Verifies the bytes of every file, uploads them, and returns their metadata. Nothing is stored if any file is bad. */
  async store(req: Request, uploads: Upload[], options: { requireAll?: boolean } = {}): Promise<StoredFiles> {
    const incoming = this.filesOf(req);

    // Validate everything first so we never store a partial request.
    for (const upload of uploads) {
      const files = incoming[upload.paramField] ?? [];
      if (files.length === 0 && (options.requireAll || upload.required === true)) {
        throw new BadRequestError({
          message: `A file is required in the '${upload.paramField}' field.`,
          code: ErrorCode.UPLOAD_REQUIRED,
          hint: "Send the request as multipart/form-data.",
        });
      }
      for (const file of files) this.verifyContent(file, upload);
    }

    const stored: StoredFiles = {};
    const done: Array<{ upload: Upload; file: StoredFile }> = [];
    try {
      for (const upload of uploads) {
        const files = incoming[upload.paramField] ?? [];
        if (files.length === 0) continue;
        const storage = this.provider(upload.provider);
        const results: StoredFile[] = [];
        for (const file of files) {
          const result = { _id: newObjectId(), ...(await storage.upload(file, { type: upload.type ?? "image" })) };
          done.push({ upload, file: result });
          results.push(result);
        }
        stored[upload.schemaField] = [...(stored[upload.schemaField] ?? []), ...results];
      }
    } catch (error) {
      await this.discard(done.map((d) => ({ file: d.file, provider: d.upload.provider })));
      throw error;
    }
    return stored;
  }

  /** Best-effort removal of stored files. Never throws: used for cleanup paths. */
  async discard(items: Array<{ file: Pick<StoreFile, "storageKey" | "resourceType">; provider?: UploadProvider | undefined }>): Promise<void> {
    await Promise.all(
      items.map(async ({ file, provider }) => {
        try {
          await this.provider(provider).remove(file);
        } catch (error) {
          this.logger.warn("Could not remove a stored file.", { storageKey: file.storageKey, error: String(error) });
        }
      }),
    );
  }

  flatten(stored: StoredFiles): StoredFile[] {
    return Object.values(stored).flat();
  }

  private verifyContent(file: IncomingFile, upload: Upload): void {
    const allowed = this.allowedMimeTypes(upload);
    const type = upload.type ?? "image";
    const real = this.sniffer.sniff(file.buffer);

    if (real) {
      // A Word, Excel or PowerPoint file, like an OpenDocument or EPUB file, is a ZIP archive: its signature is the ZIP one.
      const zipContainer = real === "application/zip" && allowed.some((mimeType) => ZIP_BASED.has(mimeType));
      if (!allowed.includes(real) && !zipContainer) {
        throw new UnsupportedMediaTypeError({
          message: `The content of '${file.originalname}' does not match an allowed file type.`,
          code: ErrorCode.UPLOAD_INVALID_TYPE,
        });
      }
      return;
    }
    // Images and videos must always be recognisable.
    if (type !== "raw") {
      throw new UnsupportedMediaTypeError({
        message: `'${file.originalname}' is not a valid ${type} file.`,
        code: ErrorCode.UPLOAD_INVALID_TYPE,
      });
    }
    // A raw file without a known signature is accepted only as text. Anything else that claims another type (a PDF that is
    // not one, a page that is called a text file) is refused: the type in the request is the client's word.
    if (!allowed.includes(file.mimetype) || !isTextType(file.mimetype) || !looksLikeText(file.buffer, MARKUP_TYPES.has(file.mimetype))) {
      throw new UnsupportedMediaTypeError({
        message: `The content of '${file.originalname}' does not match an allowed file type.`,
        code: ErrorCode.UPLOAD_INVALID_TYPE,
        hint: "A file without a recognisable signature is accepted only as text, when a text type such as text/plain is allowed.",
      });
    }
  }
}
