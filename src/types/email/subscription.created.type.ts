import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type SubscriptionCreatedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  planName: string;
  userName: "there" | ({} & string);
  billingCycle: string;
  nextBillingDate: "current-date" | ({} & string);
  billingUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
