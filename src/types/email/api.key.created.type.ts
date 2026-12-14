import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type ApiKeyCreatedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
    apiKeyName: string;
    userName: "there" | ({} & string);
    apiKeyPrefix: string;
    actorName: string;
    changeDate: "current-date" | ({} & string);
    apiKeysUrl: string;
    userEmail: string;
    unsubscribeUrl: string;
  };
