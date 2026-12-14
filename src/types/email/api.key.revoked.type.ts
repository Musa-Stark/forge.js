import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type ApiKeyRevokedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
    apiKeyName: string;
    userName: "there" | ({} & string);
    apiKeyPrefix: string;
    revokedBy: string;
    changeDate: "current-date" | ({} & string);
    apiKeysUrl: string;
    userEmail: string;
    unsubscribeUrl: string;
  };
