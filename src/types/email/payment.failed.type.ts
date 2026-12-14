import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type PaymentFailedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  paymentAmount: string;
  userName: "there" | ({} & string);
  failureReason: string;
  paymentMethod: string;
  paymentDate: "current-date" | ({} & string);
  updatePaymentUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
