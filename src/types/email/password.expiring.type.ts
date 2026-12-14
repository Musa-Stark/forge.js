import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type PasswordExpiringEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  daysRemaining: number;
  userName: "there" | ({} & string);
  expiryDate: "current-date" | ({} & string);
  resetUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
