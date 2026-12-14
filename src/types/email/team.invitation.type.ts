import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type TeamInvitationEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  inviterName: string;
  teamName: string;
  memberRole: string;
  inviteUrl: string;
  expiryDate: "current-date" | ({} & string);
  userEmail: string;
  unsubscribeUrl: string;
};
