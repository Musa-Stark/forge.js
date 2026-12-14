import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type SecurityAlertEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "location" | "currentYear"> & {
  userName: "there" | ({} & string);
  activityDescription: string;
  loginTime: "current-time" | ({} & string);
  secureAccountUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
