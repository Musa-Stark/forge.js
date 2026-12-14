import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type OrderConfirmationEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  orderNumber: string;
  userName: "there" | ({} & string);
  orderDate: "current-date" | ({} & string);
  orderTotal: string;
  orderUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
