import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type ReminderEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  reminderTitle: string;
  userName: "there" | ({} & string);
  reminderDueDate: "current-date" | ({} & string);
  reminderUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
