import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type AccountUpdatedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
    userName: "there" | ({} & string);
    changeDate: "current-date" | ({} & string);
    fieldChanged: string;
    newValue: string;
    userEmail: string;
    unsubscribeUrl: string;
  };
