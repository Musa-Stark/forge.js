import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type SubscriptionRenewedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  planName: string;
  billingCycle: string;
  userName: "there" | ({} & string);
  paymentAmount: string;
  nextBillingDate: "current-date" | ({} & string);
  billingUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
