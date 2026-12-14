import type { CommonEmailPlaceholders } from "./static-config.type.js";
import type { AutoDerivedEmailFields } from "../../email/utils/auto-fields.type.js";

export type OrganizationInvitationEmailPlaceholders = CommonEmailPlaceholders &
  Pick<AutoDerivedEmailFields, "currentYear"> & {
  organizationName: string;
  inviterName: string;
  memberRole: string;
  inviteUrl: string;
  expiryDate: "current-date" | ({} & string);
  userEmail: string;
  unsubscribeUrl: string;
};
