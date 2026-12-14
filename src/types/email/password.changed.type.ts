import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type PasswordChangedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "deviceName" | "location" | "ipAddress" | "currentYear"> & {
  userName: "there" | ({} & string);
  changeDate: "current-date" | ({} & string);
  changeTime: "current-time" | ({} & string);
  accountSecurityUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
