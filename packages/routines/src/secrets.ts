// What must not get into a routine: passwords, codes, card numbers, keys and tokens. Fields are known by their names,
// texts by their looks, parts of an address by both. A guess from words: it refuses once too often rather than too seldom.

const FIELD =
  /\b(pass ?(word|code|phrase|wort)|pwd|pin( code)?|otp|one[- ]?time|(verification|security|confirmation|recovery|backup|auth\w*|sms|login) codes?|2fa|mfa|cvv2?|cvc2?|csc|card (number|no\.?)|(api|secret|private|access) ?keys?|tokens?|seed phrase|social security|ssn|iban)\b|密码|密碼|口令|验证码|驗證碼|校验码|动态码|卡号|卡號|安全码|安全碼|密钥|密鑰|令牌|身份证/i;
const PREFIX = /\b(sk|pk|rk|ghp|gho|ghs|ghu|glpat|github_pat|xox[abprs]|hf|npm|AKIA|ASIA|AIza|ya29|eyJ)[-_.]?[A-Za-z0-9][\w.-]{12,}/;
const KEY = /token|key|code|sig|auth|session|sid|pass|pwd|secret|nonce|jwt|credential|otp|ticket|assertion|saml/i;

/** Whether a field of this name takes something that nobody else should have. */
export const secretField = (name: string): boolean => FIELD.test(name.normalize("NFKC"));

/** Whether the digits are those of a payment card: 13 to 19, and the check digit is right. */
function isCard(text: string): boolean {
  const digits = text.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  const sum = [...digits].reverse().reduce((total, digit, index) => {
    const value = Number(digit) * (index % 2 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

/** Long, without a space, and letters and digits mixed as no word mixes them. */
function isRandom(text: string, length: number): boolean {
  if (text.length < length || !/^[\w+/=.~%-]+$/.test(text)) return false;
  const changes = text.match(/[a-z](?=\d)|\d(?=[a-z])/gi)?.length ?? 0;
  return changes >= 3 || (/[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text) && changes >= 2);
}

/** Whether a text looks like a card number, a key or a token. */
export function secretText(text: string): boolean {
  if (PREFIX.test(text)) return true;
  if ((text.match(/\d(?:[ -]?\d){12,18}/g) ?? []).some(isCard)) return true;
  return text.split(/\s+/).some((word) => isRandom(word, 20));
}

/** Why a comment is refused. */
export const SECRET_COMMENT = "The comment has something that looks like a card number, a key or a token. Say it without that.";

/** The part of an address, after its origin, that looks like a secret, by its name; undefined when there is none. */
export function secretInAddress(rest: string): string | undefined {
  const { pathname, search, hash } = new URL(rest, "http://a");
  const secret = (value: string) => secretText(value) || isRandom(value, 12);
  const pairs = (text: string) => [...new URLSearchParams(text)];
  if (pathname.split("/").some(secret)) return "its path";
  const inQuery = pairs(search).find(([key, value]) => value !== "" && (KEY.test(key) || secretField(key) || secret(value) || secret(key)));
  if (inQuery) return `\`${inQuery[0].slice(0, 30)}\` in its query`;
  const inHash =
    hash.length > 1 &&
    (pairs(hash.slice(1)).some(([key, value]) => value !== "" && KEY.test(key)) ||
      hash
        .slice(1)
        .split(/[/?&=]/)
        .some(secret));
  return inHash ? "its fragment" : undefined;
}
