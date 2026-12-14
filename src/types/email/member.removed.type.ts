import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type MemberRemovedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  memberName: string;
  teamName: string;
  userName: "there" | ({} & string);
  actorName: string;
  changeDate: "current-date" | ({} & string);
  teamUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
