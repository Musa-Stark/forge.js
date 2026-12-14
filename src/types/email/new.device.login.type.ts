import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type NewDeviceLoginEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "deviceName" | "location" | "ipAddress" | "currentYear"> & {
  userName: "there" | ({} & string);
  loginTime: "current-time" | ({} & string);
  secureAccountUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
