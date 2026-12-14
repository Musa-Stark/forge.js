import type { ActionContext } from "./ActionHandler.js";
import type { EmailTemplate } from "./email.js";

import type {
  AccountCreatedEmailPlaceholders,
  AccountDeletedEmailPlaceholders,
  AccountUpdatedEmailPlaceholders,
  AnnouncementEmailPlaceholders,
  ApiKeyCreatedEmailPlaceholders,
  ApiKeyRevokedEmailPlaceholders,
  ContactFormEmailPlaceholders,
  DailyReportEmailPlaceholders,
  EmailChangedEmailPlaceholders,
  FeedbackEmailPlaceholders,
  InvoiceEmailPlaceholders,
  LoginAlertEmailPlaceholders,
  MagicLinkEmailPlaceholders,
  MaintenanceEmailPlaceholders,
  MemberAddedEmailPlaceholders,
  MemberRemovedEmailPlaceholders,
  MentionEmailPlaceholders,
  MonthlyReportEmailPlaceholders,
  NewCommentEmailPlaceholders,
  NewDeviceLoginEmailPlaceholders,
  NewMessageEmailPlaceholders,
  NotificationEmailPlaceholders,
  OrderCancelledEmailPlaceholders,
  OrderConfirmationEmailPlaceholders,
  OrderDeliveredEmailPlaceholders,
  OrderShippedEmailPlaceholders,
  OrganizationInvitationEmailPlaceholders,
  PasswordChangedEmailPlaceholders,
  PasswordExpiringEmailPlaceholders,
  PasswordResetEmailPlaceholders,
  PaymentFailedEmailPlaceholders,
  PaymentSuccessEmailPlaceholders,
  ReceiptEmailPlaceholders,
  ReminderEmailPlaceholders,
  SecurityAlertEmailPlaceholders,
  SubscriptionCancelledEmailPlaceholders,
  SubscriptionCreatedEmailPlaceholders,
  SubscriptionRenewedEmailPlaceholders,
  SupportTicketEmailPlaceholders,
  TeamInvitationEmailPlaceholders,
  TrialEndingEmailPlaceholders,
  TwoFactorCodeEmailPlaceholders,
  VerifyEmailEmailPlaceholders,
  WeeklyReportEmailPlaceholders,
  WelcomeEmailPlaceholders,
} from "./email/index.js";

export type ExcludedEmailFields =
  | "currentYear"
  | "companyName"
  | "companyUrl"
  | "companyAddress"
  | "supportEmail"
  | "unsubscribeUrl"
  | "ipAddress"
  | "deviceName"
  | "location";

/**
 * One placeholder of an `emailAction`: the value itself, or a function that works the value out when the e-mail is sent.
 * The function gets the same context as an action, so it can read the request, the user and the saved document, and it may be
 * async. The words `"current-date"` and `"current-time"` are replaced by the date and the time of sending.
 */
export type PlaceholderValue<T> = T | ((context: ActionContext) => T | Promise<T>);

/**
 * The placeholders of one template as an action gives them: every one of them may be a value or a function. The fields that
 * Forge fills in itself (the company details, the year, the address and the device of the request) are left out.
 */
export type TemplatePlaceholders<T> = Fillable<Omit<T, ExcludedEmailFields>>;

type Fillable<T> = { [K in keyof T]: PlaceholderValue<T[K]> };

export interface EmailActionTemplate {
  name: EmailTemplate;
  accountCreated?: TemplatePlaceholders<AccountCreatedEmailPlaceholders>;
  accountDeleted?: TemplatePlaceholders<AccountDeletedEmailPlaceholders>;
  accountUpdated?: TemplatePlaceholders<AccountUpdatedEmailPlaceholders>;
  announcement?: TemplatePlaceholders<AnnouncementEmailPlaceholders>;
  apiKeyCreated?: TemplatePlaceholders<ApiKeyCreatedEmailPlaceholders>;
  apiKeyRevoked?: TemplatePlaceholders<ApiKeyRevokedEmailPlaceholders>;
  contactForm?: TemplatePlaceholders<ContactFormEmailPlaceholders>;
  dailyReport?: TemplatePlaceholders<DailyReportEmailPlaceholders>;
  emailChanged?: TemplatePlaceholders<EmailChangedEmailPlaceholders>;
  feedback?: TemplatePlaceholders<FeedbackEmailPlaceholders>;
  invoice?: TemplatePlaceholders<InvoiceEmailPlaceholders>;
  loginAlert?: TemplatePlaceholders<LoginAlertEmailPlaceholders>;
  magicLink?: TemplatePlaceholders<MagicLinkEmailPlaceholders>;
  maintenance?: TemplatePlaceholders<MaintenanceEmailPlaceholders>;
  memberAdded?: TemplatePlaceholders<MemberAddedEmailPlaceholders>;
  memberRemoved?: TemplatePlaceholders<MemberRemovedEmailPlaceholders>;
  mention?: TemplatePlaceholders<MentionEmailPlaceholders>;
  monthlyReport?: TemplatePlaceholders<MonthlyReportEmailPlaceholders>;
  newComment?: TemplatePlaceholders<NewCommentEmailPlaceholders>;
  newDeviceLogin?: TemplatePlaceholders<NewDeviceLoginEmailPlaceholders>;
  newMessage?: TemplatePlaceholders<NewMessageEmailPlaceholders>;
  notification?: TemplatePlaceholders<NotificationEmailPlaceholders>;
  orderCancelled?: TemplatePlaceholders<OrderCancelledEmailPlaceholders>;
  orderConfirmation?: TemplatePlaceholders<OrderConfirmationEmailPlaceholders>;
  orderDelivered?: TemplatePlaceholders<OrderDeliveredEmailPlaceholders>;
  orderShipped?: TemplatePlaceholders<OrderShippedEmailPlaceholders>;
  organizationInvitation?: TemplatePlaceholders<OrganizationInvitationEmailPlaceholders>;
  passwordChanged?: TemplatePlaceholders<PasswordChangedEmailPlaceholders>;
  passwordExpiring?: TemplatePlaceholders<PasswordExpiringEmailPlaceholders>;
  passwordReset?: TemplatePlaceholders<PasswordResetEmailPlaceholders>;
  paymentFailed?: TemplatePlaceholders<PaymentFailedEmailPlaceholders>;
  paymentSuccess?: TemplatePlaceholders<PaymentSuccessEmailPlaceholders>;
  receipt?: TemplatePlaceholders<ReceiptEmailPlaceholders>;
  reminder?: TemplatePlaceholders<ReminderEmailPlaceholders>;
  securityAlert?: TemplatePlaceholders<SecurityAlertEmailPlaceholders>;
  subscriptionCancelled?: TemplatePlaceholders<SubscriptionCancelledEmailPlaceholders>;
  subscriptionCreated?: TemplatePlaceholders<SubscriptionCreatedEmailPlaceholders>;
  subscriptionRenewed?: TemplatePlaceholders<SubscriptionRenewedEmailPlaceholders>;
  supportTicket?: TemplatePlaceholders<SupportTicketEmailPlaceholders>;
  teamInvitation?: TemplatePlaceholders<TeamInvitationEmailPlaceholders>;
  trialEnding?: TemplatePlaceholders<TrialEndingEmailPlaceholders>;
  twoFactorCode?: TemplatePlaceholders<TwoFactorCodeEmailPlaceholders>;
  verifyEmail?: TemplatePlaceholders<VerifyEmailEmailPlaceholders>;
  weeklyReport?: TemplatePlaceholders<WeeklyReportEmailPlaceholders>;
  welcome?: TemplatePlaceholders<WelcomeEmailPlaceholders>;
}
