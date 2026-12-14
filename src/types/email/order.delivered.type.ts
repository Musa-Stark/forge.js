import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type OrderDeliveredEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  orderNumber: string;
  userName: "there" | ({} & string);
  deliveryDate: "current-date" | ({} & string);
  orderUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
