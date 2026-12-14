import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type SubscriptionCancelledEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  planName: string;
  cancellationDate: "current-date" | ({} & string);
  userName: "there" | ({} & string);
  resubscribeUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
