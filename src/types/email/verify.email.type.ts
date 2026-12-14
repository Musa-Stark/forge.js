import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type VerifyEmailEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  userName: "there" | ({} & string);
  verificationUrl: string;
  expiryMinutes: number;
  userEmail: string;
  unsubscribeUrl: string;
};
