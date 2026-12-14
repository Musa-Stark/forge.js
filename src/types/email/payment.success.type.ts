import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type PaymentSuccessEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  paymentAmount: string;
  userName: "there" | ({} & string);
  paymentMethod: string;
  paymentDate: "current-date" | ({} & string);
  receiptUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
