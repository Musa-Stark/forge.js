import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type PasswordResetEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  userName: "there" | ({} & string);
  expiryMinutes: number;
  resetUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
