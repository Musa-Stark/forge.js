/**
 * The two small pictures of the built-in e-mail templates: the tile at the top of the card and the mark in front of a notice.
 *
 * They used to be inline SVG. Gmail has never drawn inline SVG and Outlook stopped doing it in 2025, so most readers saw an
 * empty tile. A tile now holds an emoji, which every mail client draws as ordinary text, or the picture at `logoUrl` when the
 * app sets one. A picture is a normal `<img>` with the name of the company as its alt text, so it degrades to that name when a
 * client blocks images.
 *
 * Every value that reaches these functions comes from the renderer, which has already escaped it. They are not exported from
 * the package.
 */

/**
 * The emoji of every icon, written as character references so the markup stays plain ASCII whatever the encoding of the
 * message. A symbol that mail clients may also draw as a flat text glyph is followed by U+FE0F, which asks for the emoji.
 */
const GLYPHS = {
  house: "&#x1F3E0;", // house
  check: "&#x2705;", // check mark button
  chart: "&#x1F4CA;", // bar chart
  truck: "&#x1F69A;", // delivery truck
  clock: "&#x23F0;", // alarm clock
  monitor: "&#x1F4BB;", // laptop
  bell: "&#x1F514;", // bell
  document: "&#x1F9FE;", // receipt
  chat: "&#x1F4AC;", // speech balloon
  cross: "&#x274C;", // cross mark
  megaphone: "&#x1F4E3;", // megaphone
  people: "&#x1F465;", // two silhouettes
  link: "&#x1F517;", // link
  package: "&#x1F4E6;", // package
  key: "&#x1F511;", // key
  shield: "&#x1F6E1;&#xFE0F;", // shield
  refresh: "&#x1F504;", // counterclockwise arrows
  lock: "&#x1F512;", // lock
  envelope: "&#x2709;&#xFE0F;", // envelope
  warning: "&#x26A0;&#xFE0F;", // warning sign
  wrench: "&#x1F527;", // wrench
  at: "@", // the at sign, drawn in the colour of the template
  headset: "&#x1F3A7;", // headphone
  trash: "&#x1F5D1;&#xFE0F;", // wastebasket
  pencil: "&#x270F;&#xFE0F;", // pencil
} as const;

/** The name of an icon. */
export type EmailIcon = keyof typeof GLYPHS;

const EMOJI_FONTS = "'Apple Color Emoji','Segoe UI Emoji','Segoe UI Symbol','Noto Color Emoji',sans-serif";
const TEXT_FONTS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** How tall a custom logo is drawn, in pixels. A logo that is twice as tall stays sharp on a high-resolution screen. */
export const LOGO_HEIGHT = 44;

export interface IconTileInput {
  /** The icon that stands for the kind of message. A logo replaces it. */
  icon: EmailIcon;
  /** The colour of the template. A text glyph, such as the at sign, is drawn in it. */
  accent: string;
  /** The soft colour behind the icon. */
  tint: string;
  /** The picture that replaces the icon. Nothing, an empty value and `#` (what the renderer makes of an unsafe address) mean none. */
  logoUrl?: string | undefined;
  /** The name of the company, shown when a client blocks the logo. */
  companyName: string;
}

const hasLogo = (url: string | undefined): url is string => typeof url === "string" && url !== "" && url !== "#";

/** The tile at the top of the card: the logo of the app when there is one, otherwise the icon of the template on its tint. */
export const iconTile = ({ icon, accent, tint, logoUrl, companyName }: IconTileInput): string => {
  if (hasLogo(logoUrl)) {
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px 0;">
      <tr>
        <td>
          <img src="${logoUrl}" alt="${companyName}" height="${LOGO_HEIGHT}" style="display:block;height:${LOGO_HEIGHT}px;width:auto;max-width:360px;border:0;outline:none;text-decoration:none;font-family:${TEXT_FONTS};font-size:18px;font-weight:700;color:#0F172A;">
        </td>
      </tr>
    </table>`;
  }
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px 0;">
      <tr>
        <td width="56" height="56" align="center" valign="middle" bgcolor="${tint}" style="width:56px;height:56px;border-radius:16px;background-color:${tint};text-align:center;vertical-align:middle;font-family:${EMOJI_FONTS};font-size:26px;line-height:56px;mso-line-height-rule:exactly;color:${accent};">${GLYPHS[icon]}</td>
      </tr>
    </table>`;
};

/** The small mark in front of the text of a notice. */
export const noteIcon = (icon: EmailIcon): string =>
  `<span style="font-family:${EMOJI_FONTS};font-size:15px;line-height:20px;mso-line-height-rule:exactly;">${GLYPHS[icon]}</span>`;
