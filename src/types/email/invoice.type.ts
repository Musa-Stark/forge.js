import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type InvoiceEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  invoiceNumber: string;
  invoiceAmount: string;
  userName: "there" | ({} & string);
  invoiceDate: "current-date" | ({} & string);
  invoiceDueDate: "current-date" | ({} & string);
  invoiceUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
