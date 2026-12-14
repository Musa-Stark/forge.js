import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type TrialEndingEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  daysRemaining: number;
  trialEndDate: "current-date" | ({} & string);
  userName: "there" | ({} & string);
  planName: string;
  billingUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
