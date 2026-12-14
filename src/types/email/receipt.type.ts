import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type ReceiptEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  receiptNumber: string;
  userName: "there" | ({} & string);
  paymentDate: "current-date" | ({} & string);
  paymentMethod: string;
  paymentAmount: string;
  receiptUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
