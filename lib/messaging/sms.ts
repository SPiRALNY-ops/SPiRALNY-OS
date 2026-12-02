/**
 * How many texts a message costs. Plain characters (GSM-7) fit 160 in one text, 153 per part when
 * split; anything else (emoji, curly quotes, accents outside GSM-7) switches the whole message to
 * UCS-2: 70 in one text, 67 per part. A few GSM characters (like € and [ ]) take two places.
 */
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";

export type Segments = { encoding: "GSM-7" | "UCS-2"; length: number; perText: number; texts: number };

export function smsSegments(text: string): Segments {
  let gsm = true;
  let length = 0;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) length += 1;
    else if (GSM_EXTENDED.includes(ch)) length += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    const texts = length === 0 ? 0 : length <= 160 ? 1 : Math.ceil(length / 153);
    return { encoding: "GSM-7", length, perText: texts > 1 ? 153 : 160, texts };
  }
  // UCS-2 counts UTF-16 code units (an emoji is two).
  const units = text.length;
  const texts = units <= 70 ? 1 : Math.ceil(units / 67);
  return { encoding: "UCS-2", length: units, perText: texts > 1 ? 67 : 70, texts };
}

/** Twilio's limit for one message body. */
export const SMS_MAX_CHARS = 1600;
