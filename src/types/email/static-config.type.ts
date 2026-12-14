export interface CommonEmailPlaceholders {
  companyName: string;
  companyUrl: string;
  companyAddress: string;
  supportEmail: string;
  unsubscribeUrl: string;
  /**
   * The address of your own logo, such as `https://example.com/logo.png`. It replaces the icon at the top of every built-in
   * e-mail and is drawn 44 pixels tall, so a picture that is 88 pixels tall stays sharp on a high-resolution screen. Use a PNG,
   * JPEG or GIF: Gmail does not draw SVG and Outlook stopped doing so in 2025. Without it the icon of the template is shown.
   * An `emailAction` may set it for one e-mail.
   */
  logoUrl?: string;
}
