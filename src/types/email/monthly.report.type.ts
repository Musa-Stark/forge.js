import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type MonthlyReportEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  reportPeriod: string;
  userName: "there" | ({} & string);
  metricSignups: number;
  metricActiveUsers: number;
  metricRevenue: string;
  reportUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
