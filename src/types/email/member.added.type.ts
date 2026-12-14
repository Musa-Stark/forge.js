import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type MemberAddedEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  memberName: string;
  teamName: string;
  userName: "there" | ({} & string);
  memberEmail: string;
  memberRole: string;
  teamUrl: string;
  userEmail: string;
  unsubscribeUrl: string;
};
