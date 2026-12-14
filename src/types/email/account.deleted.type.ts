import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type AccountDeletedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
    userName: "there" | ({} & string);
    deletionDate: "current-date" | ({} & string);
    userEmail: string;
    unsubscribeUrl: string;
  };
